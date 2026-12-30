"""Buyer-visible exceptions over one admitted synthetic Inventory selection."""

import json
from dataclasses import replace
from datetime import date

import pytest

from book_builder.service.api import InventoryPage, InventoryQuery
from book_builder.service.inventory_view import InventoryView, LocalInventoryViews
from pcmrp.db import normalize_part_number
from tests.test_purchase_sizing import supplied_type
from tests.test_source_generation import prepare, source_files, write_table


def planning_page(view, **filters):
    query = InventoryQuery.model_validate_json(
        json.dumps(
            {
                "shortages_and_delivery_risks": True,
                "include_purchase_sizing": True,
                "include_demand_breakdown": True,
                **filters,
            }
        )
    )
    result = view.read("query", query.model_dump(mode="json"))["result"]
    return InventoryPage.model_validate_json(json.dumps(result))


def purchase_lines(files, *lines):
    write_table(
        files,
        "PURCHASE",
        "PONO C(6); ITEMNO C(4); PARTNO C(20); ONORDER N(12,2); QTYREC N(12,2); "
        "COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4)",
        [
            dict(
                PONO=str(ordinal),
                ITEMNO="1",
                PARTNO="COMP",
                ONORDER=ordered,
                QTYREC=received,
                COMPLETE="N",
                DLRYDATE=expected,
                UNIT="EA",
            )
            for ordinal, (ordered, received, expected) in enumerate(lines, 100)
        ],
    )


def sales_lines(files, *lines):
    write_table(
        files,
        "SALES",
        "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10)",
        [
            dict(SONO=order, PARTNO=part, ORQTYREQ=qty, COMPLETE="N", DATEREQ=need)
            for order, part, qty, need in lines
        ],
    )


def sealed(files):
    return prepare(files.parent / "sealed", {file.name: file.read_bytes() for file in files.iterdir()})


def test_friday_receipt_covers_tuesday_build_quantity_but_flags_ten_at_risk(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=10, order_multiple=5)
    purchase_lines(files, (12, 2, "10/23/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        page = planning_page(view)
        assert {row.partno for row in page.items} == {"COMP", "UTLN-TEST"}
        part = next(row for row in page.items if row.partno == "COMP")
        assert (part.order_demand, part.allocated_supply, part.to_make) == (10, 10, 0)
        assert (part.purchase_sizing.status, part.purchase_sizing.purchase_quantity) == ("no_shortage", 0)
        assert part.delivery_risk.allocated_purchase_supply == 10
        assert part.delivery_risk.after_need == 10
        affected = part.delivery_risk.first_demand
        assert affected.need_by_date == date(2026, 10, 20)
        assert affected.planning_demand_id == "demand:SO1:UTLN-TEST:1" and affected.kind is None
        detail = view.read("detail", {"part_number": "COMP"})["result"]
        (allocation,) = detail["evidence"]["allocations"]
        assert allocation["timing_reasons"] == ["purchase_delivery_after_need"]
        assert allocation["timing_bucket"] == "after_need"
        assert allocation["demand_id"] == affected.demand_id == "demand:SO1:UTLN-TEST:1/001:COMP"
        assert allocation["supply_id"] == "pcmrp-po-line:100:1"


def test_competing_direct_orders_only_flag_their_own_applied_balance(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=20, order_multiple=5)
    sales_lines(files, ("A", "COMP", 6, "10/20/2026"), ("B", "COMP", 4, "10/23/2026"), ("C", "COMP", 2, ""))
    purchase_lines(
        files,
        (2, 0, ""),  # A has no expected receipt for two.
        (3, 0, "10/07/2026"),  # A's next three are overdue.
        (1, 0, "10/20/2026"),
        (4, 0, "10/23/2026"),  # Late for A, on time for B which actually uses it.
        (10, 0, "11/01/2026"),  # C has no need date. Eight units remain unallocated.
    )
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        (part,) = planning_page(view).items
        assert (part.order_demand, part.open_purchase_supply, part.allocated_supply, part.to_make) == (12, 20, 12, 0)
        risk = part.delivery_risk
        assert (risk.after_need, risk.overdue, risk.unknown_date, risk.held) == (0, 3, 4, 0)
        assert risk.first_demand.need_by_date == date(2026, 10, 20)
        assert risk.first_demand.planning_demand_id == "demand:A:COMP:1"
        detail = view.read("detail", {"part_number": "COMP"})["result"]
        assert [
            (line["demand_id"], line["quantity"], line.get("timing_reasons"))
            for line in detail["evidence"]["allocations"]
        ] == [
            ("demand:A:COMP:1", 2, ["purchase_delivery_date_missing"]),
            ("demand:A:COMP:1", 3, ["purchase_delivery_overdue"]),
            ("demand:A:COMP:1", 1, []),
            ("demand:B:COMP:1", 4, []),
            ("demand:C:COMP:1", 2, ["demand_need_date_missing"]),
        ]


def test_direct_sale_of_a_purchased_part_nets_only_open_unshipped_demand(tmp_path):
    files = tmp_path / "dbfs"
    files.mkdir()
    write_table(
        files,
        "PARTMAST",
        "PARTNO C(20); PART_ASSY C(1); ONHAND N(12,2); AREA2QTY N(12,2); ONORDER N(12,2); "
        "PORATIO N(12,4); UNIT C(6); POUNIT C(6); ORDMULT N(9,2)",
        [
            dict(
                PARTNO="COMP",
                PART_ASSY="P",
                ONHAND=1,
                AREA2QTY=1,
                ONORDER=1,
                PORATIO=1,
                UNIT="EA",
                POUNIT="EA",
                ORDMULT=1,
            ),
            dict(PARTNO="REFERENCE", PART_ASSY="P"),
        ],
    )
    write_table(
        files,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2)",
        [dict(BOMNO="COMP", PARTNO="REFERENCE", ITEMNO="001", QTY=4)],
    )
    write_table(
        files,
        "SALES",
        "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10)",
        [
            # The earlier sale would consume all three units if its completion flag were ignored.
            dict(SONO="CLOSED", PARTNO="COMP", ORQTYREQ=3, QTYSHIP=0, COMPLETE="Y", DATEREQ="10/19/2026"),
            dict(SONO="OPEN", PARTNO="COMP", ORQTYREQ=7, QTYSHIP=2, COMPLETE="N", DATEREQ="10/20/2026"),
        ],
    )
    purchase_lines(files, (3, 2, "10/19/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        (part,) = planning_page(view).items
        assert part.partno == "COMP"
        assert (part.replenishment_basis.part_assy, part.replenishment_basis.sourcing) == ("P", "buy")
        assert part.replenishment_basis.first_order_need == date(2026, 10, 20)
        assert (part.order_demand, part.planning_eligible_on_hand, part.open_purchase_supply) == (5, 2, 1)
        assert (part.allocated_supply, part.to_make) == (3, 2)
        assert (part.purchase_sizing.status, part.purchase_sizing.purchase_quantity) == ("sized", 2)

        evidence = view.read("detail", {"part_number": "COMP"})["result"]["evidence"]
        open_demand = "demand:OPEN:COMP:1"
        (demand,) = evidence["demands"]
        (shortage,) = evidence["shortages"]
        assert (demand["demand_id"], demand["quantity"]) == (open_demand, 5)
        assert (shortage["demand_id"], shortage["quantity"]) == (open_demand, 2)
        allocations = [(line["demand_id"], line["supply_id"], line["quantity"]) for line in evidence["allocations"]]
        assert sorted(allocations) == [
            (open_demand, "pcmrp-po-line:100:1", 1),
            (open_demand, "supply:area:COMP:AREA2", 1),
            (open_demand, "supply:area:COMP:STORES", 1),
        ]
        child = view.read("detail", {"part_number": "REFERENCE"})["result"]
        assert child["system_demand"] == child["net_needed"] == 0


def test_late_receipt_links_the_second_repeated_bom_occurrence(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=2, aggregate_on_order=5)
    write_table(
        files,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2)",
        [
            dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="001", QTY=2),
            dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="001", QTY=5),
        ],
    )
    purchase_lines(files, (5, 0, "10/23/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        part = next(row for row in planning_page(view).items if row.partno == "COMP")
        assert (part.allocated_supply, part.delivery_risk.allocated_purchase_supply, part.to_make) == (7, 5, 0)
        assert part.delivery_risk.first_demand.demand_id == "demand:SO1:UTLN-TEST:1/001:COMP#2"
        stock, purchase = view.read("detail", {"part_number": "COMP"})["result"]["evidence"]["allocations"]
        assert stock["demand_id"] == "demand:SO1:UTLN-TEST:1/001:COMP"
        assert purchase["demand_id"] == part.delivery_risk.first_demand.demand_id
        assert purchase["timing_bucket"] == "after_need" and part.delivery_risk.after_need == 5


def test_mixed_case_part_keeps_display_spelling_and_canonical_occurrence_links(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=10)
    write_table(
        files,
        "PARTMAST",
        "PARTNO C(20); PART_ASSY C(1); ONHAND N(12,2); ONORDER N(12,2); AREA2QTY N(12,2); "
        "PORATIO N(12,4); UNIT C(6); POUNIT C(6)",
        [
            dict(PARTNO="UTLN-TEST", PART_ASSY="A", PORATIO=1, UNIT="EA", POUNIT="EA"),
            dict(PARTNO="Comp", PART_ASSY="P", ONORDER=10, PORATIO=1, UNIT="EA", POUNIT="EA"),
        ],
    )
    write_table(
        files,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2)",
        [
            dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="001", QTY=4),
            dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="002", QTY=6),
        ],
    )
    purchase_lines(files, (10, 0, "10/23/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        part = next(row for row in planning_page(view).items if row.partno == "Comp")
        assert (part.order_demand, part.shelf_demand, part.delivery_risk.after_need) == (10, 0, 10)
        evidence = view.read("detail", {"part_number": "COMP"})["result"]["evidence"]
        expected = [("demand:SO1:UTLN-TEST:1/001:COMP", 4), ("demand:SO1:UTLN-TEST:1/002:COMP", 6)]
        assert part.delivery_risk.first_demand.demand_id == expected[0][0]
        for rows in (evidence["demands"], evidence["allocations"]):
            assert [(line["demand_id"], line["quantity"]) for line in rows] == expected
            assert all(line["part_number"] == "COMP" for line in rows)


def test_covered_part_lookup_resolves_only_the_full_mixed_case_identity_outside_the_plan(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=10)
    write_table(
        files,
        "PARTMAST",
        "PARTNO C(20); DESCRIPT C(30); PART_ASSY C(1); ONHAND N(12,2); ONORDER N(12,2); AREA2QTY N(12,2); "
        "PORATIO N(12,4); UNIT C(6); POUNIT C(6)",
        [
            dict(PARTNO="UTLN-TEST", PART_ASSY="A", PORATIO=1, UNIT="EA", POUNIT="EA"),
            dict(PARTNO="COMP", PART_ASSY="P", ONHAND=10, ONORDER=5, PORATIO=1, UNIT="EA", POUNIT="EA"),
            dict(PARTNO="00Abc", PART_ASSY="P", ONHAND=2, PORATIO=1, UNIT="EA", POUNIT="EA"),
            dict(PARTNO="00ABC-KIT", PART_ASSY="P"),
            dict(PARTNO="ABC", DESCRIPT="For 00ABC", PART_ASSY="P"),
        ],
    )
    sales_lines(files, ("A", "00ABC", 2, "10/20/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        assert "00Abc" not in {row.partno for row in planning_page(view).items}
        literal = planning_page(
            view,
            shortages_and_delivery_risks=False,
            column_filters={"partno": {"type": "set", "values": ["00ABC"]}},
            limit=1,
        )
        assert literal.total == 0
        page = planning_page(view, shortages_and_delivery_risks=False, search="00ABC", limit=500, offset=0)
        assert {row.partno for row in page.items} == {"00Abc", "00ABC-KIT", "ABC"}
        (part,) = (row for row in page.items if normalize_part_number(row.partno) == "00ABC")
        assert (part.partno, part.order_demand) == ("00Abc", 2)
        assert (part.to_make, part.purchase_sizing.status) == (0, "no_shortage")
        detail = view.read("detail", {"part_number": normalize_part_number(part.partno)})["result"]
        assert detail["evidence"]["demands"][0]["demand_id"] == "demand:A:00ABC:1"


def test_held_balance_stays_separate_from_the_gap_and_never_becomes_an_extra_buy(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=2, aggregate_on_order=11, order_multiple=5)
    purchase_lines(files, (9, 1, ""), (3, 0, "10/20/2026"))
    with sealed(files).open_reader() as (reader, purchases):
        # A native capture supplies dates and receipts. Exercise the planner's
        # held input explicitly without interpreting another native field as a hold.
        held, on_time = purchases
        view = InventoryView(reader, (replace(held, held=True), on_time), supplied_type("buy"), date(2026, 10, 8))
        part = next(row for row in planning_page(view).items if row.partno == "COMP")
        assert (part.planning_eligible_on_hand, part.open_purchase_supply, part.allocated_supply) == (2, 11, 5)
        assert part.to_make == 5
        assert (part.purchase_sizing.status, part.purchase_sizing.purchase_quantity) == ("review_supply", None)
        assert part.purchase_sizing.review_reasons == ("purchase_supply_hold",)
        risk = part.delivery_risk
        assert risk.allocated_purchase_supply == 3
        assert (risk.after_need, risk.overdue, risk.unknown_date, risk.held) == (0, 0, 0, 8)
        assert risk.first_demand is None
        assert part.replenishment_basis.first_order_need == date(2026, 10, 20)
        detail = view.read("detail", {"part_number": "COMP"})["result"]
        assert all(line["supply_id"] != "pcmrp-po-line:100:1" for line in detail["evidence"]["allocations"])


def test_spare_held_balance_does_not_flag_a_need_met_from_stock(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=10, aggregate_on_order=5)
    with sealed(files).open_reader() as (reader, purchases):
        (spare,) = purchases
        view = InventoryView(reader, (replace(spare, held=True),), supplied_type("buy"), date(2026, 10, 8))
        assert [row.partno for row in planning_page(view).items] == ["UTLN-TEST"]
        detail = view.read("detail", {"part_number": "COMP"})["result"]
        assert (detail["allocated_supply"], detail["allocated_purchase_supply"], detail["net_needed"]) == (10, 0, 0)


def test_spare_hold_beside_a_late_receipt_keeps_zero_purchase_quantity(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=14)
    purchase_lines(files, (4, 0, ""), (10, 0, "10/23/2026"))
    with sealed(files).open_reader() as (reader, purchases):
        held, late = purchases
        view = InventoryView(reader, (replace(held, held=True), late), supplied_type("buy"), date(2026, 10, 8))
        part = next(row for row in planning_page(view).items if row.partno == "COMP")
        assert (part.delivery_risk.after_need, part.delivery_risk.held, part.to_make) == (10, 4, 0)
        sizing = part.purchase_sizing
        assert (sizing.status, sizing.review_reasons, sizing.purchase_quantity) == ("no_shortage", (), 0)


@pytest.mark.parametrize("late", [False, True])
def test_negative_stock_is_part_of_the_first_requirement_but_not_sales_demand(tmp_path, late):
    files = tmp_path / "dbfs"
    source_files(files, stock=-3, ordered=2, aggregate_on_order=5 if late else 0, order_multiple=1)
    sales_lines(files, ("101", "COMP", 2, "10/20/2026"))
    if late:
        purchase_lines(files, (5, 0, "10/23/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        (part,) = planning_page(view).items
        assert (part.order_demand, part.shelf_demand, part.planning_eligible_on_hand) == (2, 0, -3)
        detail = view.read("detail", {"part_number": "COMP"})["result"]
        assert (detail["system_demand"], detail["inventory_deficit"]) == (2, 3)
        (demand,) = detail["evidence"]["demands"]
        (deficit,) = detail["evidence"]["inventory_deficits"]
        assert deficit["demand_id"] == demand["demand_id"] == "demand:101:COMP:1"
        assert (demand["quantity"], deficit["quantity"], deficit["required_quantity"]) == (2, 3, 5)
        if late:
            assert (part.to_make, part.purchase_sizing.purchase_quantity, part.delivery_risk.after_need) == (0, 0, 5)
            assert detail["evidence"]["shortages"] == []
            first = part.delivery_risk.first_demand
            assert first.demand_id == demand["demand_id"]
            assert (first.inventory_deficit, first.required_quantity) == (3, 5)
        else:
            assert (part.to_make, part.purchase_sizing.purchase_quantity, part.delivery_risk) == (5, 5, None)
            (shortage,) = detail["evidence"]["shortages"]
            assert shortage["demand_id"] == demand["demand_id"] and shortage["quantity"] == 5


def test_first_uncovered_need_follows_finished_stock_cancellations_and_effective_bom(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, ordered=2)
    write_table(
        files,
        "PARTMAST",
        "PARTNO C(20); PART_ASSY C(1); ONHAND N(12,2); ONORDER N(12,2); AREA2QTY N(12,2); "
        "PORATIO N(12,4); UNIT C(6); POUNIT C(6); LTIME N(8,2); MINQTY N(13,3); MAXQTY N(13,3); ORDMULT N(9,2)",
        [
            dict(PARTNO="FRAME", PART_ASSY="A", ONHAND=1),
            dict(
                PARTNO="COMP",
                PART_ASSY="P",
                ONHAND=2,
                MINQTY=1,
                MAXQTY=10,
                UNIT="EA",
                POUNIT="EA",
                PORATIO=1,
                ORDMULT=6,
                LTIME=12,
            ),
            dict(PARTNO="REFERENCE", PART_ASSY="P"),
        ],
    )
    write_table(
        files,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2); SDATE C(10); EDATE C(10)",
        [
            dict(BOMNO="FRAME", PARTNO="COMP", ITEMNO="1", QTY=6, SDATE="10/08/2026"),
            dict(BOMNO="FRAME", PARTNO="COMP", ITEMNO="2", QTY=-2, EDATE="10/08/2026"),
            dict(BOMNO="FRAME", PARTNO="COMP", ITEMNO="3", QTY=90, EDATE="10/07/2026"),
            dict(BOMNO="FRAME", PARTNO="COMP", ITEMNO="4", QTY=80, SDATE="10/09/2026"),
            dict(BOMNO="COMP", PARTNO="REFERENCE", ITEMNO="1", QTY=10),
        ],
    )
    sales_lines(
        files, ("EARLY", "COMP", 1, "10/12/2026"), ("BUILD", "FRAME", 2, "10/17/2026"), ("LATER", "COMP", 1, "")
    )
    with LocalInventoryViews().open(sealed(files), supplied_type("make"), date(2026, 10, 8)) as view:
        rows = {row.partno: row for row in planning_page(view).items}
        assert set(rows) == {"COMP", "FRAME"}
        assert (rows["FRAME"].to_make, rows["FRAME"].allocated_supply) == (1, 1)
        part = rows["COMP"]
        assert (part.order_demand, part.shelf_demand, part.allocated_supply, part.to_make) == (6, 1, 2, 5)
        assert part.stock_targets.maximum == 10 and part.purchase_sizing.status == "make_in_house"
        assert (part.lead_days, part.lead_source) == (12, "pcmrp")
        basis = part.replenishment_basis
        assert (basis.part_assy, basis.sourcing) == ("P", "make")
        assert basis.first_order_need == date(2026, 10, 17) and basis.has_undated_order
        view.reconfigure(supplied_type("buy"))
        changed = next(row for row in planning_page(view).items if row.partno == "COMP")
        assert changed.replenishment_basis.sourcing == "buy"
        assert (changed.to_make, changed.purchase_sizing.purchase_quantity) == (5, 6)


def test_shelf_target_uses_the_planning_day_without_inventing_an_order_deadline(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=2, sales_quantity=0, aggregate_on_order=3, stock_targets=(10, 12), order_multiple=10)
    purchase_lines(files, (3, 0, "10/13/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        (part,) = planning_page(view).items
        assert (part.order_demand, part.shelf_demand, part.to_make) == (0, 10, 5)
        assert part.replenishment_basis.first_order_need is None and not part.replenishment_basis.has_undated_order
        assert (part.purchase_sizing.purchase_quantity, part.purchase_sizing.above_maximum_stock) == (10, 3)
        assert part.delivery_risk.after_need == 3
        affected = part.delivery_risk.first_demand
        assert affected.kind == "minimum_stock" and affected.planning_demand_id == "minimum-stock:COMP"
        assert affected.need_by_date == date(2026, 10, 8)


def test_unapplied_late_po_does_not_flag_a_build_covered_by_stock_and_same_day_receipt(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=6, aggregate_on_order=14)
    purchase_lines(files, (4, 0, "10/20/2026"), (10, 0, "10/23/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        assert [row.partno for row in planning_page(view).items] == ["UTLN-TEST"]
        detail = view.read("detail", {"part_number": "COMP"})["result"]
        stock, purchase = detail["evidence"]["allocations"]
        assert stock["quantity"] == 6 and "timing_reasons" not in stock
        assert purchase["quantity"] == 4 and purchase["timing_reasons"] == []
        assert purchase["timing_bucket"] == "by_need"
        assert detail["net_needed"] == 0


def test_delivery_selection_pages_compose_with_stock_filters_without_leaking_into_inventory(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=2, aggregate_on_order=8)
    purchase_lines(files, (8, 0, "10/23/2026"))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        first = planning_page(view, limit=1)
        second = planning_page(view, limit=1, offset=1)
        assert first.total == second.total == 2
        assert first.planning == second.planning
        assert first.items[0].delivery_risk.after_need == 8 and second.items[0].to_make == 1
        assert first.aggregates.to_make == 1
        (covered,) = planning_page(view, quick_filter="in_stock").items
        assert covered.partno == "COMP" and covered.to_make == 0
        (short,) = planning_page(view, quick_filter="out_of_stock").items
        assert short.partno == "UTLN-TEST" and short.delivery_risk is None
        ordinary = view.read("query", {"quick_filter": "in_stock"})["result"]
        assert "delivery_risk" not in ordinary["items"][0]
        assert "replenishment_basis" not in ordinary["items"][0]
        query = {"shortages_and_delivery_risks": True, "limit": 1}
        risk = view.read("query", query)["result"]["items"][0]["delivery_risk"]
        risk["after_need"] = 999
        risk["first_demand"]["need_by_date"] = None
        reread = view.read("query", query)["result"]["items"][0]["delivery_risk"]
        assert reread["after_need"] == 8 and reread["first_demand"]["need_by_date"] == "2026-10-20"


@pytest.mark.parametrize(
    ("need", "receipt", "reasons", "earliest"),
    [
        ("", "", ["purchase_delivery_date_missing", "demand_need_date_missing"], None),
        (
            "10/06/2026",
            "10/07/2026",
            ["purchase_delivery_overdue", "purchase_delivery_after_need"],
            date(2026, 10, 6),
        ),
    ],
)
def test_overlapping_warnings_keep_both_facts_but_count_the_receipt_once(tmp_path, need, receipt, reasons, earliest):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=3, order_multiple=5)
    sales_lines(files, ("DIRECT", "COMP", 4, need))
    purchase_lines(files, (3, 0, receipt))
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), date(2026, 10, 8)) as view:
        (part,) = planning_page(view).items
        risk = part.delivery_risk
        assert (risk.after_need, risk.overdue, risk.unknown_date) == ((0, 3, 0) if need else (0, 0, 3))
        assert risk.first_demand.need_by_date == part.replenishment_basis.first_order_need == earliest
        assert risk.first_demand.planning_demand_id == "demand:DIRECT:COMP:1"
        assert part.replenishment_basis.has_undated_order == (not need)
        assert (part.to_make, part.purchase_sizing.purchase_quantity) == (1, 5)
        detail = view.read("detail", {"part_number": "COMP"})["result"]
        (applied,) = detail["evidence"]["allocations"]
        assert applied["timing_reasons"] == reasons and applied["quantity"] == 3
        assert applied["timing_bucket"] == ("overdue" if need else "unknown_date")
