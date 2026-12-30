"""Planning comparisons and shift handoffs use the same sealed inventory as MRP."""

import json
from datetime import UTC, date, datetime, timedelta

import pytest
from pydantic import ValidationError

from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.plan_review import (
    FollowUp,
    PlanEvidence,
    PlanReviewQuery,
    PlanStamp,
    changes_since,
    follow_up_state,
)
from book_builder.service.plan_review_service import PlanAction
from tests.test_delivery_risk import purchase_lines, sales_lines, sealed
from tests.test_purchase_date_lock import PO_1, PO_2, write_purchases
from tests.test_purchase_sizing import supplied_type
from tests.test_source_generation import source_files, write_table

DAY = date(2026, 10, 8)
NOW = datetime(2026, 10, 8, 10, tzinfo=UTC)


def plan(directory, *, demand=12, open_qty=0, stock=0, expected="10/23/2026", order="A", part="COMP"):
    directory.mkdir()
    files = directory / "dbfs"
    source_files(files, stock=stock, aggregate_on_order=open_qty)
    sales_lines(files, (order, "COMP", demand, "10/20/2026"))
    purchase_lines(files, (open_qty, 0, expected))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), DAY) as view:
        page = view.read("plan_review", {"part_number": part})["result"]
        return PlanEvidence.model_validate_json(json.dumps(page))


def stamp(evidence, policy="1"):
    return PlanStamp(
        generation_id="a" * 64,
        snapshot_id=evidence.snapshot_id,
        policy_revision=policy,
        as_of_date=evidence.as_of_date,
        policy_version=evidence.policy_version,
    )


def test_gap_twelve_to_four_counts_five_applied_and_three_less_demand_once(tmp_path):
    before = plan(tmp_path / "prior")
    now = plan(tmp_path / "current", demand=9, open_qty=5)
    old, current = before.items[0], now.items[0]
    assert (old.gap, current.gap) == (12, 4)
    delta = changes_since(stamp(before), old, stamp(now), current)
    assert delta.state == "comparable"
    assert (delta.orders, delta.purchases, delta.stock, delta.remainder) == (-3, 5, 0, 0)
    assert current.after_need == 5 and current.unknown_date == 0
    assert {link.reason for link in now.links} == {"shortage", "after_need"}
    assert changes_since(stamp(before), old, stamp(now, "2"), current).state == "policy_changed"
    different = current.model_copy(update={"stock_unit": "BOX"})
    assert changes_since(stamp(before), old, stamp(now), different).state == "unit_changed"
    overlap = current.model_copy(update={"gap": 5})
    assert changes_since(stamp(before), old, stamp(now), overlap).remainder == 1


def test_resolved_exception_is_absent_from_index_but_retains_a_verifiable_zero(tmp_path):
    shared = dict(demand=7, open_qty=7, expected="10/19/2026")
    assert not plan(tmp_path / "index", **shared, part=None).items
    assert plan(tmp_path / "detail", **shared).items[0].gap == 0
    assert not plan(tmp_path / "removed", part="MISSING").items
    late = plan(tmp_path / "risk", demand=7, open_qty=7, expected="", part=None)
    assert late.items[0].gap == 0 and late.items[0].unknown_date == 7
    assert not late.links  # The index carries no individual order routes.


def test_receipt_date_change_is_visible_even_if_the_same_quantity_remains_late(tmp_path):
    prior = plan(tmp_path / "before", open_qty=3).items[0]
    current = plan(tmp_path / "after", open_qty=3, expected="10/22/2026").items[0]
    assert prior.gap == current.gap == 9 and prior.after_need == current.after_need == 3
    assert current.first_order_need == date(2026, 10, 20)
    assert current.first_open_receipt == date(2026, 10, 22)
    assert prior.demand_signature == current.demand_signature
    assert prior.supply_signature != current.supply_signature


def test_added_date_lock_marks_only_the_relevant_follow_up_without_changing_allocations(tmp_path):
    def capture(locked):
        files = tmp_path / str(locked) / "dbfs"
        files.parent.mkdir()
        source_files(files, stock=0, aggregate_on_order=6)
        sales_lines(files, ("A", "COMP", 6, "10/20/2026"))
        write_purchases(files, {"MRPLOCK": locked}, {"MRPLOCK": False})
        with LocalInventoryViews().open(sealed(files), supplied_type("buy"), DAY) as view:
            page = view.read("plan_review", {"part_number": "COMP"})["result"]
            return PlanEvidence.model_validate_json(json.dumps(page))

    before, after = capture(False), capture(True)
    old, current = before.items[0], after.items[0]
    assert old.gap == current.gap == 0 and old.after_need == current.after_need == 6
    assert old.supply_signature != current.supply_signature
    assert old.model_copy(update={"supply_signature": current.supply_signature}) == current
    for link in before.links:
        assert "mrp_date_locked" not in link.model_dump()
        pending = FollowUp(
            link=link,
            stamp=stamp(before),
            gap=0,
            role="Purchasing",
            reason="revised_date",
            next_check=NOW + timedelta(hours=1),
        )
        expected = "changed" if link.supply_id == PO_1 else "open"
        assert follow_up_state(pending, stamp(after), after, NOW) == expected
    assert {link.supply_id: link.mrp_date_locked for link in after.links} == {PO_1: True, PO_2: None}


@pytest.mark.parametrize("check", ["shortage", "after_need"])
def test_handoff_survives_a_new_gap_but_cannot_attach_to_another_order(tmp_path, check):
    first = plan(tmp_path / "first", demand=16, open_qty=4)
    fresh = plan(tmp_path / "fresh", demand=10, open_qty=4)
    other = plan(tmp_path / "other", demand=10, open_qty=4, order="B")
    link = next(item for item in first.links if item.reason == check)
    assert link.demand_id == "demand:A:COMP:1"
    assert link.supply_id == (None if check == "shortage" else "pcmrp-po-line:100:1")
    pending = FollowUp(
        link=link,
        stamp=stamp(first),
        gap=12,
        role="Purchasing",
        reason="revised_date",
        next_check=NOW + timedelta(hours=2),
        note="Call again after lunch",
    )
    assert follow_up_state(pending, stamp(first), first, NOW) == "open"
    assert follow_up_state(pending, stamp(fresh), fresh, NOW) == "changed"
    assert follow_up_state(pending, stamp(other), other, NOW) == "stale"
    assert follow_up_state(pending, stamp(first), first, NOW + timedelta(hours=2)) == "expired"
    assert follow_up_state(pending, stamp(fresh, "2"), fresh, NOW) == "stale"


def test_filling_one_of_two_identical_sales_lines_cannot_transfer_its_follow_up(tmp_path):
    def capture(first_shipped):
        files = tmp_path / str(first_shipped) / "dbfs"
        files.parent.mkdir()
        source_files(files, stock=0, aggregate_on_order=0)
        row = dict(SONO="A", PARTNO="COMP", ORQTYREQ=5, COMPLETE="N", DATEREQ="10/20/2026")
        write_table(
            files,
            "SALES",
            "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10)",
            [row | {"QTYSHIP": first_shipped}, row | {"QTYSHIP": 0}],
        )
        purchase_lines(files, (0, 0, ""))
        with LocalInventoryViews().open(sealed(files), supplied_type("buy"), DAY) as view:
            page = view.read("plan_review", {"part_number": "COMP"})["result"]
            return PlanEvidence.model_validate_json(json.dumps(page))

    first, refreshed = capture(0), capture(5)
    left, right = first.links
    (survivor,) = refreshed.links
    assert left.demand_id == survivor.demand_id  # The planner renumbers open occurrences.
    assert left.key != survivor.key and left.key != right.key
    assert left.ambiguous_order_line and right.ambiguous_order_line
    assert not survivor.ambiguous_order_line
    waiting = FollowUp(
        link=left, stamp=stamp(first), gap=10, role="Production", reason="schedule", next_check=NOW + timedelta(days=1)
    )
    assert follow_up_state(waiting, stamp(first), first, NOW) == "open"
    assert follow_up_state(waiting, stamp(refreshed), refreshed, NOW) == "stale"
    replacement = stamp(first).model_copy(update={"generation_id": "b" * 64})
    assert follow_up_state(waiting, replacement, first, NOW) == "stale"


def test_existing_follow_up_is_matched_after_the_five_hundredth_need(tmp_path):
    first = plan(tmp_path / "first", demand=1, order="Z")
    (last,) = first.links
    with pytest.raises(ValidationError):
        PlanReviewQuery(part_number="COMP", tracked=(last.key,))
    waiting = FollowUp(
        link=last, stamp=stamp(first), gap=1, role="Purchasing", reason="schedule", next_check=NOW + timedelta(days=1)
    )
    files = tmp_path / "next"
    source_files(files, stock=0, aggregate_on_order=0)
    earlier = [(f"A{i:04d}", "COMP", 1, "10/19/2026") for i in range(501)]
    sales_lines(files, *earlier, ("Z", "COMP", 1, "10/20/2026"))
    purchase_lines(files, (0, 0, ""))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), DAY) as view:
        params = {"part_number": "COMP"}
        ordinary = view.read("plan_review", params)["result"]
        assert ordinary["link_count"] == 502 and len(ordinary["links"]) == 500
        page = view.read("plan_review", params | {"tracked": [last.key]})["result"]
        current = PlanEvidence.model_validate_json(json.dumps(page))
    assert current.link_count == 502 and len(current.links) == 501
    assert current.links[-1] == last
    assert follow_up_state(waiting, stamp(current), current, NOW) == "changed"


def test_follow_up_requires_a_bound_link_a_time_zone_and_no_client_supplied_amounts():
    action = {
        "action": "assign",
        "expected_context": {
            "instance_id": "0b458b86-57a7-428e-883c-b01a45428847",
            "actor_sid": "S-1-5-21-1-2-3-1234",
        },
        "expected_revision": None,
        "part_number": "Comp",
        "link_key": "1" * 64,
        "stamp": {
            "generation_id": "a" * 64,
            "policy_revision": "1",
            "policy_version": "stores",
            "snapshot_id": "planning:capture",
            "as_of_date": "2026-10-08",
        },
        "handoff": {"role": "Production", "reason": "stock_check", "next_check": "2026-10-08T12:00:00-05:00"},
    }
    parsed = PlanAction.model_validate_json(json.dumps(action))
    assert parsed.handoff.next_check == datetime(2026, 10, 8, 17, tzinfo=UTC)
    for invalid in [
        {"handoff": {**action["handoff"], "next_check": "2026-10-08T12:00:00"}},
        {"handoff": {**action["handoff"], "note": "a" * 401}},
        {"link_key": None},
        {"gap": 999},
        {"action": "review"},
        {"action": "resolve", "handoff": None},
    ]:
        with pytest.raises(ValidationError):
            PlanAction.model_validate_json(json.dumps(action | invalid))
