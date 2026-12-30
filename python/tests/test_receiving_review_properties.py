"""Bounded checks against the approval, count-referral and pickup APIs."""

from datetime import timedelta
from itertools import product

import pytest

from book_builder.service.purchase_receipts import validate_receipt
from book_builder.service.purchase_values import PurchaseConflict
from book_builder.service.receipt_review_values import COUNT_HISTORY_LIMIT
from book_builder.service.receipt_reviews import count_history
from tests.test_receipt_reviews import ARRIVAL, IDENTITY, INSPECT, _command, _order, _record
from tests.test_replacement_delivery import movement


def _move(action, area, quantity, approved="7"):
    request = {
        "line_id": str(ARRIVAL.line_id),
        "receiver_number": ARRIVAL.receiver_number,
        "packing_slip": ARRIVAL.packing_slip,
        "received_date": ARRIVAL.received_date.isoformat(),
        "area": area,
        "stock_quantity": str(quantity),
    }
    return _command(action, receipt=request, inspection_revision=approved, reason="Reviewed disposition")


def test_an_inspection_decision_is_never_a_release_and_permissions_shrink_as_each_piece_moves():
    for accepted in range(5):
        for rejected in range(5 - accepted):
            undecided = 4 - accepted - rejected
            plan = INSPECT | {
                "lot_quantity": "4",
                "sample_quantity": "1",
                "release_quantity": str(accepted),
                "return_quantity": str(rejected),
                "undecided_quantity": str(undecided),
            }
            decision = _record(_order(), plan)
            events = []
            actions = [("accept_receipt", "Stores")] * accepted + [("reject_receipt", "Return")] * rejected
            for step in range(len(actions) + 1):
                order = _order(*events, reviews=(decision,))
                balance = order.balances[0]
                (lot,) = balance.holds[0].lots
                assert int(balance.held_quantity) == 20 - step
                assert int(balance.usable_quantity) == actions[:step].count(("accept_receipt", "Stores"))
                assert int(balance.rejected_quantity) == actions[:step].count(("reject_receipt", "Return"))
                assert balance.open_quantity == "0"
                assert int(lot.undecided_quantity) == undecided
                for action, area in (("accept_receipt", "Stores"), ("reject_receipt", "Return")):
                    allowed = actions[step:].count((action, area))
                    if allowed:
                        validate_receipt(order, _move(action, area, allowed))
                    for amount, revision in ((allowed + 1, "7"), (1, None), (1, "8")):
                        with pytest.raises(PurchaseConflict, match="inspection_decision"):
                            validate_receipt(order, _move(action, area, amount, revision))
                if step < len(actions):
                    action, area = actions[step]
                    events.append(
                        movement(
                            action,
                            area,
                            "1",
                            posted_revision=str(8 + step),
                            inspection_revision="7",
                            debit_number=f"{901 + step:06}" if action == "reject_receipt" else None,
                        )
                    )
            # A count change invalidates the sample even before any piece is moved.
            corrected = movement("correct_receipt", "Hold", "1", posted_revision="8")
            recounted = _order(corrected, reviews=(decision,))
            assert recounted.balances[0].holds[0].lots == ()
            for action, area in (("accept_receipt", "Stores"), ("reject_receipt", "Return")):
                with pytest.raises(PurchaseConflict, match="inspection_decision"):
                    validate_receipt(recounted, _move(action, area, 1))


def test_pickup_evidence_is_independent_and_no_partial_sequence_can_claim_more_than_the_debit():
    for returned in range(1, 6):
        debit = movement("reject_receipt", "Return", str(returned), debit_number="000911", posted_revision="8")
        recorded = []
        for picked in range(returned + 1):
            order = _order(debit, reviews=tuple(recorded))
            draft = {
                "kind": "pickup",
                "receiver_number": debit.receiver_number,
                "posted_revision": "8",
                "carrier": "Test carrier",
                "reference": f"SHIP-{picked}",
                "stock_quantity": "1",
                "picked_up_on": debit.received_date.isoformat(),
            }
            revision = str(9 + picked)
            for reference in ("000911", debit.receiver_number, *(f"ship-{n}" for n in range(picked))):
                with pytest.raises(PurchaseConflict, match="invalid_pickup"):
                    _record(order, draft | {"reference": reference}, revision)
            with pytest.raises(PurchaseConflict, match="invalid_pickup"):
                _record(order, draft | {"stock_quantity": str(returned - picked + 1)}, revision)
            with pytest.raises(PurchaseConflict, match="invalid_pickup"):
                _record(
                    order, draft | {"picked_up_on": (debit.received_date - timedelta(days=1)).isoformat()}, revision
                )
            if picked < returned:
                recorded.append(_record(order, draft, revision))
            assert order.balances == _order(debit).balances
            assert debit.unanswered_quantity == str(returned) and debit.credit is None


def test_a_saved_count_referral_reveals_only_verified_same_part_movements_and_marks_ambiguous_sequences():
    order = _order()
    basis = dict(
        order_id="2",
        po_number="002072",
        receiver_number="000080",
        posted_revision="6",
        status="verified",
        operation="receive_po",
        area="Stores",
        stock_quantity="3",
        stock_unit=ARRIVAL.terms.stock_unit,
        part_number=ARRIVAL.terms.part_number,
        recorded_at=ARRIVAL.recorded_at + timedelta(minutes=1),
        received_date=ARRIVAL.received_date.isoformat(),
    )
    allowed = {
        "order_id",
        "po_number",
        "receiver_number",
        "posted_revision",
        "operation",
        "area",
        "stock_quantity",
        "stock_unit",
        "received_date",
        "confidence",
    }
    for other, same_part, verified, same_unit, later in product((True, False), repeat=5):
        row = basis | {
            "order_id": "2" if other else order.order_id,
            "status": "verified" if verified else "unknown",
            "part_number": basis["part_number"] if same_part else "OTHER",
            "stock_unit": basis["stock_unit"] if same_unit else "BX",
            "recorded_at": basis["recorded_at"] if later else ARRIVAL.recorded_at,
        }
        evidence = count_history(order, ARRIVAL, [row])
        enriched = row | dict(supplier_id="V2", price="3.75", packing_slip="S-9", actor="Test", notes="Private")
        assert count_history(order, ARRIVAL, [enriched]) == evidence
        if other and same_part and verified:
            (item,) = evidence.movements
            assert item.confidence == (
                "check_unit" if not same_unit else "later_posting" if later else "check_sequence"
            )
            assert set(item.model_dump(mode="json")) == allowed
        else:
            assert not evidence.movements
    for size in (COUNT_HISTORY_LIMIT - 1, COUNT_HISTORY_LIMIT, COUNT_HISTORY_LIMIT + 1):
        rows = [basis | {"receiver_number": f"{100 + n:06}"} for n in range(size)]
        retained = count_history(order, ARRIVAL, rows)
        assert retained.limited is (size > COUNT_HISTORY_LIMIT)
        assert [item.receiver_number for item in retained.movements] == [
            row["receiver_number"] for row in rows[:COUNT_HISTORY_LIMIT]
        ]


def test_box_labels_partition_only_the_selected_destination_after_rejections_and_releases():
    for released, returned in product(range(4), repeat=2):
        events = []
        if released:
            events.append(movement("accept_receipt", "Stores", str(released), posted_revision="8"))
        if returned:
            events.append(
                movement("reject_receipt", "Return", str(returned), debit_number="000911", posted_revision="9")
            )
        order = _order(*events)
        for area, total in (("Stores", released), ("Hold", 20 - released - returned)):
            for count in {1, total - 1, total, total + 1}:
                if count < 1:
                    continue
                labels = IDENTITY | {
                    "kind": "labels",
                    "recounted": True,
                    "boxes": [{"area": area, "quantity": str(count)}],
                }
                if total == count:
                    saved = _record(order, labels, "10")
                    assert saved.review.boxes[0].area == area
                    if count > 1:
                        split = [{"area": area, "quantity": str(n)} for n in (1, count - 1)]
                        assert len(_record(order, labels | {"boxes": split}, "10").review.boxes) == 2
                else:
                    with pytest.raises(PurchaseConflict, match="invalid_label_set"):
                        _record(order, labels, "10")
