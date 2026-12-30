"""Supplier reply, replacement delivery and paid draft properties without a writer."""

from decimal import Decimal
from itertools import product
from types import SimpleNamespace
from uuid import UUID

import pytest

from book_builder.service import purchase_returns
from book_builder.service.purchase_returns import follow_up_return, match_replacement
from book_builder.service.purchase_values import (
    PurchaseCommand,
    PurchaseConflict,
    ReplacementAllocation,
    ReplacementDelivery,
)
from book_builder.service.supplier_responses import agreement_due, allocation_amount, response_amount
from tests.test_debit_responses import PORTION, PROMISE
from tests.test_replacement_delivery import LINK, RETURN, TERMS, movement, replacement_receipt


def _debit(size, responses=(), links=()):
    return movement(
        "reject_receipt",
        "Return",
        str(size),
        debit_number="000911",
        posted_revision="8",
        responses=responses,
        replacement_deliveries=links,
    )


def test_credits_replace_only_unanswered_units_and_duplicate_references_never_reopen_a_debit():
    for size in range(1, 6):
        for replies in product(("credit_received", "replacement_agreement"), repeat=size):
            portions = []
            for index in range(size + 1):
                debit = _debit(size, portions)
                remaining = size - index
                assert debit.unanswered_quantity == str(remaining)
                promised = replies[:index].count("replacement_agreement")
                assert debit.replacement_open_quantity == (str(promised) if promised else None)
                evidence = {
                    "reference": f"REF-{index}",
                    "resolution": replies[index] if remaining else "credit_received",
                }
                whole = PurchaseCommand(**RETURN, action="resolve_credit", credit=evidence)
                if index == 0:
                    assert response_amount(debit, whole) == str(size)
                else:
                    with pytest.raises(PurchaseConflict, match="invalid_response_quantity|credit_resolved"):
                        response_amount(debit, whole)
                if not remaining:
                    continue
                next_reply = whole.model_copy(update={"response_quantity": "1"})
                assert response_amount(debit, next_reply) == "1"
                for invalid in ("0.0001", str(remaining + 1)):
                    with pytest.raises(PurchaseConflict, match="invalid_response_quantity"):
                        response_amount(debit, whole.model_copy(update={"response_quantity": invalid}))
                for prior in portions:
                    replay = PurchaseCommand(
                        **RETURN,
                        action="resolve_credit",
                        response_quantity="1",
                        credit={"reference": prior["reference"].lower(), "resolution": prior["resolution"]},
                    )
                    with pytest.raises(PurchaseConflict, match="duplicate_response"):
                        response_amount(debit, replay)
                portions.append(PORTION | evidence | {"revision": str(10 + index), "stock_quantity": "1"})


def _link(reference, revision):
    return LINK | {
        "agreement_reference": reference,
        "allocation_revision": str(revision),
        "order_id": "3",
        "posted_revision": "6",
        "stock_quantity": "1",
        "received_date": "2026-12-11",
        "linked_by": "Receiving",
        "linked_at": "2026-12-13T10:20:00Z",
    }


def test_every_split_of_five_links_only_the_selected_agreement_and_rejects_a_stale_remainder():
    # Distinct one-piece links may legitimately use the same Receiver and agreement again.
    for schedule in product(("A", "B"), repeat=5):
        promises = [
            PROMISE | {"reference": ref, "stock_quantity": str(schedule.count(ref)), "revision": str(10 + index)}
            for index, ref in enumerate(("A", "B"))
            if ref in schedule
        ]
        links = []
        for step in range(6):
            debit = _debit(5, promises, links)
            available = 5 - step
            assert debit.replacement_open_quantity == str(available)
            assert debit.unanswered_quantity == "0"
            for promise in promises:
                ref = promise["reference"]
                due = schedule[step:].count(ref)
                assert agreement_due(debit, ref) == due
                if not available:
                    continue
                claim = ReplacementAllocation(reference=ref, stock_quantity="1", expected_unassigned=str(available))
                with pytest.raises(PurchaseConflict, match="changed_allocation"):
                    allocation_amount(debit, claim, str(available - 1))
                with pytest.raises(PurchaseConflict, match="excess_replacement"):
                    allocation_amount(debit, claim.model_copy(update={"stock_quantity": str(due + 1)}), str(available))
                if due:
                    assert allocation_amount(debit, claim, str(available)) == "1"
            if available:
                links.append(_link(schedule[step], 12 + step))


def test_only_final_stores_units_on_an_independently_matched_replacement_can_be_allocated():
    proof = ReplacementDelivery(**LINK)
    debit = _debit(5, [PROMISE | {"stock_quantity": "5"}])
    source = movement("receive_po", "Hold", "5", terms=TERMS)
    order = SimpleNamespace(po_number="002071", receipts=(source, debit))
    for size in range(1, 5):
        intake = replacement_receipt().model_copy(update={"stock_quantity": str(size), "area": "Hold"})
        for corrected in range(size):
            for released in range(size - corrected + 1):
                returned = size - corrected - released
                events = [intake]
                for action, area, count in (
                    ("correct_receipt", "Hold", corrected),
                    ("reject_receipt", "Return", returned),
                    ("accept_receipt", "Stores", released),
                ):
                    if not count:
                        continue
                    with pytest.raises(PurchaseConflict, match="replacement_on_hold"):
                        match_replacement(order, debit, proof, events, "", allocation_reference="RMA-42")
                    events.append(
                        intake.model_copy(
                            update={
                                "operation": action,
                                "area": area,
                                "stock_quantity": str(count),
                                "posted_revision": str(6 + len(events)),
                                "debit_number": "000912" if area == "Return" else None,
                            }
                        )
                    )
                if not released:
                    with pytest.raises(PurchaseConflict, match="invalid_replacement_delivery"):
                        match_replacement(order, debit, proof, events, "", allocation_reference="RMA-42")
                    continue
                assert match_replacement(order, debit, proof, events, "", allocation_reference="RMA-42") == str(
                    released
                )
                for mismatch in (
                    {"part_number": "OTHER"},
                    {"supplier_id": "V2"},
                    {"stock_unit": "BX"},
                    {"price": "0.01"},
                    {"reference": "OTHER"},
                ):
                    wrong = intake.model_copy(update={"terms": replacement_receipt(**mismatch).terms})
                    with pytest.raises(PurchaseConflict, match="invalid_replacement_delivery"):
                        match_replacement(order, debit, proof, [wrong, *events[1:]], "", allocation_reference="RMA-42")
                wrong = events[-1].model_copy(update={"area": "Hold"})
                with pytest.raises(PurchaseConflict, match="invalid_replacement_delivery"):
                    match_replacement(order, debit, proof, [*events[:-1], wrong], "", allocation_reference="RMA-42")


def _issued_document(debit, pack, share):
    count = 8 // pack
    line = dict(
        line_id=str(debit.line_id),
        request_id="2",
        part_number="007",
        description="Bracket",
        stock_unit="EA",
        purchase_unit="box",
        purchase_quantity=str(count),
        requested_quantity="8",
        stock_quantity="8",
        units_per_purchase=str(pack),
        expected_date=None,
        amount=str(2 * count),
        offer=dict(
            price="2",
            price_basis="pack",
            currency="USD",
            units_per_pack=str(pack),
            part_number="007",
            supplier_id="V1",
            revision="1",
            recorded_at="2026-12-08T10:00:00Z",
            order_units=str(count),
            quoted_total=str(2 * count),
        ),
    )
    if share:
        line["split_award"] = {"allocation_id": str(share), "stock_share": "8"}
    return dict(
        supplier_id="V1", supplier_name="Test supply", copy_of=None, currency="USD", total=str(2 * count), lines=[line]
    )


def test_paid_reorders_round_to_boxes_but_preserve_the_returned_share_through_a_second_draft(monkeypatch):
    # Substitute the journal boundary only. The command reads and validates the issued document
    # and constructs each new PO through the normal return workflow.
    def append(journal, _actor, previous, **values):
        journal.append(values)
        return {"order_id": int(values["document"].copy_of) + 1} if previous is None else previous

    monkeypatch.setattr(purchase_returns, "append_order", append)
    monkeypatch.setattr(purchase_returns, "current_version", lambda *args: {"document": issued})
    command = PurchaseCommand(**RETURN, action="replace")
    for count, pack, share in product(range(1, 6), (2, 4), (UUID(int=73), None)):
        debit = _debit(count)
        issued = _issued_document(debit, pack, share)
        for generation in (1, 2):
            arrival = movement(
                "receive_po",
                "Hold",
                issued["lines"][0]["stock_quantity"],
                line_id=str(debit.line_id),
                posted_revision="6",
            )
            order = SimpleNamespace(
                order_id=str(generation),
                po_number=f"{2070 + generation:06}",
                issued_revision="4",
                document=issued,
                pending_operation=None,
                status="partial",
                receipts=(arrival, debit),
            )
            journal = []
            follow_up_return(journal, "Buyer", {}, order, command, "key", "digest")
            draft, backlink = journal
            replacement = draft["document"]
            (line,) = replacement.lines
            assert draft["status"] == "draft" and backlink["evidence"]["replacement_order_id"] == str(generation + 1)
            assert replacement.replacement_for.source_allocation_id == share
            assert replacement.replacement_for.stock_quantity == str(count)
            assert line.split_award is None and line.line_id != debit.line_id
            assert line.requested_quantity == str(count)
            assert int(line.stock_quantity) in range(count, count + pack)
            assert int(line.stock_quantity) == int(line.purchase_quantity) * pack
            assert Decimal(replacement.total) == int(line.purchase_quantity) * 2
            issued = replacement.model_dump(mode="json")
            debit = debit.model_copy(update={"line_id": line.line_id})
