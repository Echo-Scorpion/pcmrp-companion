"""A lot decision authorizes bounded movements, never creates eligible supply."""

import json
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from book_builder.service.purchase_receipts import balances, validate_receipt
from book_builder.service.purchase_values import PurchaseCommand, PurchaseConflict
from book_builder.service.purchases import _advance
from book_builder.service.receipt_review_values import ReceiptReviewRecord
from book_builder.service.receipt_reviews import count_history, inspection_balances, review_evidence
from tests.test_replacement_delivery import CONTEXT, TERMS, movement

ARRIVAL = movement("receive_po", "Hold", "20", terms=TERMS, posted_revision="6")
IDENTITY = dict(receiver_number=ARRIVAL.receiver_number, posted_revision="6")
INSPECT = IDENTITY | dict(
    kind="inspection",
    lot="BLUE",
    plan="PLAN-A Rev 3",
    authorized=True,
    lot_quantity="20",
    sample_quantity="5",
    result="Sample checked against plan",
    release_quantity="12",
    return_quantity="2",
    undecided_quantity="6",
)


def _order(*events, reviews=()):
    line = SimpleNamespace(
        line_id=ARRIVAL.line_id,
        stock_quantity="20",
        units_per_purchase="1",
        **{name: TERMS[name] for name in ("part_number", "stock_unit")},
    )
    doc = SimpleNamespace(lines=[line])
    history = (ARRIVAL, *events)
    return SimpleNamespace(
        order_id="1",
        po_number="002071",
        status="partial",
        pending_operation=None,
        receipts=history,
        document=doc,
        receipt_reviews=reviews,
        balances=inspection_balances(balances(doc, history), history, reviews),
    )


def _command(action="review_receipt", **payload):
    return PurchaseCommand.model_validate_json(
        json.dumps(dict(expected_context=CONTEXT, order_id="1", expected_revision="8", action=action, **payload))
    )


def _record(order, proposal, revision="7"):
    command = _command(receipt_review=proposal)
    evidence = review_evidence(order, command.receipt_review)
    return ReceiptReviewRecord.model_validate_json(
        json.dumps(
            evidence
            | {
                "revision": revision,
                "actor": "Inspector",
                "recorded_at": "2026-12-14T15:00:00Z",
            }
        )
    )


def test_inspection_requires_approved_plan_and_explicit_balanced_disposition():
    for change in ({"authorized": False}, {"plan": " "}, {"sample_quantity": "0"}, {"lot": ""}):
        with pytest.raises(ValidationError):
            _command(receipt_review=INSPECT | change)
    for change in (
        {"sample_quantity": "21"},
        {"undecided_quantity": "0"},
        {"lot_quantity": "21", "release_quantity": "13"},
        {"release_quantity": "11.9999", "return_quantity": "2.0001"},
        {"posted_revision": "5"},
    ):
        with pytest.raises(PurchaseConflict):
            _record(_order(), INSPECT | change)
    record = _record(_order(), INSPECT)
    balance = _order(reviews=[record]).balances[0]
    assert balance.usable_quantity == "0" and balance.held_quantity == "20"
    assert balance.holds[0].lots[0].undecided_quantity == "6"


def test_each_lot_spends_only_its_own_decision_and_must_be_reinspected_after_a_correction():
    first = _record(_order(), INSPECT | {"lot_quantity": "10", "release_quantity": "2"})
    order = _order(reviews=[first])
    with pytest.raises(PurchaseConflict):
        _record(order, INSPECT | {"lot": "GREEN"})
    second = _record(
        order, INSPECT | {"lot": "GREEN", "lot_quantity": "10", "undecided_quantity": "0", "release_quantity": "8"}, "8"
    )
    order = _order(reviews=[first, second])
    release = dict(
        line_id=str(ARRIVAL.line_id),
        receiver_number=ARRIVAL.receiver_number,
        packing_slip=ARRIVAL.packing_slip,
        stock_quantity="3",
        area="Stores",
        received_date=date.today().isoformat(),
    )
    for revision in (None, "7", "9"):
        with pytest.raises(PurchaseConflict, match="inspection_decision"):
            validate_receipt(order, _command("accept_receipt", receipt=release, inspection_revision=revision))
    validate_receipt(order, _command("accept_receipt", receipt=release, inspection_revision="8"))
    accepted = movement("accept_receipt", "Stores", "3", posted_revision="10", inspection_revision="8")
    held = _order(accepted, reviews=[first, second]).balances[0].holds[0]
    assert [lot.release_quantity for lot in held.lots] == ["2", "5"]
    assert held.quantity == "17"
    correction = movement("correct_receipt", "Hold", "1", posted_revision="10")
    corrected = _order(correction, reviews=[first, second])
    assert corrected.balances[0].holds[0].inspection_required
    assert not corrected.balances[0].holds[0].lots
    with pytest.raises(PurchaseConflict, match="inspection_decision"):
        validate_receipt(corrected, _command("accept_receipt", receipt=release, inspection_revision="8"))


def test_correction_referral_preserves_identity_and_intervening_revisions_without_making_a_return():
    accepted = movement("accept_receipt", "Stores", "10", posted_revision="8")
    order = _order(accepted)
    referral = IDENTITY | dict(kind="count_review", counted_quantity="19", reason="Recount after transfer to Stores")
    record = _record(order, referral, "9")
    assert record.recorded_quantity == "20" and record.related_revisions == ("8",)
    assert order.balances[0].usable_quantity == "10" and order.balances[0].rejected_quantity == "0"
    with pytest.raises(PurchaseConflict, match="invalid_correction"):
        _record(order, referral | {"counted_quantity": "20"})


def _other_movement(**changes):
    return (
        dict(
            order_id="2",
            po_number="002072",
            posted_revision="6",
            receiver_number="000080",
            recorded_at=ARRIVAL.recorded_at + timedelta(hours=1),
            received_date=ARRIVAL.received_date.isoformat(),
            operation="receive_po",
            area="Stores",
            part_number=TERMS["part_number"],
            status="verified",
            stock_quantity="3",
            stock_unit="EA",
            debit_number=None,
            actor="Private",
            reason="Private",
            price="Private",
        )
        | changes
    )


def test_count_history_scopes_other_orders_to_verified_movements_of_the_same_part():
    rows = [
        _other_movement(order_id="1"),
        _other_movement(status="unknown"),
        _other_movement(part_number="008"),
        _other_movement(),
        _other_movement(posted_revision="7", operation="reject_receipt", area="Return", debit_number="000911"),
    ]
    snapshot = count_history(_order(), ARRIVAL, rows)
    assert not snapshot.limited and len(snapshot.movements) == 2
    assert "Private" not in snapshot.model_dump_json()
    related = snapshot.movements[0]
    assert (related.po_number, related.receiver_number, related.posted_revision) == ("002072", "000080", "6")
    assert related.confidence == "later_posting" and related.stock_quantity == "3"
    assert snapshot.movements[1].debit_number == "000911"
    # Evidence is attached by the service only. A client cannot suggest other orders.
    with pytest.raises(ValidationError):
        _command(
            receipt_review=IDENTITY | dict(kind="count_review", reason="Moved", counted_quantity="19", other_orders={})
        )


def test_count_history_distinguishes_incomplete_or_ambiguous_evidence_from_no_known_movements():
    assert not count_history(_order(), ARRIVAL, []).limited
    for row, confidence in (
        (_other_movement(receiver_number=ARRIVAL.receiver_number), "check_sequence"),
        (_other_movement(recorded_at=ARRIVAL.recorded_at - timedelta(hours=1)), "check_sequence"),
        (_other_movement(stock_unit="BX"), "check_unit"),
    ):
        assert count_history(_order(), ARRIVAL, [row]).movements[0].confidence == confidence
    for row in (_other_movement(area="Return"), _other_movement(po_number=None), _other_movement(posted_revision=None)):
        result = count_history(_order(), ARRIVAL, [row])
        assert result.limited and not result.movements
    many = [_other_movement(posted_revision=str(i + 1)) for i in range(26)]
    result = count_history(_order(), ARRIVAL, many)
    assert result.limited and len(result.movements) == 25


def test_referral_saves_cross_order_evidence_from_the_original_part_in_the_same_revision(monkeypatch):
    order = _order()
    command = _command(
        receipt_review=IDENTITY | dict(kind="count_review", reason="Count disputed", counted_quantity="19")
    )
    connection = Mock()
    connection.execute.return_value.fetchall.return_value = [_other_movement()]
    captured = Mock()
    monkeypatch.setattr("book_builder.service.purchases.order_detail", lambda *_: order)
    monkeypatch.setattr("book_builder.service.purchases.append_order", captured)
    _advance(
        connection,
        "Receiver",
        {"status": "partial"},
        command,
        "key",
        "digest",
        None,
        None,
        None,
        comparison=None,
        assignment=None,
    )
    connection.execute.assert_called_once()
    _, query = connection.execute.call_args.args
    assert query["part"] == TERMS["part_number"] and query["number"] == ARRIVAL.receiver_number
    assert query["after"] == ARRIVAL.recorded_at and query["order"] == 1
    captured.assert_called_once()
    record = captured.call_args.kwargs
    assert record["status"] == "partial" and record["action"] == "review_receipt" and "intent" not in record
    other = record["evidence"]["other_orders"]
    assert other["movements"][0]["po_number"] == "002072" and "Private" not in json.dumps(other)
    assert record["evidence"]["recorded_quantity"] == "20"


def test_carrier_evidence_requires_a_posted_debit_and_cannot_duplicate_or_exceed_it():
    debit = movement("reject_receipt", "Return", "2", posted_revision="8", debit_number="000873")
    handoff = IDENTITY | dict(
        kind="pickup",
        posted_revision="8",
        stock_quantity="1",
        carrier="Carrier",
        reference="PRO-07",
        picked_up_on=date.today().isoformat(),
    )
    with pytest.raises(PurchaseConflict):
        _record(_order(), handoff)
    record = _record(_order(debit), handoff, "9")
    order = _order(debit, reviews=[record])
    for update in (
        {},
        {"stock_quantity": "2", "reference": "PRO-08"},
        {"reference": "PRO-08", "picked_up_on": (date.today() + timedelta(days=1)).isoformat()},
    ):
        with pytest.raises(PurchaseConflict):
            _record(order, handoff | update, "10")
    _record(order, handoff | {"reference": "PRO-08"}, "10")
