"""Selection routes must share priority and conserve supply."""

from dataclasses import replace

import pytest

from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    plan_production_orders,
)


def fixture():
    return PlanningSnapshot(
        "selection-test",
        "2026-09-08",
        InventoryAreaPolicy("test", (InventoryAreaRule("STORES", "AVAILABLE"),)),
        (
            PartSnapshot("UTLN1", "A", "Root", 0),
            PartSnapshot("UTLN2", "A", "Other", 0),
            PartSnapshot("FRAME", "A", "Frame", 0),
        ),
        (BomLineSnapshot("UTLN1", "FRAME", 3, "1"), BomLineSnapshot("UTLN2", "FRAME", 1, "1")),
        (InventoryAreaQuantity("FRAME", "STORES", 2),),
        (),
        (
            DemandSnapshot("first", "S1", "UTLN1", 1, "2026-10-01"),
            DemandSnapshot("second", "S2", "UTLN2", 1, "2026-10-15"),
        ),
    )


@pytest.mark.parametrize("stock", [0, 2, 3, 10])
@pytest.mark.parametrize("other_date", ["2026-09-15", "2026-10-15", None])
def test_equivalent_routes_have_identical_nodes(stock, other_date):
    s = fixture()
    s = replace(
        s,
        inventory=(InventoryAreaQuantity("FRAME", "STORES", stock),),
        demands=(s.demands[0], replace(s.demands[1], need_by_date=other_date)),
    )
    root = plan_production_orders(s, ["UTLN1"]).to_dict()
    so = plan_production_orders(s, ["UTLN1"], ["first"]).to_dict()
    assert root["selections"] == so["selections"]
    assert root["items"] == so["items"]


def test_root_selects_one_from_earliest_line_and_keeps_residual_competition():
    s = fixture()
    s = replace(
        s,
        inventory=(InventoryAreaQuantity("FRAME", "STORES", 7),),
        demands=(
            replace(s.demands[0], quantity=2),
            replace(s.demands[1], need_by_date="2026-10-20"),
            DemandSnapshot("third", "S3", "UTLN1", 1, "2026-10-10"),
        ),
    )
    result = plan_production_orders(s, ["UTLN2", "UTLN1"]).to_dict()
    selections = {r["demand_id"]: r for r in result["selections"]}
    assert selections["first"]["quantity"] == 1
    assert selections["second"]["nodes"][0]["to_make"] == 1
    assert sum(r["quantity"] for r in result["evidence"]["allocations"]) == 7
    ids = [r["allocation_id"] for r in result["evidence"]["allocations"]]
    assert len(ids) == len(set(ids))


def test_repeated_roots_take_available_units_before_later_line():
    s = fixture()
    s = replace(s, demands=(replace(s.demands[0], quantity=2), DemandSnapshot("later", "S3", "UTLN1", 1, "2026-10-10")))
    result = plan_production_orders(s, ["UTLN1", "UTLN1"]).to_dict()
    assert sum(r["quantity"] for r in result["selections"]) == 2
    assert {r["sales_order"] for r in result["selections"]} == {"S1"}
