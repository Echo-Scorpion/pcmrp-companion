"""Bound the evidence a stockroom worker may treat as an actual issue."""

import json
from decimal import Decimal
from itertools import permutations, product

from book_builder.service.lot_trace import compare_lot, parse_lot_export, review_lot_export
from pilot_tests.test_inventory_lot_trace import trace


def test_lot_review_and_lookup_agree_across_the_last_receipted_millionth():
    # Allocate the same five units in two different ways. A partial list of
    # the jobs on an over-issued receipt could wrongly clear a stock enquiry.
    states = ("accepted", "held", "reversed", "rejected")
    for state, split, extra, reverse in product(states, (1, 2_500_000), (-1, 0, 1), (False, True)):
        source = trace()
        source["receipts"][0]["state"] = state
        for row, amount in zip(source["issues"], (split, 5_000_000 - split + extra), strict=True):
            row["quantity"] = format(Decimal(amount).scaleb(-6), "f")
        if reverse:
            source["issues"].reverse()
        export = parse_lot_export(json.dumps(source).encode())
        review = review_lot_export(export)
        result = compare_lot(export, "Batch-7")
        expected = {"I1", "I2"} if state == "accepted" and extra <= 0 else set()
        assert {row.issue_id for row in result.confirmed} == expected
        assert set(review["confirmed_issue_ids"]) == expected
        assert len(result.confirmed) + len(result.gaps) == 2
        if expected:
            assert not review["blockers"] and not review["gaps"]
            assert sum(Decimal(row.quantity) for row in result.confirmed) == Decimal(5) + Decimal(extra).scaleb(-6)
        else:
            reason = "receipt_not_accepted" if state != "accepted" else "excess_quantity"
            assert {gap.reason for gap in result.gaps} == {reason}
            if state == "accepted":
                assert review["blockers"] == ["excess_quantity"]
        other = compare_lot(export, "batch-7")
        assert not other.receipts and not other.confirmed and not other.gaps


def test_cross_lot_collisions_never_choose_a_job_by_import_order():
    for collision in ("none", "receipt_id", "receiver_line", "issue_id"):
        source = trace()
        sibling = {**source["receipts"][0], "receipt_id": "R2", "lot": "Batch-8"}
        if collision == "receipt_id":
            sibling["receipt_id"] = "R1"
        if collision == "receiver_line":
            sibling["lot"] = "Batch-7"
        third = {
            **source["issues"][0],
            "receipt_id": sibling["receipt_id"],
            "lot": sibling["lot"],
            "issue_id": "I1" if collision == "issue_id" else "I3",
            "quantity": "1",
            "job": "WO-3",
            "parent": "ROOT-3",
        }
        for receipts, issues in product(
            permutations([*source["receipts"], sibling]), permutations([*source["issues"], third])
        ):
            data = {**source, "receipts": receipts, "issues": issues}
            export = parse_lot_export(json.dumps(data).encode())
            review = review_lot_export(export)
            jobs = {row.job for row in compare_lot(export, "Batch-7").confirmed}
            elsewhere = {row.job for row in compare_lot(export, "Batch-8").confirmed}
            if collision == "none":
                assert not review["blockers"]
                assert jobs == {"WO-1", "WO-2"} and elsewhere == {"WO-3"}
            else:
                expected = ["duplicate_identity"]
                if collision == "receipt_id":
                    # One receipt ID now refers to two different lots.
                    expected.append("lot_mismatch")
                assert review["blockers"] == expected
                assert not review["confirmed_issue_ids"]
                # I2 retains its own unambiguous receipt only when it was
                # the other issue ID that collided, never a receipt identity.
                assert jobs == ({"WO-2"} if collision == "issue_id" else set())
                assert not elsewhere
