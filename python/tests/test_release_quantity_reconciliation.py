"""Independent gross-to-net checks combining competing orders, receipts and a two-level BOM."""

from dataclasses import replace
from fractions import Fraction
from itertools import product

import pytest

from pcmrp import production_planning
from pcmrp.planning_inputs import PlanningConfiguration
from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PurchaseSupplySnapshot,
    plan_book,
    plan_inventory,
    plan_production_orders,
)
from tests.test_calculation_audit import example_snapshot


def test_inventory_book_and_report_consume_the_same_signed_stock_and_receipt(monkeypatch):
    basis = example_snapshot()
    sale = basis.demands[0]
    snapshot = replace(
        basis,
        inventory=(InventoryAreaQuantity("ASSY", "STORES", -0.1), InventoryAreaQuantity("ASSY", "AREA7", 50)),
        purchase_supply=(
            PurchaseSupplySnapshot("receipt", "ASSY", 0.3, 0.1, None, "PARTIAL"),
            PurchaseSupplySnapshot("over-receipt", "ASSY", 0.3, 0.4, None, "PARTIAL"),
        ),
    )
    consumed = []
    allocate = production_planning._SupplyLedger.consume

    def trace(self, part, quantity, demand):
        result = allocate(self, part, quantity, demand)
        if part == "ASSY":
            consumed.append((demand.demand_id, result.allocations))
        return result

    monkeypatch.setattr(production_planning._SupplyLedger, "consume", trace)
    entire = plan_inventory(snapshot).part("ASSY")
    selected = plan_production_orders(snapshot, ["UTLN0001"], [sale.demand_id]).to_dict()
    book = plan_book(snapshot, ["UTLN0001"], [sale.demand_id]).to_dict()
    assert entire["planning_eligible_on_hand"] == selected["items"][0]["on_hand"] == -0.1
    assert entire["open_purchase_supply"] == entire["allocated_purchase_supply"] == 0.2
    assert (
        entire["to_make"] == selected["items"][0]["net_needed"] == book["selections"][0]["nodes"][0]["to_make"] == 0.9
    )
    assert consumed == [(sale.demand_id, [("receipt", Fraction(1, 5))])] * 3


def test_two_orders_cover_their_own_shortages_and_only_uncovered_assemblies_consume_children():
    basis = example_snapshot()
    first = DemandSnapshot("early", "SO-A", "UTLN0001", 3, "2026-11-20")
    second = DemandSnapshot("late", "SO-B", "UTLN0001", 5, "2026-11-27")
    parts = (*basis.parts[:-1], PartSnapshot("ASSY", "A", "Arm", 99), PartSnapshot("PLATE", "A", "Plate", 800))
    lines = (
        BomLineSnapshot("UTLN0001", "ASSY", 1, "01"),
        BomLineSnapshot("ASSY", "PLATE", 2.5, "01"),
        BomLineSnapshot("ASSY", "PLATE", 0.25, "02"),
    )
    policy = replace(basis.policy, rules=(*basis.policy.rules, InventoryAreaRule("AREA3", "RESTRICTED")))
    basis = replace(basis, demands=(second, first), policy=policy, parts=parts, bom_lines=lines)
    per_arm = Fraction(11, 4)

    for stores, paint, open_balance, reserved, child_stock, child_receipt in product(
        (-2, 0, 1, 5), (-1, 0, 2), (0, 1, 4, 9), (0, 2, 8), (0, 1.5), (0, 2)
    ):
        # Signed stock and shared receipts finance the earlier order first.
        shared = stores + paint + open_balance
        early_make = max(0, first.quantity - shared)
        left_for_later = max(0, shared - first.quantity)
        late_make = max(0, second.quantity - left_for_later - reserved)
        gross_child = per_arm * (early_make + late_make)
        child_available = Fraction(child_stock) + child_receipt
        child_to_make = max(0, gross_child - child_available)
        child_left_for_later = max(0, child_available - per_arm * early_make)
        later_child_to_make = max(0, per_arm * late_make - child_left_for_later)

        snapshot = replace(
            basis,
            inventory=(
                InventoryAreaQuantity("ASSY", "STORES", stores),
                InventoryAreaQuantity("ASSY", "AREA2", paint),
                InventoryAreaQuantity("ASSY", "AREA3", 45),
                InventoryAreaQuantity("ASSY", "AREA4", 120),
                InventoryAreaQuantity("PLATE", "STORES", child_stock),
            ),
            purchase_supply=(
                PurchaseSupplySnapshot("po:shared", "ASSY", open_balance + 2, 2, "2026-12-10", "PARTIAL"),
                PurchaseSupplySnapshot("po:reserved", "ASSY", reserved, 0, None, "OPEN", peg_demand_id="late"),
                PurchaseSupplySnapshot("po:closed", "ASSY", 60, 1, None, "COMPLETED"),
                PurchaseSupplySnapshot("po:held", "ASSY", 50, 0, None, "ISSUED", held=True),
                PurchaseSupplySnapshot("po:blanket", "ASSY", 90, 0, None, "OPEN", blanket_released=False),
                PurchaseSupplySnapshot("po:child", "PLATE", child_receipt, 0, None, "RELEASED"),
            ),
        )
        # The reference is two plain balances, independent of the application's demand tree and allocation ledger.
        overview = plan_inventory(snapshot).to_dict()["parts"]
        assert overview["ASSY"]["to_make"] == early_make + late_make
        assert overview["PLATE"]["system_demand"] == gross_child
        assert overview["PLATE"]["to_make"] == child_to_make

        later = plan_production_orders(snapshot, ["UTLN0001"], ["late"]).to_dict()
        rows = {row["part_number"]: row for row in later["items"]}
        assert rows["ASSY"]["qty_required"] == second.quantity
        assert rows["ASSY"]["net_needed"] == late_make
        if late_make:
            assert rows["PLATE"]["qty_required"] == per_arm * late_make
            assert rows["PLATE"]["net_needed"] == later_child_to_make
        else:
            assert "PLATE" not in rows


def test_decimal_totals_agree_exactly_across_inventory_and_report():
    basis = example_snapshot()
    basis = replace(
        basis,
        bom_lines=(
            BomLineSnapshot("UTLN0001", "ASSY", 0.1, "01"),
            BomLineSnapshot("UTLN0001", "ASSY", 0.2, "02"),
        ),
    )
    inventory = plan_inventory(basis).part("ASSY")
    report = plan_production_orders(basis, ["UTLN0001"]).to_dict()["items"][0]
    assert inventory["system_demand"] == report["qty_required"] == 0.3
    assert inventory["to_make"] == report["net_needed"] == 0.3

    stocked = replace(
        basis, inventory=(InventoryAreaQuantity("ASSY", "STORES", 0.1), InventoryAreaQuantity("ASSY", "AREA2", 0.2))
    )
    inventory = plan_inventory(stocked).part("ASSY")
    report = plan_production_orders(stocked, ["UTLN0001"]).to_dict()["items"][0]
    assert inventory["planning_eligible_on_hand"] == inventory["allocated_supply"] == report["on_hand"] == 0.3
    assert inventory["to_make"] == report["net_needed"] == 0

    purchased = replace(
        basis,
        purchase_supply=(
            PurchaseSupplySnapshot("po:a", "ASSY", 0.1, 0, None, "OPEN"),
            PurchaseSupplySnapshot("po:b", "ASSY", 0.2, 0, None, "OPEN"),
        ),
    )
    inventory = plan_inventory(purchased).part("ASSY")
    assert inventory["open_purchase_supply"] == inventory["allocated_purchase_supply"] == 0.3
    assert inventory["to_make"] == 0
    assert plan_inventory(replace(stocked, demands=())).part("ASSY")["planning_available"] == 0.3


def test_direct_sales_and_finished_root_share_the_same_stock_across_inventory_book_and_report():
    basis = example_snapshot()
    root = basis.demands[0]
    direct = DemandSnapshot("direct", "DIRECT", "ASSY", 4, "2026-09-01")
    snapshot = replace(
        basis,
        demands=(replace(root, quantity=2), direct),
        bom_lines=(BomLineSnapshot(root.root_part_number, "ASSY", 3, "01"),),
        inventory=(
            InventoryAreaQuantity(root.root_part_number, "STORES", 1),
            InventoryAreaQuantity("ASSY", "AREA2", 5),
        ),
    )
    inventory = plan_inventory(snapshot)
    assert inventory.part(root.root_part_number)["to_make"] == 1
    assert inventory.part("ASSY")["system_demand"] == 7
    assert inventory.part("ASSY")["to_make"] == 2
    report = plan_production_orders(snapshot, [root.root_part_number], [root.demand_id]).to_dict()
    rows = {row["part_number"]: row for row in report["items"]}
    assert rows[root.root_part_number]["net_needed"] == 1
    assert rows["ASSY"]["qty_required"] == 3
    assert rows["ASSY"]["net_needed"] == 2
    book = plan_book(snapshot, [root.root_part_number], [root.demand_id]).to_dict()
    assert book["selections"][0]["root_planning"]["to_make"] == 0
    assert book["selections"][0]["nodes"] == []  # Covered one-unit Book keeps its descriptive BOM elsewhere.


def test_unreleased_aerial_does_not_claim_finished_stock_or_create_component_demand():
    basis = example_snapshot()
    root, assembly = basis.parts
    sold = replace(root, part_assy="P")
    basis = replace(
        basis,
        parts=(sold, assembly),
        demands=(replace(basis.demands[0], quantity=3),),
        inventory=(InventoryAreaQuantity(root.part_number, "STORES", 1),),
    )
    inventory = plan_inventory(basis)
    assert inventory.part(root.part_number)["to_make"] == 0
    assert inventory.part(root.part_number)["planning_available"] == 1
    assert inventory.part(assembly.part_number)["system_demand"] == 0
    assert inventory.part(assembly.part_number)["to_make"] == 0


def test_unallocated_open_po_is_available_to_future_work_and_reserved_excess_stays_reserved():
    basis = example_snapshot()
    line = basis.demands[0]
    purchases = (
        PurchaseSupplySnapshot("free", "ASSY", 7, 2, None, "PARTIAL"),
        PurchaseSupplySnapshot("reserved", "ASSY", 8, 2, None, "OPEN", peg_demand_id=line.demand_id),
        PurchaseSupplySnapshot("held", "ASSY", 4, 0, None, "HELD", held=True),
    )
    for demands, allocated in (((), 0), ((line,), 1)):
        snapshot = replace(basis, demands=demands, purchase_supply=purchases)
        qty = plan_inventory(snapshot).part("ASSY")
        assert qty["open_purchase_supply"] == 15
        assert qty["allocated_purchase_supply"] == allocated
        assert qty["to_make"] == 0
        assert qty["planning_available"] == 5


def test_one_unit_component_review_works_after_a_fractional_direct_sale():
    basis = example_snapshot()
    basis = replace(
        basis,
        demands=(replace(basis.demands[0], quantity=0.25),),
        inventory=(InventoryAreaQuantity("UTLN0001", "STORES", 0.5),),
    )
    result = plan_book(basis, ["UTLN0001"], additional_unit=True).to_dict()
    (selection,) = result["selections"]
    assert selection["root_planning"]["to_make"] == 0.75
    assert selection["nodes"][0]["qty_required"] == 0.75


def test_additional_units_share_booked_demand_but_never_each_others_supply():
    basis = example_snapshot()
    other = PartSnapshot("SECOND", "A", "Other assembly", 0)
    decal = PartSnapshot("DECAL", "P", "Negative shelf", 0)
    revised = replace(basis.parts[1], minimum_stock=0.25)
    for stock in (-2, 0.25, 5):
        snapshot = replace(
            basis,
            parts=(basis.parts[0], revised, other, decal),
            demands=(replace(basis.demands[0], quantity=0.25),),
            bom_lines=(
                *basis.bom_lines,
                BomLineSnapshot("SECOND", "ASSY", 3, "1"),
                BomLineSnapshot("SECOND", "ASSY", -0.5, "2"),
                BomLineSnapshot("SECOND", "DECAL", 2, "3"),
            ),
            inventory=(InventoryAreaQuantity("ASSY", "STORES", stock), InventoryAreaQuantity("DECAL", "STORES", -2)),
            purchase_supply=(
                PurchaseSupplySnapshot("po", "ASSY", 1, 0.25, None, "OPEN"),
                PurchaseSupplySnapshot("peg", "ASSY", 9, 0, None, "OPEN", peg_demand_id="other"),
            ),
        )
        retained = plan_inventory(snapshot, retain_book_lines=True)
        full = plan_inventory(snapshot)
        for root in ("UTLN0001", "SECOND", "UTLN0001", "SECOND"):
            expected = plan_book(snapshot, [root], additional_unit=True)
            nodes = retained.additional_unit_nodes(root)
            assert nodes == expected._payload["selections"][0]["nodes"]
            if nodes:
                nodes[0].clear()
        assert not retained._booked.requirements._groups
        assert not retained._booked.requirements._signed
        assert retained.to_dict() == full.to_dict()


def test_sales_orders_share_one_stock_target_and_book_and_report_explain_the_same_shortage():
    basis = example_snapshot()
    root, arm = basis.parts
    early = DemandSnapshot("first", "S1", root.part_number, 4, "2026-11-19")
    late = DemandSnapshot("second", "S2", root.part_number, 4, "2026-11-20")
    basis = replace(
        basis,
        parts=(root, replace(arm, minimum_stock=5)),
        inventory=(InventoryAreaQuantity(arm.part_number, "STORES", 10),),
        demands=(late, early),
    )
    entire = plan_inventory(basis).part("ASSY")
    assert entire["system_demand"] == 13 and entire["to_make"] == 3
    assert [row["quantity"] for row in entire["evidence"]["demands"] if row.get("kind") == "minimum_stock"] == [5]
    for sold, expected in ((early, 0), (late, 3)):
        report = plan_production_orders(basis, [root.part_number], [sold.demand_id]).to_dict()
        assert report["items"][0]["net_needed"] == expected
    one_order = replace(basis, demands=(replace(early, quantity=8),))
    assert (
        plan_production_orders(one_order, [root.part_number], [early.demand_id]).to_dict()["items"][0]["net_needed"]
        == 3
    )


def test_minimum_only_replenishment_uses_unpegged_receipts_and_drives_only_uncovered_components():
    basis = example_snapshot()
    _, arm = basis.parts
    plate = PartSnapshot("PLATE", "P", "Plate", 0, minimum_stock=2)
    basis = replace(
        basis,
        parts=(replace(arm, minimum_stock=5), plate),
        demands=(),
        bom_lines=(BomLineSnapshot("ASSY", "PLATE", 3, "01"),),
        inventory=(InventoryAreaQuantity("ASSY", "STORES", 1), InventoryAreaQuantity("PLATE", "STORES", 4)),
        purchase_supply=(
            PurchaseSupplySnapshot("open", "ASSY", 3, 1, None, "OPEN"),
            PurchaseSupplySnapshot("reserved", "ASSY", 6, 0, None, "OPEN", peg_demand_id="other-sale"),
        ),
    )
    planned = plan_inventory(basis)
    assert planned.part("ASSY")["to_make"] == 2
    assert planned.part("ASSY")["allocated_purchase_supply"] == 2
    assert planned.part("PLATE")["system_demand"] == 8
    assert planned.part("PLATE")["to_make"] == 4


def test_stock_replenishment_cannot_release_a_serial_aerial():
    basis = example_snapshot()
    aerial, arm = basis.parts
    bought = PartSnapshot("BOUGHT", "P", "Purchased component with a reference BOM", 0, minimum_stock=1)
    snapshot = replace(
        basis,
        parts=(replace(aerial, part_assy="P", minimum_stock=2), arm, bought),
        bom_lines=(*basis.bom_lines, BomLineSnapshot("BOUGHT", "ASSY", 10, "001")),
        demands=(),
    )

    plan = plan_inventory(snapshot)
    assert plan.part(aerial.part_number)["to_make"] == 0
    assert plan.part(bought.part_number)["to_make"] == 1
    assert plan.part(arm.part_number)["to_make"] == 0


@pytest.mark.parametrize(("part_number", "ticket_type"), [("ASP", "AERIAL"), ("SHOP-KIT", "IN HOUSE")])
@pytest.mark.parametrize(("order_qty", "shelf_minimum"), [(5, 0), (0, 5)])
@pytest.mark.parametrize(("native_type", "child_requirement"), [("P", 0), ("A", 8)])
def test_native_type_controls_materials_for_finished_order_and_shelf_demand(
    part_number, ticket_type, order_qty, shelf_minimum, native_type, child_requirement
):
    finished = PartSnapshot(part_number, native_type, "Kit", 0, minimum_stock=shelf_minimum)
    decal = PartSnapshot("DECAL", "P", "Decal", 0)
    snapshot = replace(
        example_snapshot(),
        parts=(finished, decal),
        bom_lines=(BomLineSnapshot(part_number, "DECAL", 4, "01"),),
        inventory=(InventoryAreaQuantity(part_number, "STORES", 2),),
        purchase_supply=(PurchaseSupplySnapshot("open", part_number, 1, 0, None, "OPEN"),),
        demands=(DemandSnapshot("kit-sale", "SO1", part_number, order_qty, None),) if order_qty else (),
        configuration=PlanningConfiguration(
            {part_number: {"ticket_type": ticket_type}}, ({"name": ticket_type, "sourcing": "make"},), ()
        ),
    )

    result = plan_inventory(snapshot)
    kit = result.part(part_number)
    assert (kit["order_demand"], kit["shelf_demand"]) == (order_qty, shelf_minimum)
    assert (kit["allocated_supply"], kit["to_make"]) == (3, 2)
    child = result.part("DECAL")
    assert child["order_demand"] == (child_requirement if order_qty else 0)
    assert child["shelf_demand"] == (child_requirement if shelf_minimum else 0)
    assert child["to_make"] == child_requirement


@pytest.mark.parametrize(("native_type", "standard_qty", "alternate_qty"), [("P", 3, 0), ("A", 1, 2)])
def test_nested_native_part_cannot_add_or_cancel_materials_in_its_parent_build(
    native_type, standard_qty, alternate_qty
):
    basis = example_snapshot()
    aerial = basis.parts[0]
    kit = PartSnapshot("OPTION-KIT", native_type, "Language kit", 0)
    snapshot = replace(
        basis,
        parts=(
            aerial,
            kit,
            PartSnapshot("STD", "P", "Standard decal", 0),
            PartSnapshot("ALT", "P", "Alternate decal", 0),
        ),
        bom_lines=(
            BomLineSnapshot(aerial.part_number, "STD", 3, "01"),
            BomLineSnapshot(aerial.part_number, kit.part_number, 1, "02"),
            BomLineSnapshot(kit.part_number, "STD", -2, "01"),
            BomLineSnapshot(kit.part_number, "ALT", 2, "02"),
        ),
        configuration=PlanningConfiguration(
            {kit.part_number: {"ticket_type": "AERIAL"}}, ({"name": "AERIAL", "sourcing": "make"},), ()
        ),
    )

    inventory = plan_inventory(snapshot)
    assert inventory.part(kit.part_number)["to_make"] == 1
    assert inventory.part("STD")["order_demand"] == standard_qty
    assert inventory.part("ALT")["order_demand"] == alternate_qty
    book = plan_book(snapshot, [aerial.part_number]).to_dict()["selections"][0]
    report = plan_production_orders(snapshot, [aerial.part_number]).to_dict()["selections"][0]
    assert book["nodes"] == report["nodes"]
    assert sum(row["qty_required"] for row in book["nodes"] if row["part_number"] == "STD") == standard_qty
    assert sum(row["qty_required"] for row in book["nodes"] if row["part_number"] == "ALT") == alternate_qty


@pytest.mark.parametrize(
    "stock,open_po,maximum,shortfall",
    [
        (10, 0, 20, 3),
        (10, 2, 20, 1),
        (10, 3, 20, 0),
        (30, 0, 20, 0),
        (10, 0, 0, 3),
        (10, 0, 4, 3),
        (-2.125, 0.375, 20, 14.75),
    ],
)
def test_shelf_trigger_nets_all_orders_and_receipts_before_purchasing(stock, open_po, maximum, shortfall):
    basis = example_snapshot()
    _, arm = basis.parts
    orders = (DemandSnapshot("one", "S1", "ASSY", 4, None), DemandSnapshot("two", "S2", "ASSY", 4, None))
    snapshot = replace(
        basis,
        parts=(replace(arm, minimum_stock=5, maximum_stock=maximum),),
        bom_lines=(),
        inventory=(InventoryAreaQuantity("ASSY", "STORES", stock),),
        purchase_supply=(PurchaseSupplySnapshot("receipt", "ASSY", open_po + 2, 2, None, "OPEN"),),
        demands=orders,
    )
    planning = plan_inventory(snapshot).part("ASSY")
    assert planning["order_demand"] == 8
    assert planning["shelf_demand"] == 5
    assert planning["system_demand"] == planning["order_demand"] + planning["shelf_demand"]
    assert planning["stock_targets"] == {
        "minimum": 5,
        "maximum": maximum or None,
        "shortage_to_minimum": shortfall,
        "replenishment_quantity": shortfall,
    }
    assert planning["to_make"] == shortfall
    report = plan_production_orders(snapshot, ["ASSY"], [order.demand_id for order in orders]).to_dict()
    assert [selection["quantity"] for selection in report["selections"]] == [4, 4]
    assert all(row["planning_demand_id"] in {"one", "two"} for row in report["evidence"]["demands"])


def test_decal_orders_leave_eight_on_the_shelf_and_call_for_two_more():
    basis = example_snapshot()
    aerial, _ = basis.parts
    decal = PartSnapshot("DECAL", "P", "Decal", 0, minimum_stock=10, maximum_stock=30)
    snapshot = replace(
        basis,
        parts=(aerial, decal),
        demands=(replace(basis.demands[0], quantity=4),),
        bom_lines=(BomLineSnapshot(aerial.part_number, decal.part_number, 4, "01"),),
        inventory=(InventoryAreaQuantity(decal.part_number, "STORES", 24),),
    )

    row = plan_inventory(snapshot).part(decal.part_number)
    assert (row["order_demand"], row["shelf_demand"]) == (16, 10)
    assert row["stock_targets"] == {
        "minimum": 10,
        "maximum": 30,
        "shortage_to_minimum": 2,
        "replenishment_quantity": 2,
    }
    assert row["to_make"] == 2


def test_manufactured_assembly_propagates_only_its_minimum_to_component_demand():
    basis = example_snapshot()
    root, arm = basis.parts
    plate = PartSnapshot("PLATE", "P", "Plate", 0, minimum_stock=1, maximum_stock=8)
    root = replace(root, minimum_stock=2, maximum_stock=5)
    snapshot = replace(
        basis,
        parts=(root, arm, plate),
        bom_lines=(*basis.bom_lines, BomLineSnapshot("ASSY", "PLATE", 2, "001")),
        inventory=(InventoryAreaQuantity("PLATE", "STORES", 5),),
        purchase_supply=(PurchaseSupplySnapshot("reserved", "PLATE", 50, 0, None, "OPEN", peg_demand_id="other"),),
    )
    plan = plan_inventory(snapshot, retain_book_lines=True)
    assert plan.part(root.part_number)["to_make"] == 3  # One sold, two for the shelf.
    assert plan.part(arm.part_number)["to_make"] == 3
    child = plan.part("PLATE")
    # Two for the sale, four to restock the parent, and one for the child's own shelf.
    assert (child["order_demand"], child["shelf_demand"], child["system_demand"]) == (2, 5, 7)
    assert child["stock_targets"] == {
        "minimum": 1,
        "maximum": 8,
        "shortage_to_minimum": 2,
        "replenishment_quantity": 2,
    }
    assert child["allocated_purchase_supply"] == 0
    assert all(row.get("kind") != "maximum_stock" for row in child["evidence"]["demands"])
    saved_rows, _ = plan.book_selections(snapshot.demands)
    fresh_rows = plan_book(snapshot, [root.part_number], [snapshot.demands[0].demand_id]).to_dict()
    assert saved_rows["selections"] == fresh_rows["selections"]
    assert fresh_rows["selections"][0]["root_planning"]["to_make"] == 1


@pytest.mark.parametrize("on_hand,expected", [(-2.25, 2.25), (0, 0), (4, 0)])
def test_maximum_only_part_covers_a_negative_balance_without_building_extra_stock(on_hand, expected):
    basis = example_snapshot()
    part = replace(basis.parts[1], maximum_stock=10)
    snapshot = replace(
        basis,
        parts=(part,),
        bom_lines=(),
        demands=(),
        inventory=(InventoryAreaQuantity(part.part_number, "STORES", on_hand),),
    )
    result = plan_inventory(snapshot).part(part.part_number)
    assert result["to_make"] == expected
    assert result["stock_targets"]["shortage_to_minimum"] == max(0, -on_hand)


@pytest.mark.parametrize(
    "stores,second_area,minimum,order,open_po,allocated,shortage",
    [
        (-6, 4, 0, 0, 0, 0, 2),
        (4, -6, 0, 0, 1, 1, 1),
        (-6, 4, 0, 0, 2, 2, 0),
        (-6, 4, 0, 0, 5, 2, 0),
        (-2, 2, 0, 0, 0, 0, 0),
        (3, -2, 0, 0, 0, 0, 0),
        (-2, 0, 5, 0, 1, 1, 6),
        (-2, 0, 0, 3, 1, 1, 4),
        (-2, 0, 5, 3, 1, 1, 9),
    ],
)
def test_stock_deficit_replenishment_nets_eligible_areas_and_receipts_once(
    stores, second_area, minimum, order, open_po, allocated, shortage
):
    basis = example_snapshot()
    part = PartSnapshot("DECAL", "P", "Shop decal", 100, minimum_stock=minimum)
    ordinary = PurchaseSupplySnapshot("open", "DECAL", open_po + 2, 2, None, "OPEN")
    snapshot = replace(
        basis,
        parts=(part,),
        bom_lines=(),
        policy=replace(basis.policy, rules=(*basis.policy.rules, InventoryAreaRule("AREA3", "RESTRICTED"))),
        inventory=(
            InventoryAreaQuantity("DECAL", "STORES", stores),
            InventoryAreaQuantity("DECAL", "AREA2", second_area),
            InventoryAreaQuantity("DECAL", "AREA3", 100),
            InventoryAreaQuantity("DECAL", "AREA4", -1000),
        ),
        demands=(DemandSnapshot("order", "SO1", "DECAL", order, None),) if order else (),
        purchase_supply=(
            ordinary,
            replace(ordinary, supply_id="held", quantity_ordered=20, held=True),
            replace(ordinary, supply_id="blanket", quantity_ordered=20, blanket_released=False),
            replace(ordinary, supply_id="reserved", quantity_ordered=20, peg_demand_id="another-sale"),
        ),
    )
    row = plan_inventory(snapshot).part("DECAL")
    assert row["planning_eligible_on_hand"] == stores + second_area
    assert (row["order_demand"], row["shelf_demand"], row["system_demand"]) == (order, minimum, order + minimum)
    assert row["inventory_deficit"] == max(0, -(stores + second_area))
    assert (row["allocated_purchase_supply"], row["to_make"]) == (allocated, shortage)


def test_successive_orders_share_only_net_eligible_physical_stock_before_open_purchase_supply():
    snapshot = replace(
        example_snapshot(),
        parts=(PartSnapshot("ITEM", "P", "Item", 3),),
        bom_lines=(),
        inventory=(InventoryAreaQuantity("ITEM", "STORES", 5), InventoryAreaQuantity("ITEM", "AREA2", -3)),
        demands=(
            DemandSnapshot("first", "SO1", "ITEM", 1, "2026-09-05"),
            DemandSnapshot("second", "SO2", "ITEM", 4, "2026-09-06"),
        ),
        purchase_supply=(PurchaseSupplySnapshot("open", "ITEM", 3, 0, None, "OPEN"),),
    )
    row = plan_inventory(snapshot).part("ITEM")
    assert (row["system_demand"], row["planning_eligible_on_hand"]) == (5, 2)
    assert (row["allocated_supply"], row["allocated_purchase_supply"], row["to_make"]) == (5, 3, 0)


@pytest.mark.parametrize("native_type,kit_required,child_required", [("P", 0, 0), ("A", 2, 8)])
def test_negative_finished_aerial_only_explodes_its_uncovered_balance_after_release(
    native_type, kit_required, child_required
):
    snapshot = example_snapshot()
    aerial, child = snapshot.parts
    snapshot = replace(
        snapshot,
        parts=(replace(aerial, part_assy=native_type), child),
        demands=(),
        inventory=(InventoryAreaQuantity(aerial.part_number, "STORES", -3),),
        purchase_supply=(PurchaseSupplySnapshot("open", aerial.part_number, 1, 0, None, "OPEN"),),
        bom_lines=(BomLineSnapshot(aerial.part_number, child.part_number, 4, "01"),),
    )
    plan = plan_inventory(snapshot)
    root = plan.part(aerial.part_number)
    assert (root["system_demand"], root["shelf_demand"], root["order_demand"], root["to_make"]) == (
        0,
        0,
        0,
        kit_required,
    )
    descendant = plan.part(child.part_number)
    assert (descendant["order_demand"], descendant["shelf_demand"], descendant["to_make"]) == (
        0,
        child_required,
        child_required,
    )


@pytest.mark.parametrize("assembly_number", ["A-KIT", "Z-KIT"])
def test_independent_negative_assembly_and_child_replenish_in_either_part_number_order(assembly_number):
    child = PartSnapshot("DECAL", "P", "Decal", 0)
    assembly = PartSnapshot(assembly_number, "A", "Assembly", 0)
    snapshot = replace(
        example_snapshot(),
        parts=(assembly, child),
        demands=(),
        bom_lines=(BomLineSnapshot(assembly_number, child.part_number, 4, "01"),),
        inventory=(
            InventoryAreaQuantity(assembly_number, "STORES", -2),
            InventoryAreaQuantity(child.part_number, "STORES", -3),
        ),
        purchase_supply=(PurchaseSupplySnapshot("open", child.part_number, 5, 0, None, "OPEN"),),
    )
    plan = plan_inventory(snapshot)
    assert plan.part(assembly_number)["to_make"] == 2
    row = plan.part(child.part_number)
    assert (row["order_demand"], row["shelf_demand"], row["inventory_deficit"]) == (0, 8, 3)
    assert (row["allocated_purchase_supply"], row["to_make"]) == (5, 6)


def test_book_and_report_do_not_charge_a_zero_floor_inventory_deficit_to_the_customer():
    basis = example_snapshot()
    aerial, arm = basis.parts
    snapshot = replace(
        basis,
        parts=(replace(aerial, maximum_stock=10), arm),
        inventory=(InventoryAreaQuantity(aerial.part_number, "STORES", -2),),
    )
    inventory = plan_inventory(snapshot, retain_book_lines=True)
    cached, _ = inventory.book_selections(snapshot.demands)
    selected = [snapshot.demands[0].demand_id]
    fresh = plan_book(snapshot, [aerial.part_number], selected).to_dict()
    report = plan_production_orders(snapshot, [aerial.part_number], selected).to_dict()
    assert cached["selections"] == fresh["selections"] == report["selections"]
    assert fresh["selections"][0]["root_planning"]["to_make"] == 1
    assert inventory.part(aerial.part_number)["to_make"] == 3


def test_customer_order_can_exceed_shelf_maximum_and_minimum_only_parts_keep_their_floor():
    basis = example_snapshot()
    aerial, arm = basis.parts
    order = replace(basis.demands[0], quantity=55)
    snapshot = replace(
        basis,
        parts=(replace(aerial, minimum_stock=2, maximum_stock=10), replace(arm, minimum_stock=1)),
        demands=(order,),
        inventory=(InventoryAreaQuantity(aerial.part_number, "STORES", 2),),
    )
    whole = plan_inventory(snapshot)
    assert whole.part(aerial.part_number)["to_make"] == 55
    assert whole.part(arm.part_number)["to_make"] == 56
    selected = plan_production_orders(snapshot, [aerial.part_number], [order.demand_id]).to_dict()
    assert selected["selections"][0]["quantity"] == selected["selections"][0]["root_planning"]["to_make"] == 55


def test_small_component_shortfall_stays_visible_with_a_large_ceiling():
    basis = example_snapshot()
    root, arm = basis.parts
    bracket = PartSnapshot("BRACKET", "A", "Bracket", 0)
    wire = PartSnapshot("WIRE", "P", "Wire", 0, minimum_stock=1, maximum_stock=900_000_000)
    plan = plan_inventory(
        replace(
            basis,
            parts=(root, arm, bracket, wire),
            bom_lines=(
                BomLineSnapshot(root.part_number, arm.part_number, 0.001, "1"),
                BomLineSnapshot(arm.part_number, "BRACKET", 0.001, "1"),
                BomLineSnapshot("BRACKET", "WIRE", 0.001, "1"),
            ),
            inventory=(InventoryAreaQuantity("WIRE", "STORES", 1),),
        )
    )
    assert plan.part("WIRE")["stock_targets"]["shortage_to_minimum"] == 1e-9
    assert plan.part("WIRE")["to_make"] == 1e-9


def test_nested_option_cancels_only_its_own_build_before_netting_stock_or_triggering_shelf_targets():
    basis = example_snapshot()
    aerial, boom = basis.parts
    option = PartSnapshot("OPTION", "A", "Language kit", 0)
    decal = PartSnapshot("DECAL", "P", "Standard decal", 0, minimum_stock=5, maximum_stock=20)
    replacement = PartSnapshot("ALT", "P", "Alternate decal", 0)
    selected, loose_kit, loose_decal = (
        basis.demands[0],
        DemandSnapshot("kit-alone", "SO-K", "OPTION", 1, None),
        DemandSnapshot("spares", "SO-S", "DECAL", 3, None),
    )
    edges = (
        BomLineSnapshot(aerial.part_number, boom.part_number, 1, "01"),
        BomLineSnapshot(aerial.part_number, option.part_number, 1, "02"),
        BomLineSnapshot(boom.part_number, decal.part_number, 2, "05"),
        BomLineSnapshot(option.part_number, decal.part_number, -2, "11"),
        BomLineSnapshot(option.part_number, replacement.part_number, 2, "12"),
    )
    for lines in (edges, tuple(reversed(edges))):
        snapshot = replace(
            basis,
            parts=(aerial, boom, option, decal, replacement),
            bom_lines=lines,
            inventory=(InventoryAreaQuantity("DECAL", "STORES", 5),),
            demands=(selected, loose_kit, loose_decal),
        )
        inventory = plan_inventory(snapshot, retain_book_lines=True)
        assert (inventory.part("DECAL")["order_demand"], inventory.part("DECAL")["shelf_demand"]) == (3, 5)
        assert inventory.part("DECAL")["stock_targets"] == {
            "minimum": 5,
            "maximum": 20,
            "shortage_to_minimum": 3,
            "replenishment_quantity": 3,
        }
        assert inventory.part("ALT")["to_make"] == 4
        cached, _ = inventory.book_selections([selected])
        fresh = plan_book(snapshot, [aerial.part_number], [selected.demand_id]).to_dict()
        report = plan_production_orders(snapshot, [aerial.part_number], [selected.demand_id]).to_dict()
        assert cached["selections"] == fresh["selections"] == report["selections"]
        decals = [node for node in fresh["selections"][0]["nodes"] if node["part_number"] == "DECAL"]
        assert sorted((row["qty_per"], row["qty_required"], row["to_make"]) for row in decals) == [
            (-2, 0, 0),
            (2, 0, 0),
        ]
