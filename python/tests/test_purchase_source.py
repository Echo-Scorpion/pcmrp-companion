"""Read-only FoxPro purchase projection feeds the existing planning policy."""

from dataclasses import replace
from datetime import date

import dbf
import pytest

from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    plan_book,
    plan_inventory,
    plan_production_orders,
)
from pcmrp.purchase_supply import PurchaseSourceError, project_purchase_supply, read_purchase_supply
from pcmrp.reader import PcmrpReader


def purchase(**changes):
    return (
        dict(
            PONO="000001",
            ITEMNO="0001",
            PARTNO="COMP",
            ONORDER=7,
            QTYREC=2,
            COMPLETE="N",
            DLRYDATE="10/15/2026",
            UNIT="EA",
            DRVSONO="",
            DRVITEMNO="",
        )
        | changes
    )


def part(**changes):
    return dict(PARTNO="COMP", PORATIO=1, UNIT="EA", POUNIT="EA") | changes


def planning(supply, stock=2):
    return PlanningSnapshot(
        snapshot_id="planning:synthetic-purchase-source",
        as_of_date="2026-10-08",
        policy=InventoryAreaPolicy("stores-paint-v1", (InventoryAreaRule("STORES", "AVAILABLE"),)),
        parts=(PartSnapshot("UTLN0001", "A", "ROOT", 0), PartSnapshot("COMP", "A", "COMPONENT", 5)),
        bom_lines=(BomLineSnapshot("UTLN0001", "COMP", 10, "001"),),
        inventory=(InventoryAreaQuantity("COMP", "STORES", stock),),
        purchase_supply=supply,
        demands=(DemandSnapshot("demand:S1", "S1", "UTLN0001", 1, "2026-10-20"),),
    )


@pytest.mark.parametrize("stock,expected", [(2, 3), (-2, 7)])
def test_partial_receipt_is_subtracted_once_across_all_three_plans(stock, expected):
    captured = project_purchase_supply([purchase()], [part()])
    snapshot = planning(captured.supply, stock)
    assert captured.supply[0].quantity_ordered == 7
    assert captured.supply[0].quantity_received == 2
    assert plan_inventory(snapshot).part("COMP")["to_make"] == expected
    for plan in (plan_book, plan_production_orders):
        result = plan(snapshot, ["UTLN0001"], ["demand:S1"]).to_dict()
        node = next(n for n in result["selections"][0]["nodes"] if n["part_number"] == "COMP")
        assert node["to_make"] == expected


def test_unit_conversion_and_fractional_quantities_reach_canonical_supply():
    result = project_purchase_supply([purchase(UNIT="BOX", ONORDER=0.3, QTYREC=0.1)], [part(POUNIT="BOX", PORATIO=10)])
    assert result.supply[0].quantity_ordered == 3
    assert result.supply[0].quantity_received == 1
    assert plan_inventory(planning(result.supply)).part("COMP")["to_make"] == 6


@pytest.mark.parametrize(
    "due,warning",
    [
        (None, "purchase_delivery_date_missing"),
        ("", "purchase_delivery_date_missing"),
        ("  /  /    ", "purchase_delivery_date_missing"),
        ("10/07/2026", "purchase_delivery_overdue"),
        ("10/21/2026", "purchase_delivery_after_need"),
    ],
)
@pytest.mark.parametrize("need", [None, "2026-10-20"])
def test_open_purchase_balances_reduce_make_and_warn_separately(due, warning, need):
    result = project_purchase_supply([purchase(DLRYDATE=due)], [part()])
    snapshot = planning(result.supply)
    snapshot = replace(snapshot, demands=(replace(snapshot.demands[0], need_by_date=need),))
    planned = plan_inventory(snapshot).part("COMP")
    assert planned["to_make"] == 3
    evidence_sets = [planned["evidence"]]
    for plan in (plan_book, plan_production_orders):
        output = plan(snapshot, ["UTLN0001"], ["demand:S1"]).to_dict()
        assert output["selections"][0]["nodes"][0]["to_make"] == 3
        evidence_sets.append(output["evidence"])
    for evidence_set in evidence_sets:
        evidence = next(e for e in evidence_set["supply"] if e["kind"] == "purchase_line")
        assert evidence["quantity"] == 5
        assert evidence["eligible"] is True
        assert evidence["reason_codes"] == []
        timing = evidence["timing_warnings"][0]
        assert timing["planning_demand_id"] == "demand:S1"
        assert timing["need_by_date"] == need
        expected = {warning}
        if need is None:
            expected.discard("purchase_delivery_after_need")
            expected.add("demand_need_date_missing")
        assert set(timing["reason_codes"]) == expected


def test_delivery_warnings_are_per_demand_even_when_another_order_can_wait():
    snapshot = planning(project_purchase_supply([purchase()], [part()]).supply, 0)
    snapshot = replace(
        snapshot,
        demands=(
            DemandSnapshot("early", "S0", "UTLN0001", 1, "2026-10-10"),
            DemandSnapshot("later", "S1", "UTLN0001", 1, "2026-10-20"),
        ),
    )
    planned = plan_inventory(snapshot).part("COMP")
    assert planned["to_make"] == 15
    supply = next(e for e in planned["evidence"]["supply"] if e["kind"] == "purchase_line")
    assert supply["timing_warnings"] == [
        {
            "planning_demand_id": "early",
            "need_by_date": "2026-10-10",
            "reason_codes": ["purchase_delivery_after_need"],
        }
    ]
    allocations = [a for a in planned["evidence"]["allocations"] if a["supply_id"] == supply["supply_id"]]
    assert sum(a["quantity"] for a in allocations) == 5
    assert all(a["demand_id"].startswith("early/") for a in allocations)


def test_open_purchase_without_demand_keeps_delivery_warning_and_no_allocation():
    snapshot = replace(planning(project_purchase_supply([purchase(DLRYDATE=None)], [part()]).supply), demands=())
    planned = plan_inventory(snapshot).part("COMP")
    assert planned["to_make"] == 0
    assert planned["allocated_purchase_supply"] == 0
    supply = next(e for e in planned["evidence"]["supply"] if e["kind"] == "purchase_line")
    assert supply["timing_warnings"] == [
        {"planning_demand_id": None, "need_by_date": None, "reason_codes": ["purchase_delivery_date_missing"]}
    ]


@pytest.mark.parametrize("plan", [plan_book, plan_production_orders])
def test_ad_hoc_selection_counts_supply_and_warns_about_its_missing_need_date(plan):
    snapshot = replace(planning(project_purchase_supply([purchase()], [part()]).supply), demands=())
    result = plan(snapshot, ["UTLN0001"]).to_dict()
    selected = result["selections"][0]
    assert selected["nodes"][0]["to_make"] == 3
    supply = next(e for e in result["evidence"]["supply"] if e["kind"] == "purchase_line")
    assert supply["eligible"] is True
    assert supply["timing_warnings"] == [
        {
            "planning_demand_id": selected["demand_id"],
            "need_by_date": None,
            "reason_codes": ["demand_need_date_missing"],
        }
    ]


def test_complete_and_fulfilled_rows_cannot_supply_again():
    result = project_purchase_supply(
        [purchase(COMPLETE="Y"), purchase(ITEMNO="0002", QTYREC=7), purchase(ITEMNO="0003", QTYREC=9)], [part()]
    )
    assert not result.supply
    assert result.closed_rows == 1
    assert result.fulfilled_rows == 2


def test_history_duplicates_are_retained_as_counts_but_any_open_collision_blocks():
    closed = purchase(COMPLETE="Y")
    result = project_purchase_supply([closed, closed, purchase(ITEMNO="0002")], [part()])
    assert result.historical_duplicate_keys == 1
    assert result.closed_rows == 2
    assert len(result.supply) == 1
    with pytest.raises(PurchaseSourceError, match="ambiguous open"):
        project_purchase_supply([closed, purchase()], [part()])
    with pytest.raises(PurchaseSourceError, match="ambiguous open"):
        project_purchase_supply([purchase(), purchase()], [part()])


def test_unknown_inventory_line_is_explicit_exclusion():
    result = project_purchase_supply([purchase(PARTNO="SERVICE")], [part()])
    assert not result.supply
    assert result.exclusions[0].reason == "part_absent_from_inventory"
    assert result.exclusions[0].supply_id == "pcmrp-po-line:000001:0001"


@pytest.mark.parametrize(
    "changes",
    [
        {"PONO": ""},
        {"ITEMNO": ""},
        {"PARTNO": ""},
        {"COMPLETE": "?"},
        {"ONORDER": -1},
        {"QTYREC": float("nan")},
        {"ONORDER": True},
        {"DLRYDATE": "02/30/2026"},
        {"DLRYDATE": "tomorrow"},
        {"DRVSONO": "S1"},
        {"DRVITEMNO": "0001"},
        {"UNIT": "BOX"},
    ],
)
def test_ambiguous_open_source_cannot_become_zero_supply(changes):
    with pytest.raises(PurchaseSourceError):
        project_purchase_supply([purchase(**changes)], [part()])


@pytest.mark.parametrize("ratio", [0, -1, float("inf"), None])
def test_invalid_unit_conversion_blocks(ratio):
    with pytest.raises(PurchaseSourceError):
        project_purchase_supply([purchase()], [part(PORATIO=ratio)])


def test_nonunit_ratio_needs_purchase_unit_match_and_one_to_one_allows_old_blank_labels():
    with pytest.raises(PurchaseSourceError):
        project_purchase_supply([purchase(UNIT="")], [part(PORATIO=12, POUNIT="BOX")])
    assert project_purchase_supply([purchase(UNIT="")], [part(POUNIT="")]).supply


def test_stock_unit_on_open_order_is_unambiguous_at_one_to_one():
    order = purchase(UNIT="SQFT", ONORDER=32, QTYREC=0)
    stocked = part(UNIT="SQFT", POUNIT="FT", PORATIO=1)
    result = project_purchase_supply([order], [stocked])
    assert result.supply[0].quantity_ordered == 32
    assert result.supply[0].quantity_received == 0

    with pytest.raises(PurchaseSourceError, match="conversion is ambiguous"):
        project_purchase_supply([order], [stocked | {"PORATIO": 2}])
    with pytest.raises(PurchaseSourceError, match="conversion is ambiguous"):
        project_purchase_supply([order | {"UNIT": "EA"}], [stocked])


def test_conversion_cannot_round_away_source_precision():
    with pytest.raises(PurchaseSourceError, match="canonical precision"):
        project_purchase_supply(
            [purchase(ONORDER=999999999.999, UNIT="BOX")], [part(PORATIO=9999999.999999, POUNIT="BOX")]
        )


def test_typed_dbf_delivery_date_is_supported():
    result = project_purchase_supply([purchase(DLRYDATE=date(2026, 10, 15))], [part()])
    assert result.supply[0].available_date == "2026-10-15"


def test_supply_is_not_reused_for_competing_demand_and_removed_lines_disappear():
    supply = project_purchase_supply([purchase()], [part()]).supply
    snapshot = planning(supply, 0)
    snapshot = replace(
        snapshot,
        demands=(
            DemandSnapshot("early", "S0", "UTLN0001", 1, "2026-10-16"),
            DemandSnapshot("late", "S1", "UTLN0001", 1, "2026-10-20"),
        ),
    )
    assert plan_inventory(snapshot).part("COMP")["to_make"] == 15
    new = project_purchase_supply([], [part()])
    assert plan_inventory(replace(snapshot, purchase_supply=new.supply)).part("COMP")["to_make"] == 20


def test_source_line_identity_preserves_leading_zeroes_and_escapes_delimiters():
    result = project_purchase_supply([purchase(PONO="A:B", ITEMNO="C"), purchase(PONO="A", ITEMNO="B:C")], [part()])
    assert len({s.supply_id for s in result.supply}) == 2


def test_real_dbf_decode_ignores_deleted_rows_and_never_writes_source(tmp_path):
    table = dbf.Table(
        str(tmp_path / "PURCHASE.DBF"),
        "PONO C(6); ITEMNO C(4); PARTNO C(31); ONORDER N(13,3); QTYREC N(13,3); COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4)",
    )
    table.open(dbf.READ_WRITE)
    table.append(purchase())
    table.append(purchase())
    dbf.delete(table[1])
    table.close()
    table = dbf.Table(str(tmp_path / "PARTMAST.DBF"), "PARTNO C(31); PORATIO N(14,6); UNIT C(6); POUNIT C(6)")
    table.open(dbf.READ_WRITE)
    table.append(part())
    table.close()
    before = {p.name: p.read_bytes() for p in tmp_path.iterdir()}
    result = read_purchase_supply(PcmrpReader(str(tmp_path)))
    assert len(result.supply) == 1
    assert result.supply[0].available_date == date(2026, 10, 15).isoformat()
    assert before == {p.name: p.read_bytes() for p in tmp_path.iterdir()}


def test_empty_missing_schema_is_not_verified_empty_supply(tmp_path):
    table = dbf.Table(str(tmp_path / "PURCHASE.DBF"), "PARTNO C(31)")
    table.open(dbf.READ_WRITE)
    table.close()
    with pytest.raises(ValueError, match="Required fields"):
        read_purchase_supply(PcmrpReader(str(tmp_path)))


def test_missing_purchase_is_not_verified_empty_supply(tmp_path):
    with pytest.raises(FileNotFoundError):
        read_purchase_supply(PcmrpReader(str(tmp_path)))
