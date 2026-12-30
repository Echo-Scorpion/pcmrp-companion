"""A delivery link references an existing Receiver. It never posts a second receipt."""

import json
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from book_builder.service.purchase_dispatch import DISPATCH
from book_builder.service.purchase_receipts import balances, fulfillment_state
from book_builder.service.purchase_returns import match_replacement
from book_builder.service.purchase_values import (
    PurchaseCommand,
    PurchaseConflict,
    PurchaseDetailQuery,
    ReceiptEntry,
    ReplacementDelivery,
    ReplacementMatches,
)

CONTEXT = {
    "instance_id": "11111111-1111-4111-8111-111111111111",
    "actor_sid": "S-1-5-21-1-2-3-1001",
}
RETURN = dict(expected_context=CONTEXT, order_id="1", expected_revision="7", debit_number="000911")
LINK = dict(po_number="002072", receiver_number="000081", packing_slip="SHIP-02")


def test_replacement_lookup_requires_a_current_order_context_revision_and_debit():
    lookup = dict(expected_context=CONTEXT, expected_revision="7", debit_number="000911")
    request = PurchaseDetailQuery(order_id="1", replacement_lookup=lookup)
    assert request.replacement_lookup.debit_number == "000911"
    assert "replacement_lookup" not in PurchaseDetailQuery(order_id="1").model_dump()
    for name in lookup:
        with pytest.raises(ValidationError):
            PurchaseDetailQuery(order_id="1", replacement_lookup={k: v for k, v in lookup.items() if k != name})
    with pytest.raises(ValidationError):
        PurchaseDetailQuery(order_id="1", revision="7", replacement_lookup=lookup)


def test_match_response_limits_evidence_to_five_receivers_and_cannot_be_submitted_as_a_command():
    item = LINK | dict(received_date="2026-12-11", stock_quantity="1")

    def response(*deliveries):
        return ReplacementMatches.model_validate_json(
            json.dumps(dict(debit_number="000911", deliveries=deliveries, limited=False))
        )

    choice = response(item).deliveries[0]
    assert choice.model_dump(mode="json") == item
    with pytest.raises(ValidationError):
        response(*[item] * 6)
    with pytest.raises(ValidationError):
        response(item | {"actor": "Another employee"})
    with pytest.raises(ValidationError):
        PurchaseCommand(**RETURN, action="link_replacement", replacement_delivery=item)


def test_link_requires_delivery_evidence_but_accepts_no_stock_or_quantity_instructions():
    command = RETURN | dict(action="link_replacement", replacement_delivery=LINK)
    assert PurchaseCommand(**command).action not in DISPATCH
    for invalid in (None, LINK | {"packing_slip": " "}, LINK | {"stock_quantity": "2"}, LINK | {"area": "Stores"}):
        with pytest.raises(ValidationError):
            PurchaseCommand(**(command | {"replacement_delivery": invalid}))
    with pytest.raises(ValidationError):
        PurchaseCommand(**(command | {"action": "replace"}))
    # Older command digests remain usable for lost-reply recovery.
    assert "replacement_delivery" not in PurchaseCommand(**RETURN, action="replace").model_dump()


def movement(operation, area, stock_quantity, **extra):
    data = {
        "line_id": "0eadebf8-35bb-452d-8f8f-16bfe312fd56",
        "receiver_number": "000079",
        "packing_slip": "SHIP-01",
        "received_date": "2026-12-10",
        "actor": "Receiver",
        "recorded_at": "2026-12-10T10:15:00Z",
        "reason": "",
        "operation": operation,
        "area": area,
        "stock_quantity": stock_quantity,
        **extra,
    }
    return ReceiptEntry.model_validate_json(json.dumps(data))


TERMS = dict(
    supplier_id="V1",
    supplier_name="Test supply",
    part_number="007",
    description="Bracket",
    stock_unit="EA",
    purchase_unit="EA",
    units_per_purchase="1",
    price="10.00",
    currency="USD",
    price_basis="unit",
    reference="V-54",
    issued_revision="4",
    expected_date=None,
)


@pytest.fixture
def returned():
    intake = movement("receive_po", "Hold", "10", terms=TERMS)
    released = movement("accept_receipt", "Stores", "8")
    debit = movement(
        "reject_receipt",
        "Return",
        "2",
        debit_number="000911",
        credit={"resolution": "replacement_agreement", "reference": "RMA-42"},
    )
    return SimpleNamespace(po_number="002071", receipts=(intake, released, debit))


def test_legacy_agreement_opens_an_independent_balance_after_ten_in_and_two_rejected(returned):
    intake, released, debit = returned.receipts
    assert debit.replacement_open_quantity == "2" and debit.replacement_deliveries == ()
    assert released.replacement_open_quantity is None
    document = SimpleNamespace(lines=(SimpleNamespace(line_id=intake.line_id, stock_quantity="10"),))
    totals = balances(document, (intake, released, debit))
    assert fulfillment_state(totals) == "received"
    line = totals[0]
    assert (line.usable_quantity, line.rejected_quantity, line.held_quantity, line.open_quantity) == (
        "8",
        "2",
        "0",
        "0",
    )


def replacement_receipt(**changes):
    return movement(
        "receive_po",
        "Stores",
        "1",
        receiver_number=LINK["receiver_number"],
        packing_slip=LINK["packing_slip"],
        received_date="2026-12-11",
        recorded_at="2026-12-11T10:15:00Z",
        posted_revision="6",
        terms=TERMS | {"price": "0.00", "reference": "RMA-42"} | changes,
    )


def test_only_the_matching_no_charge_receipt_can_reduce_the_obligation(returned):
    debit = returned.receipts[-1]
    proof = ReplacementDelivery(**LINK)
    assert match_replacement(returned, debit, proof, (replacement_receipt(),), "") == "1"
    for changes in (
        {"supplier_id": "V2"},
        {"price": "0.01"},
        {"part_number": "008"},
        {"stock_unit": "BX"},
        {"reference": "OTHER"},
    ):
        with pytest.raises(PurchaseConflict, match="invalid_replacement_delivery"):
            match_replacement(returned, debit, proof, (replacement_receipt(**changes),), "")


def test_cannot_repurpose_the_original_receipt_or_an_earlier_shipment(returned):
    intake, _, debit = returned.receipts
    receipt = replacement_receipt()
    proof = ReplacementDelivery(**LINK)
    for evidence, events in (
        (proof.model_copy(update={"po_number": returned.po_number}), (receipt,)),
        (proof, (receipt.model_copy(update={"recorded_at": intake.recorded_at}),)),
        (proof, (receipt, receipt)),
        (proof, ()),
    ):
        with pytest.raises(PurchaseConflict, match="invalid_replacement_delivery"):
            match_replacement(returned, debit, evidence, events, "RMA-42")


def test_wait_for_inspection_and_match_only_accepted_quantity_once(returned):
    debit = returned.receipts[-1]
    proof = ReplacementDelivery(**LINK)
    receipt = replacement_receipt(reference="other")
    held = receipt.model_copy(update={"area": "Hold", "stock_quantity": "3"})
    corrected = held.model_copy(update={"operation": "correct_receipt", "stock_quantity": "1"})
    accepted = held.model_copy(update={"operation": "accept_receipt", "area": "Stores", "stock_quantity": "2"})
    with pytest.raises(PurchaseConflict, match="replacement_on_hold"):
        match_replacement(returned, debit, proof, (held, corrected), "RMA-42")
    assert match_replacement(returned, debit, proof, (held, corrected, accepted), "RMA-42") == "2"
    with pytest.raises(PurchaseConflict, match="excess_replacement"):
        match_replacement(returned, debit, proof, (held.model_copy(update={"area": "Stores"}),), "RMA-42")


def test_partial_link_and_delivery_history_leave_only_the_actual_balance(returned):
    debit = returned.receipts[-1]
    data = debit.model_dump(mode="json", exclude={"replacement_open_quantity"})
    first = LINK | dict(
        order_id="4",
        posted_revision="6",
        stock_quantity="1.5",
        received_date="2026-12-11",
        linked_by="Receiver",
        linked_at="2026-12-11T10:17:00Z",
    )
    second = first | dict(receiver_number="000082", packing_slip="SHIP-03", stock_quantity="0.5", posted_revision="8")
    for links, remaining in (([first], "0.5"), ([first, second], "0")):
        linked = ReceiptEntry.model_validate_json(json.dumps(data | {"replacement_deliveries": links}))
        assert linked.replacement_open_quantity == remaining
        with pytest.raises(PurchaseConflict, match="excess_replacement"):
            match_replacement(returned, linked, ReplacementDelivery(**LINK), (replacement_receipt(),), "")
