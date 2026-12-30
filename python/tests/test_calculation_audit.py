"""Independent arithmetic and identity checks before desktop acceptance testing."""

from dataclasses import replace
from fractions import Fraction
from random import Random
from types import SimpleNamespace

import pytest

from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    PurchaseSupplySnapshot,
    plan_inventory,
    plan_production_orders,
)


def example_snapshot() -> PlanningSnapshot:
    return PlanningSnapshot(
        snapshot_id="planning:calculation-audit",
        as_of_date="2026-09-04",
        policy=InventoryAreaPolicy(
            "stores-paint-v1",
            (InventoryAreaRule("STORES", "AVAILABLE"), InventoryAreaRule("AREA2", "AVAILABLE")),
        ),
        parts=(PartSnapshot("UTLN0001", "A", "ROOT", 0), PartSnapshot("ASSY", "A", "ASSEMBLY", 0)),
        bom_lines=(BomLineSnapshot("UTLN0001", "ASSY", 1, "001"),),
        inventory=(),
        purchase_supply=(),
        demands=(DemandSnapshot("demand:S1:UTLN0001:1", "S1", "UTLN0001", 1, "2026-09-30"),),
    )


def test_fractional_bom_totals_do_not_round_each_addition():
    snapshot = replace(
        example_snapshot(),
        bom_lines=tuple(BomLineSnapshot("UTLN0001", "ASSY", 0.125, str(i)) for i in range(3)),
    )
    result = plan_production_orders(snapshot, ["UTLN0001"]).to_dict()
    # Three eighths must stay three eighths in the planning API, before display formatting.
    assert result["items"][0]["qty_required"] == 0.375
    assert result["items"][0]["net_needed"] == 0.375


@pytest.mark.parametrize("per_occurrence, stock, expected", [(0.8, 1.4, 1), (0.80000001, 1.4, 2), (0.00000001, 0, 1)])
def test_decimal_allocation_reaches_queue_without_phantom_units(per_occurrence, stock, expected):
    from book_builder.production_documents import ProductionDocuments
    from pcmrp.models import TicketType

    snapshot = replace(
        example_snapshot(),
        bom_lines=tuple(BomLineSnapshot("UTLN0001", "ASSY", per_occurrence, str(i)) for i in range(3)),
        inventory=(InventoryAreaQuantity("ASSY", "STORES", stock),),
    )
    result = plan_production_orders(snapshot, ["UTLN0001"]).to_dict()
    nodes = [
        SimpleNamespace(
            part_number="ASSY", part_assy="A", ticket_type=TicketType.ASSEMBLY, net_needed=node["to_make"], children=[]
        )
        for unit in result["selections"]
        for node in unit["nodes"]
    ]
    assert ProductionDocuments.__new__(ProductionDocuments)._collect_make_requirements(nodes) == {"ASSY": expected}


def test_repeated_sales_order_lines_have_distinct_evidence_ids():
    snapshot = example_snapshot()
    snapshot = replace(
        snapshot,
        inventory=(InventoryAreaQuantity("ASSY", "STORES", 1),),
        demands=(snapshot.demands[0], replace(snapshot.demands[0], demand_id="demand:S1:UTLN0001:2")),
    )
    result = plan_inventory(snapshot).to_dict()["parts"]["ASSY"]
    demands = result["evidence"]["demands"]
    assert len({row["demand_id"] for row in demands}) == 2
    assert result["system_demand"] == 2
    assert result["allocated_supply"] == 1
    assert result["to_make"] == 1


@pytest.mark.parametrize(
    ("status", "available_date", "received", "held", "released", "allocated"),
    [
        ("submitted", "2026-09-04", 0, False, True, 1),
        ("partial", "2026-09-30", 0.75, False, True, 0.25),
        ("submitted", "2026-10-01", 0, False, True, 1),
        ("submitted", "2026-09-03", 0, False, True, 1),
        ("submitted", None, 0, False, True, 1),
        ("completed", "2026-09-20", 0, False, True, 0),
        ("cancelled", "2026-09-20", 0, False, True, 0),
        ("draft", "2026-09-20", 0, False, True, 0),
        ("held", "2026-09-20", 0, True, True, 0),
        ("submitted", "2026-09-20", 0, False, False, 0),
        ("partial", "2026-09-20", 2, False, True, 0),
    ],
)
def test_purchase_supply_boundaries(status, available_date, received, held, released, allocated):
    snapshot = replace(
        example_snapshot(),
        purchase_supply=(PurchaseSupplySnapshot("po:1", "ASSY", 1, received, available_date, status, held, released),),
    )
    result = plan_inventory(snapshot).to_dict()["parts"]["ASSY"]
    assert result["allocated_supply"] == allocated
    assert result["to_make"] == 1 - allocated


def test_multilevel_quantities_and_shared_signed_inventory_reconcile():
    snapshot = example_snapshot()
    snapshot = replace(
        snapshot,
        parts=(*snapshot.parts, PartSnapshot("BOLT", "P", "BOLT", 0)),
        bom_lines=(BomLineSnapshot("UTLN0001", "ASSY", 3, "001"), BomLineSnapshot("ASSY", "BOLT", 2.5, "001")),
        inventory=(
            InventoryAreaQuantity("ASSY", "STORES", 2),
            InventoryAreaQuantity("BOLT", "STORES", -1),
            InventoryAreaQuantity("BOLT", "AREA2", 4),
        ),
        demands=(*snapshot.demands, DemandSnapshot("demand:S2:UTLN0001:1", "S2", "UTLN0001", 1, "2026-10-01")),
    )
    parts = plan_inventory(snapshot).to_dict()["parts"]
    # Six assemblies, two stocked => four to make, requiring ten bolts.
    assert parts["ASSY"]["system_demand"] == 6
    assert parts["ASSY"]["to_make"] == 4
    assert parts["BOLT"]["system_demand"] == 10
    assert parts["BOLT"]["allocated_supply"] == 3
    assert parts["BOLT"]["to_make"] == 7
    for part in parts.values():
        assert part["allocated_supply"] + part["to_make"] == part["system_demand"]


@pytest.mark.parametrize("orders, purchase, expected_make", [(1, 0, 5), (2, 0, 8), (1, 4, 1), (2, 4, 4)])
def test_inventory_deficit_is_covered_once_with_component_cascade(orders, purchase, expected_make):
    snapshot = example_snapshot()
    snapshot = replace(
        snapshot,
        parts=(*snapshot.parts, PartSnapshot("BOLT", "P", "BOLT", 0)),
        bom_lines=(BomLineSnapshot("UTLN0001", "ASSY", 3, "001"), BomLineSnapshot("ASSY", "BOLT", 2, "001")),
        inventory=(InventoryAreaQuantity("ASSY", "STORES", -2),),
        demands=tuple(
            replace(snapshot.demands[0], demand_id=f"demand:S{i}:UTLN0001:1", sales_order=f"S{i}")
            for i in range(orders)
        ),
        purchase_supply=(PurchaseSupplySnapshot("po:1", "ASSY", purchase, 0, "2026-09-20", "submitted"),),
    )
    parts = plan_inventory(snapshot).to_dict()["parts"]
    assert parts["ASSY"]["system_demand"] == orders * 3
    assert parts["ASSY"]["to_make"] == expected_make
    assert parts["ASSY"]["inventory_deficit"] == 2
    assert parts["BOLT"]["system_demand"] == expected_make * 2
    for part in parts.values():
        assert part["allocated_supply"] + part["to_make"] == part["system_demand"] + part["inventory_deficit"]
    report = plan_production_orders(snapshot, ["UTLN0001"], [d.demand_id for d in snapshot.demands]).to_dict()
    assert report["items"][0]["net_needed"] == expected_make


def test_competing_order_covers_deficit_before_later_selected_order():
    snapshot = example_snapshot()
    first = replace(snapshot.demands[0], quantity=3)
    second = replace(first, demand_id="demand:S2:UTLN0001:1", sales_order="S2", need_by_date="2026-10-01")
    snapshot = replace(snapshot, inventory=(InventoryAreaQuantity("ASSY", "STORES", -2),), demands=(first, second))
    result = plan_production_orders(snapshot, ["UTLN0001"], [second.demand_id]).to_dict()
    assert result["items"][0]["net_needed"] == 3
    assert sum(row["quantity"] for row in result["evidence"]["inventory_deficits"]) == 2
    assert result["evidence"]["inventory_deficits"][0]["kind"] == "competing_demand"


def test_signed_stock_allocation_matches_independent_fraction_oracle():
    random = Random(78)
    for _ in range(100):
        per_occurrence = [Fraction(random.randint(1, 12), 4) for _ in range(3)]
        stores, paint, purchase = random.randint(-5, 5), random.randint(-3, 6), random.randint(0, 7)
        snapshot = example_snapshot()
        snapshot = replace(
            snapshot,
            bom_lines=tuple(BomLineSnapshot("UTLN0001", "ASSY", float(qty), "001") for qty in per_occurrence),
            inventory=(InventoryAreaQuantity("ASSY", "STORES", stores), InventoryAreaQuantity("ASSY", "AREA2", paint)),
            purchase_supply=(PurchaseSupplySnapshot("po:1", "ASSY", purchase, 0, "2026-09-20", "submitted"),),
            demands=(
                snapshot.demands[0],
                replace(snapshot.demands[0], demand_id="demand:S2:UTLN0001:1", sales_order="S2"),
            ),
        )
        part = plan_inventory(snapshot).to_dict()["parts"]["ASSY"]
        gross = sum(per_occurrence) * 2
        assert part["system_demand"] == gross
        assert part["to_make"] == max(0, gross - stores - paint - purchase)
        assert part["inventory_deficit"] == max(0, -stores - paint)
        assert part["allocated_supply"] + part["to_make"] == gross + max(0, -stores - paint)
