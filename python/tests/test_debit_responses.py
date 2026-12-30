"""Partial supplier answers and delivery allocations are independent, bounded evidence."""

import json
from datetime import date
from decimal import Decimal
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from book_builder.service.purchase_returns import match_replacement, replacement_matches
from book_builder.service.purchase_values import (
    PurchaseCommand,
    PurchaseConflict,
    PurchaseDetailQuery,
    ReplacementAllocation,
    ReplacementDelivery,
)
from book_builder.service.supplier_responses import agreement_due, allocation_amount, response_amount
from tests.test_replacement_delivery import LINK, RETURN, movement, replacement_receipt, returned  # noqa: F401

PORTION = dict(
    resolution="credit_received",
    reference="CREDIT-1",
    stock_quantity="2",
    revision="10",
    actor="Buyer",
    recorded_at="2026-12-13T10:15:00Z",
)
PROMISE = PORTION | dict(resolution="replacement_agreement", reference="RMA-42", stock_quantity="1", revision="11")


def _response(reference, amount=None):
    return PurchaseCommand(
        **RETURN,
        action="resolve_credit",
        credit={"resolution": "credit_received", "reference": reference},
        response_quantity=amount,
    )


def test_credit_two_replace_one_leaves_one_unanswered_and_blocks_overlapping_responses():
    debit = movement("reject_receipt", "Return", "4", debit_number="000911", responses=[PORTION, PROMISE])
    assert debit.unanswered_quantity == "1"
    assert debit.replacement_open_quantity == "1"
    assert agreement_due(debit, "RMA-42") == Decimal("1")
    assert response_amount(debit, _response("LAST", "1")) == "1"
    for reference, amount in (
        ("CREDIT-1", "1"),
        ("credit-1", "1"),
        ("OTHER", "2"),
        ("OTHER", "0.0001"),
        ("OTHER", None),
    ):
        with pytest.raises(PurchaseConflict):
            response_amount(debit, _response(reference, amount))
    with pytest.raises(PurchaseConflict):
        agreement_due(debit, "CREDIT-1")


def test_old_full_response_cannot_be_partially_reopened_or_change_a_legacy_digest():
    command = _response("CREDIT-1")
    assert "response_quantity" not in command.model_dump()
    assert "allocation" not in command.model_dump()
    legacy = movement("reject_receipt", "Return", "4", debit_number="000911", credit=command.credit.model_dump())
    assert legacy.unanswered_quantity == "0"
    with pytest.raises(PurchaseConflict, match="credit_resolved"):
        response_amount(legacy, _response("OTHER", "1"))
    with pytest.raises(ValidationError):
        PurchaseCommand(**RETURN, action="replace", response_quantity="1")


def test_matching_receiver_can_finish_the_same_agreement_with_a_new_allocation_revision(returned, monkeypatch):  # noqa: F811
    returned.order_id = "1"
    returned.revision = "12"
    returned.pending_operation = None
    first = dict(
        order_id="1",
        po_number=returned.po_number,
        debit_number="000911",
        reference="RMA-42",
        stock_quantity="1",
        allocation_revision="12",
    )
    other = first | dict(order_id="2", po_number="002073", stock_quantity="3")
    assignments = [first, other]
    # Both original POs may have the same revision number. Each claim is scoped to its own order.
    source = replacement_receipt().model_copy(update={"stock_quantity": "5"})
    returned.receipts = (
        *returned.receipts[:-1],
        returned.receipts[-1].model_copy(update={"replacement_open_quantity": "1"}),
    )
    lookup = PurchaseDetailQuery(
        order_id="1",
        replacement_lookup={
            **{k: RETURN[k] for k in ("expected_context", "debit_number")},
            "expected_revision": "12",
            "allocation_reference": "RMA-42",
            "delivery": LINK,
        },
    ).replacement_lookup
    connection = Mock()
    connection.execute.return_value = [
        {
            "po": LINK["po_number"],
            "number": LINK["receiver_number"],
            "arrivals": 1,
            "order_id": 3,
            "posted_revision": 6,
            "received_date": date(2026, 12, 11).isoformat(),
            "reference": "RMA-42",
            "status": "received",
            "replacement_for": None,
        }
    ]
    monkeypatch.setattr("book_builder.service.purchase_returns.receipts", lambda *a, **k: [source])
    monkeypatch.setattr(
        "book_builder.service.purchase_returns.replacement_allocations",
        lambda *a: {(LINK["po_number"], LINK["receiver_number"]): assignments},
    )
    (match,) = replacement_matches(connection, returned, lookup).deliveries
    assert match.stock_quantity == "1" and match.accepted_quantity == "5"
    assert match.allocations[0].allocation_revision == "12"
    final = ReplacementAllocation(reference="RMA-42", stock_quantity="1", expected_unassigned="1")
    assert allocation_amount(returned.receipts[-1], final, match.stock_quantity) == "1"
    with pytest.raises(PurchaseConflict, match="changed_allocation"):
        allocation_amount(
            returned.receipts[-1], final.model_copy(update={"expected_unassigned": "5"}), match.stock_quantity
        )
    assignments.append(first | {"allocation_revision": "13"})
    assert not replacement_matches(connection, returned, lookup).deliveries
    assignments[:] = [first, first]
    assert not replacement_matches(connection, returned, lookup).deliveries
    assignments[:] = [first | {"reference": None}]
    assert not replacement_matches(connection, returned, lookup).deliveries
    assignments[:] = [first]
    for fields in ({"part_number": "008"}, {"stock_unit": "BX"}, {"supplier_id": "V2"}):
        source = replacement_receipt(**fields).model_copy(update={"stock_quantity": "5"})
        assert not replacement_matches(connection, returned, lookup).deliveries


def test_a_split_match_does_not_waive_supplier_agreement_or_release_requirements(returned):  # noqa: F811
    debit = returned.receipts[-1]
    proof = ReplacementDelivery(**LINK)
    five = replacement_receipt().model_copy(update={"stock_quantity": "5"})
    with pytest.raises(PurchaseConflict, match="excess_replacement"):
        match_replacement(returned, debit, proof, [five], "")
    held = five.model_copy(update={"area": "Hold"})
    unreleased = held.model_copy(update={"operation": "accept_receipt"})
    with pytest.raises(PurchaseConflict, match="invalid_replacement_delivery"):
        match_replacement(returned, debit, proof, [held, unreleased], "", allocation_reference="RMA-42")
    assert match_replacement(returned, debit, proof, [five], "", allocation_reference="RMA-42") == "5"
    first = ReplacementAllocation(reference="RMA-42", stock_quantity="2", expected_unassigned="5")
    assert allocation_amount(debit, first, "5") == "2"
    with pytest.raises(PurchaseConflict, match="excess_replacement"):
        allocation_amount(debit, first.model_copy(update={"stock_quantity": "3"}), "5")
    other = movement(
        "reject_receipt", "Return", "3", debit_number="000912", responses=[PROMISE | {"stock_quantity": "3"}]
    )
    second = first.model_copy(update={"stock_quantity": "3"})
    with pytest.raises(PurchaseConflict, match="changed_allocation"):
        allocation_amount(other, second, "3")
    assert allocation_amount(other, second.model_copy(update={"expected_unassigned": "3"}), "3") == "3"
    with pytest.raises(PurchaseConflict, match="excess_replacement"):
        allocation_amount(other, second.model_copy(update={"expected_unassigned": "1"}), "1")
    for source, reference in (
        (five, "OTHER"),
        (replacement_receipt(price="9"), "RMA-42"),
        (five.model_copy(update={"area": "Hold"}), "RMA-42"),
    ):
        with pytest.raises(PurchaseConflict):
            match_replacement(returned, debit, proof, [source], "", allocation_reference=reference)
    with pytest.raises(ValidationError):
        PurchaseCommand.model_validate_json(
            json.dumps(
                RETURN
                | {
                    "action": "replace",
                    "allocation": {"reference": "RMA-42", "stock_quantity": "2", "expected_unassigned": "5"},
                }
            )
        )
