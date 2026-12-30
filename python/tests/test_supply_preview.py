"""One admitted plan, a PO trace and temporary proposals over the same evidence."""

import json
from dataclasses import replace
from datetime import date

import pytest
from pydantic import ValidationError

from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.purchase_read import BuyerReportPage, BuyerReportQuery
from book_builder.service.supply_preview import (
    SupplyPreview,
    SupplyPreviewQuery,
    attach_planned_arrivals,
    preview_supply,
)
from pcmrp.production_planning import plan_inventory
from tests.test_delivery_risk import purchase_lines, sales_lines, sealed
from tests.test_purchase_date_lock import PO_1, write_purchases
from tests.test_purchase_sizing import supplied_type
from tests.test_source_generation import source_files

DAY = date(2026, 10, 18)
FIRST = "pcmrp-po-line:100:1"


def trace(view, proposal=None, supply_id=FIRST):
    params = {"part_number": "Comp", "supply_id": supply_id, "proposal": proposal}
    query = SupplyPreviewQuery.model_validate_json(json.dumps(params))
    page = view.read("supply_preview", query.model_dump(mode="json"))
    return SupplyPreview.model_validate_json(json.dumps(page["result"]))


@pytest.mark.parametrize("amounts", [(10,), (6, 4)])
def test_buyer_report_traces_and_moves_one_accepted_arrival_without_reusing_the_native_line(
    tmp_path, monkeypatch, amounts
):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=10)
    sales_lines(files, ("A", "COMP", 10, "10/20/2026"))
    write_purchases(files, {"ONORDER": 12, "QTYREC": 2, "DLRYDATE": "11/03/2026"})
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), DAY) as view:
        native = view._planning.capture()
        (parent,) = native.purchase_supply
        dates = ("2026-10-23", "2026-10-25")
        # Accepted schedules partition stock outstanding, never the original receipts.
        arrivals = tuple(
            replace(
                parent,
                supply_id=f"{PO_1}:arrival:{dates[i]}",
                quantity_ordered=amount,
                quantity_received=0,
                available_date=dates[i],
            )
            for i, amount in enumerate(amounts)
        )
        planned = replace(native, snapshot_id="planning:accepted", purchase_supply=arrivals, _encoding=None)
        monkeypatch.setattr(view._planning, "capture", lambda: planned)
        page = view.read("buyer_report", BuyerReportQuery().model_dump(mode="json"))["result"]
        report = BuyerReportPage.model_validate_json(json.dumps(page))
        (line,) = report.items
        assert line.due_date == date(2026, 11, 3) and float(line.stock_open) == 10
        assert [a.supply_id for a in line.planning_arrivals] == [a.supply_id for a in arrivals]
        assert trace(view, supply_id=PO_1).state == "unresolved"
        for i, arrival in enumerate(line.planning_arrivals):
            before = trace(view, supply_id=arrival.supply_id)
            assert before.snapshot_id == report.planning_snapshot and before.mrp_date_locked
            assert before.available_date == arrival.day == date.fromisoformat(dates[i])
            assert before.current.open_quantity == amounts[i] == float(arrival.stock_quantity)
            assert before.needs[0].current.applied == amounts[i]
            move = dict(
                snapshot_id=report.planning_snapshot,
                open_quantity=arrival.stock_quantity,
                move_quantity=arrival.stock_quantity,
                move_date="2026-10-19",
            )
            changed = trace(view, move, arrival.supply_id)
            assert changed.current == before.current and changed.proposed.short == 0
            assert changed.needs[0].proposed.moved == amounts[i]
            assert changed.needs[0].proposed.after_need == 10 - amounts[i]
            assert trace(view, supply_id=arrival.supply_id) == before
        detail = view.read("detail", {"part_number": "COMP"})["result"]["evidence"]
        locked = {row["supply_id"] for row in detail["supply"] if row.get("mrp_date_locked")}
        assert locked == {a.supply_id for a in arrivals}
        review = view.read("plan_review", {"part_number": "COMP"})["result"]
        assert {link["supply_id"] for link in review["links"] if link.get("mrp_date_locked")} == locked
        for difference in ({"stock_open": "9"}, {"part_number": "OTHER"}):
            unmatched = line.model_dump(exclude={"planning_arrivals"}) | difference
            attach_planned_arrivals(planned, [unmatched])
            assert unmatched["planning_arrivals"] == []
        duplicates = [line.model_dump(exclude={"planning_arrivals"}) for _ in range(2)]
        attach_planned_arrivals(planned, duplicates)
        assert all(item["planning_arrivals"] == [] for item in duplicates)
        assert parent.quantity_received == 2


def test_partial_line_links_only_its_two_builds_and_identifies_free_stock(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=14)
    sales_lines(files, ("A", "COMP", 4, "10/19/2026"), ("B", "COMP", 3, "10/22/2026"))
    purchase_lines(files, (15, 3, "10/17/2026"), (2, 0, "10/29/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), DAY) as view:
        report = trace(view)
        assert report.state == "ready"
        assert report.part_number == "COMP" and report.supply_id == FIRST
        assert report.stock_unit == "EA" and report.available_date == date(2026, 10, 17)
        assert (report.current.open_quantity, report.current.unallocated, report.current.short) == (12, 5, 0)
        assert [(row.demand_id, row.current.applied, row.current.overdue) for row in report.needs] == [
            ("demand:A:COMP:1", 4, 4),
            ("demand:B:COMP:1", 3, 3),
        ]
        second = trace(view, supply_id="pcmrp-po-line:101:1")
        assert not second.needs and second.current.unallocated == 2
        assert trace(view, supply_id="pcmrp-po-line:0100:1").state == "unresolved"


def test_preview_split_or_resize_compares_competing_orders_and_leaves_capture_unchanged(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=8)
    sales_lines(files, ("A", "COMP", 4, "10/20/2026"), ("B", "COMP", 4, "10/25/2026"))
    write_purchases(files, {"ONORDER": 10, "QTYREC": 2, "DLRYDATE": "10/23/2026"})
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), DAY) as view:
        before = trace(view, supply_id=PO_1)
        assert before.mrp_date_locked
        assert before.current.short == 0 and before.needs[0].current.after_need == 4
        change = dict(snapshot_id=before.snapshot_id, open_quantity="8", move_quantity="4", move_date="2026-10-19")
        split = trace(view, change, PO_1)
        first, next_need = split.needs
        assert first.current.after_need == 4 and first.proposed.after_need == 0
        assert first.proposed.moved == 4 and next_need.proposed.moved == 0
        assert next_need.proposed.applied == 4 and next_need.proposed.short == 0
        assert split.proposed.open_quantity == 8 and split.proposed.short == 0
        smaller = trace(view, change | {"open_quantity": "4"}, PO_1)
        assert smaller.proposed.short == 4 and smaller.needs[1].proposed.short == 4
        assert trace(view, change | {"snapshot_id": "another-plan"}, PO_1).state == "changed"
        assert trace(view, supply_id=PO_1) == before


def test_undated_purchase_keeps_the_build_path_and_unknown_distinct_from_late(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=8)
    purchase_lines(files, (8, 0, ""))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), DAY) as view:
        original = trace(view)
        (need,) = original.needs
        assert need.demand_id == "demand:SO1:UTLN-TEST:1/001:COMP"
        assert need.planning_demand_id == "demand:SO1:UTLN-TEST:1"
        assert (need.current.unknown_date, need.current.after_need, need.current.short) == (8, 0, 2)
        larger = trace(view, dict(snapshot_id=original.snapshot_id, open_quantity="10"))
        assert larger.needs[0].proposed.unknown_date == 10 and larger.proposed.short == 0
        cancelled = trace(view, dict(snapshot_id=original.snapshot_id, open_quantity="0"))
        assert cancelled.proposed.open_quantity == 0 and cancelled.needs[0].proposed.short == 10


def test_rescheduling_cannot_remove_a_peg_or_clear_a_hold(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=8)
    sales_lines(files, ("A", "COMP", 4, "10/20/2026"), ("B", "COMP", 4, "10/25/2026"))
    purchase_lines(files, (8, 0, "10/28/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), DAY) as view:
        snapshot = view._planning.capture()
    original = snapshot.purchase_supply[0]
    proposal = dict(snapshot_id=snapshot.snapshot_id, open_quantity="8", move_quantity="4", move_date="2026-10-19")
    query = SupplyPreviewQuery.model_validate_json(
        json.dumps(dict(part_number="COMP", supply_id=FIRST, proposal=proposal))
    )
    pegged = replace(snapshot, purchase_supply=(replace(original, peg_demand_id="demand:B:COMP:1"),))
    result = preview_supply(pegged, plan_inventory(pegged), frozenset(), query)
    assert result.peg_demand_id == "demand:B:COMP:1"
    assert result.proposed.short == 4 and result.needs[0].proposed.moved == 4
    assert [need.sales_order for need in result.needs] == ["B"]
    assert result.proposed.unallocated == 4
    held = replace(snapshot, purchase_supply=(replace(original, held=True),))
    result = preview_supply(held, plan_inventory(held), frozenset(), query)
    assert result.state == "blocked" and "purchase_supply_hold" in result.reasons and result.proposed is None


@pytest.mark.parametrize(
    "proposal",
    [
        {"open_quantity": "4", "move_quantity": "5", "move_date": "2026-10-19"},
        {"open_quantity": "4", "move_quantity": "2"},
        {"open_quantity": "-1"},
        {"open_quantity": "8", "move_date": "2026-10-19"},
        {"open_quantity": "8", "move_quantity": "1", "move_date": "2026-10-32"},
    ],
)
def test_invalid_proposal_is_rejected_before_the_worker(proposal):
    with pytest.raises(ValidationError):
        SupplyPreviewQuery.model_validate_json(
            json.dumps(dict(part_number="COMP", supply_id=FIRST, proposal={"snapshot_id": "plan", **proposal}))
        )
