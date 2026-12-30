"""Compare whole-line physical arrivals with two recorded supplier commitments."""

import json
from datetime import date
from types import SimpleNamespace
from uuid import UUID

import pytest

from book_builder.service.promise_score import Arrival, PromiseQuery, score_order, totals
from book_builder.service.purchase_values import SupplierConfirmation

A, B = UUID(int=1), UUID(int=2)
DAY = date(2026, 11, 30)


def confirmed(revision, promised, *, lines=(), splits=None, acknowledged="2026-10-01"):
    data = {
        "reference": f"ACK-{revision}",
        "acknowledged_on": acknowledged,
        "promised_date": promised,
        "lines": [{"line_id": str(line), "promised_date": when} for line, when in lines],
    }
    if splits is not None:
        data["split_promises"] = [
            {"line_id": str(A), "promised_date": when, "stock_quantity": str(qty)} for when, qty in splits
        ]
    return revision, SupplierConfirmation.model_validate_json(json.dumps(data))


def receipt(line, revision, when="2026-10-20", quantity=10, operation="receive_po", area="Stores"):
    return Arrival(
        line_id=line,
        stock_quantity=str(quantity),
        received_date=date.fromisoformat(when),
        area=area,
        packing_slip="SAMPLE",
        receiver_number="000001",
        operation=operation,
        posted_revision=revision,
    )


def evaluate(promises, receipts, *, issued=1, status="received", single=True, query=None):
    def line(identity, part):
        return SimpleNamespace(
            line_id=identity,
            part_number=part,
            stock_quantity="10",
            units_per_purchase="1",
            stock_unit="EA",
            expected_date=date(2026, 10, 20),
        )

    document = SimpleNamespace(
        supplier_id="V1", supplier_name="Supply", lines=[line(A, "SEAL"), line(B, "PLATE")][: 1 if single else 2]
    )
    row = {"order_id": 7, "po_number": "000021", "issued_revision": issued, "status": status}
    return list(score_order(row, document, promises, receipts, DAY, query or PromiseQuery()))


def test_two_on_latest_one_on_first_and_one_changed_line_on_the_same_denominator():
    first = confirmed(2, "2026-10-20", lines=[(A, "2026-10-18")])
    next_date = confirmed(3, "2026-10-20")
    events = [receipt(A, 4), receipt(B, 5)]
    rows = evaluate([first, next_date], events, single=False)
    score = totals(rows)
    assert (score.eligible, score.first_on_time, score.latest_on_time, score.changed) == (2, 1, 2, 1)
    assert rows[0].line_id == A and rows[0].first.reference == "ACK-2"
    assert rows[0].latest.reference == "ACK-3" and rows[0].completed == date(2026, 10, 20)
    assert rows[1].line_id == B and rows[1].first.promised == rows[1].latest.promised
    filtered = evaluate([first, next_date], events, single=False, query=PromiseQuery(part_number="Plate"))
    assert len(filtered) == 1 and filtered[0].line_id == B


def test_requested_dates_and_withdrawn_promises_do_not_fill_the_missing_date():
    for promises in ([], [confirmed(2, None)], [confirmed(2, "2026-10-20"), confirmed(3, None)]):
        rows = evaluate(promises, [receipt(A, 5)])
        assert rows[0].status == "missing_promise"
        assert totals(rows).eligible == 0 and rows[0].latest is None


def test_only_a_full_split_schedule_for_the_then_open_balance_is_comparable():
    scheduled = confirmed(4, None, splits=[("2026-10-15", 2), ("2026-10-20", 5)])
    events = [receipt(A, 3, "2026-10-12", 3), receipt(A, 5, "2026-10-20", 7)]
    rows = evaluate([confirmed(2, "2026-10-18"), scheduled], events)
    assert rows[0].latest.split and rows[0].latest.promised == rows[0].completed
    assert totals(rows).first_on_time == 0 and totals(rows).latest_on_time == 1
    mismatch = confirmed(4, None, splits=[("2026-10-15", 2), ("2026-10-20", 8)])
    assert evaluate([mismatch], events)[0].status == "invalid_schedule"


def test_later_confirmation_for_other_work_cannot_rewrite_a_completed_delivery():
    promises = [confirmed(2, "2026-10-18"), confirmed(4, "2026-10-23")]
    rows = evaluate(promises, [receipt(A, 3), receipt(B, 5)], single=False)
    assert rows[0].first == rows[0].latest and rows[0].latest.reference == "ACK-2"
    assert rows[1].latest.reference == "ACK-4"
    assert totals(rows).latest_on_time == 1


def test_inspection_uses_physical_arrival_only_and_a_correction_reopens_the_balance():
    promise = [confirmed(2, "2026-10-20")]
    held = receipt(A, 3, area="Hold")
    assert evaluate(promise, [held])[0].status == "inspection"
    accepted = receipt(A, 4, "2026-10-25", operation="accept_receipt")
    accepted_rows = evaluate(promise, [held, accepted])
    assert accepted_rows[0].completed == held.received_date and totals(accepted_rows).eligible == 1
    rejected = receipt(A, 4, "2026-10-25", operation="reject_receipt", area="Return")
    assert evaluate(promise, [held, rejected])[0].status == "returned"
    corrected = receipt(A, 4, "2026-10-22", quantity=2, operation="correct_receipt", area="Hold")
    partial = receipt(A, 5, "2026-10-23", quantity=8, operation="accept_receipt")
    assert evaluate(promise, [held, corrected, partial])[0].status == "open"


@pytest.mark.parametrize(
    "promises,issued,status,reason",
    [
        ([confirmed(2, "2026-10-20")], 3, "received", "different_issue"),
        ([confirmed(2, "2026-10-23", acknowledged="2026-10-22")], 1, "received", "invalid_dates"),
        ([confirmed(2, "2026-09-30")], 1, "received", "invalid_dates"),
        ([confirmed(2, "2026-10-20")], 1, "cancelled", "cancelled"),
        ([confirmed(2, "2026-10-20")], 1, "uncertain", "unverified"),
    ],
)
def test_noncomparable_lines_remain_visible_outside_both_rates(promises, issued, status, reason):
    rows = evaluate(promises, [receipt(A, 5)], issued=issued, status=status)
    assert rows[0].status == reason
    counts = totals(rows)
    assert counts.lines == 1 and counts.eligible == counts.first_on_time == counts.latest_on_time == 0
