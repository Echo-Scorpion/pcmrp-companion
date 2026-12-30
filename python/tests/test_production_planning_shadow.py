"""Canonical Production Planning behavior."""

from dataclasses import replace

from pcmrp.planning_inputs import PlanningConfiguration
from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    PurchaseSupplySnapshot,
    plan_book,
    plan_inventory,
    plan_production_orders,
)


def test_serial_aerials_stay_on_backlog_until_the_native_assembly_flag_releases_materials():
    pending = PartSnapshot("UVI10001", "P", "same aerial model", 0)
    ready = PartSnapshot("UVI10002", "A", "same aerial model", 0)
    generic = PartSnapshot("ASP", "A", "generic production assembly", 0)
    decal = PartSnapshot("DECAL", "P", "component", 0, minimum_stock=35, maximum_stock=70)
    sources = (pending, ready, generic)
    snapshot = PlanningSnapshot(
        snapshot_id="planning:backlog",
        as_of_date="2026-12-01",
        policy=InventoryAreaPolicy("stores", (InventoryAreaRule("STORES", "AVAILABLE"),)),
        parts=(*sources, decal),
        bom_lines=tuple(BomLineSnapshot(p.part_number, "DECAL", 4, "1") for p in sources),
        inventory=(InventoryAreaQuantity("DECAL", "STORES", 135),),
        purchase_supply=(),
        demands=tuple(
            DemandSnapshot(p.part_number, "SO1", p.part_number, qty, "2027-06-01")
            for p, qty in zip(sources, (4, 1, 21), strict=True)
        ),
        configuration=PlanningConfiguration(
            {p.part_number: {"ticket_type": "IN HOUSE"} for p in sources},
            ({"name": "IN HOUSE", "sourcing": "make"},),
            (),
        ),
    )

    def quantities(run):
        result = plan_inventory(run).part("DECAL")
        return result["system_demand"], result["stock_targets"]["shortage_to_minimum"], result["to_make"]

    # Pending sales remain selectable, even with an in-house assignment and a BOM.
    inventory = plan_inventory(snapshot)
    pending_row = inventory.part(pending.part_number)
    assert pending_row["to_make"] == pending_row["system_demand"] == 0
    assert pending_row["evidence"]["allocations"] == []
    report = plan_production_orders(snapshot, [pending.part_number], [pending.part_number]).to_dict()
    assert report["selections"][0]["quantity"] == 4
    assert report["selections"][0]["nodes"] == []
    assert report["selections"][0]["root_planning"]["to_make"] == 0
    assert plan_book(snapshot, [pending.part_number]).to_dict()["selections"][0]["nodes"] == []
    # Both native assemblies drive materials, even at the same future date.
    assert quantities(snapshot) == (88 + 35, 0, 0)
    released = replace(snapshot, parts=(replace(pending, part_assy="A"), ready, generic, decal))
    assert quantities(released) == (104 + 35, 4, 4)
    # After release, finished units and outstanding purchases reduce new builds first.
    supplied = replace(
        released,
        inventory=(*released.inventory, InventoryAreaQuantity(pending.part_number, "STORES", 2)),
        purchase_supply=(PurchaseSupplySnapshot("po", pending.part_number, 2, 0, "2027-05-01", "OPEN"),),
    )
    assert quantities(supplied) == (88 + 35, 0, 0)


def test_inventory_plan_explains_inventory_policy_and_late_supply() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:policy-boundary",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(
            version="policy-test-v1",
            rules=(
                InventoryAreaRule("STORES", "AVAILABLE"),
                InventoryAreaRule("AREA2", "AVAILABLE"),
                InventoryAreaRule("AREA3", "UNREVIEWED"),
            ),
        ),
        parts=(
            PartSnapshot("UTLN0001", "A", "ROOT ASSEMBLY", 0.0),
            PartSnapshot("COMP", "P", "COMPONENT", 2.0),
        ),
        bom_lines=(BomLineSnapshot("UTLN0001", "COMP", 5.0, "001"),),
        inventory=(
            InventoryAreaQuantity("COMP", "STORES", 2.0),
            InventoryAreaQuantity("COMP", "AREA2", 1.0),
            InventoryAreaQuantity("COMP", "AREA3", 10.0),
        ),
        purchase_supply=(
            PurchaseSupplySnapshot(
                "po:PO-LATE:COMP",
                "COMP",
                2.0,
                0.0,
                "2026-11-01",
                "submitted",
            ),
        ),
        demands=(DemandSnapshot("demand:S1:UTLN0001", "S1", "UTLN0001", 1.0, "2026-10-01"),),
    )

    component = plan_inventory(snapshot).to_dict()["parts"]["COMP"]

    assert component["planning_eligible_on_hand"] == 3.0
    assert component["planning_available"] == 0.0
    assert component["to_make"] == 0.0
    assert "comparison" not in component
    supply = {item["supply_id"]: item for item in component["evidence"]["supply"]}
    assert supply["supply:area:COMP:AREA3"]["eligible"] is False
    assert supply["po:PO-LATE:COMP"]["eligible"] is True
    assert supply["po:PO-LATE:COMP"]["timing_warnings"][0]["reason_codes"] == ["purchase_delivery_after_need"]


def test_canonical_allocation_honors_need_dates_and_explicit_purchase_peg() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:time-phased",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(
            version="stores-paint-v1",
            rules=(InventoryAreaRule("STORES", "AVAILABLE"),),
        ),
        parts=(
            PartSnapshot("UTLN0001", "A", "EARLY ROOT", 0.0),
            PartSnapshot("UTLN0002", "A", "SELECTED ROOT", 0.0),
            PartSnapshot("COMP", "P", "SHARED COMPONENT", 2.0),
        ),
        bom_lines=(
            BomLineSnapshot("UTLN0001", "COMP", 2.0, "001"),
            BomLineSnapshot("UTLN0002", "COMP", 2.0, "001"),
        ),
        inventory=(InventoryAreaQuantity("COMP", "STORES", 1.0),),
        purchase_supply=(
            PurchaseSupplySnapshot(
                "po-line:7",
                "COMP",
                2.0,
                0.0,
                "2026-09-20",
                "submitted",
                peg_demand_id="demand:S2:UTLN0002",
            ),
        ),
        demands=(
            DemandSnapshot("demand:S1:UTLN0001", "S1", "UTLN0001", 1.0, "2026-09-15"),
            DemandSnapshot("demand:S2:UTLN0002", "S2", "UTLN0002", 1.0, "2026-10-01"),
            DemandSnapshot("demand:S3:UTLN0001", "S3", "UTLN0001", 1.0, "2026-10-15"),
        ),
    )

    result = plan_production_orders(
        snapshot,
        ["UTLN0002"],
        ["demand:S2:UTLN0002"],
    ).to_dict()

    node = result["selections"][0]["nodes"][0]
    assert node["competing_demand"] == 2.0
    assert node["planning_available"] == 2.0
    assert node["to_make"] == 0.0
    selected_allocations = [item for item in result["evidence"]["allocations"] if item["kind"] == "selected_demand"]
    assert selected_allocations == [
        {
            "allocation_id": "allocation:demand:S2:UTLN0002/001:COMP:po-line:7",
            "demand_id": "demand:S2:UTLN0002/001:COMP",
            "supply_id": "po-line:7",
            "part_number": "COMP",
            "quantity": 2.0,
            "kind": "selected_demand",
        }
    ]
    assert "comparison" not in result


def test_inventory_plan_allocates_supply_by_need_date_and_retains_evidence() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:inventory-lookup",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(
            version="stores-paint-v1",
            rules=(
                InventoryAreaRule("STORES", "AVAILABLE"),
                InventoryAreaRule("AREA2", "AVAILABLE"),
                InventoryAreaRule("AREA3", "UNREVIEWED"),
            ),
        ),
        parts=(
            PartSnapshot("UTLN0001", "A", "EARLY ROOT", 0.0),
            PartSnapshot("UTLN0002", "A", "LATE ROOT", 0.0),
            PartSnapshot("COMP", "P", "SHARED COMPONENT", 4.0),
        ),
        bom_lines=(
            BomLineSnapshot("UTLN0001", "COMP", 5.0, "001"),
            BomLineSnapshot("UTLN0002", "COMP", 3.0, "001"),
        ),
        inventory=(
            InventoryAreaQuantity("COMP", "STORES", 2.0),
            InventoryAreaQuantity("COMP", "AREA2", 1.0),
            InventoryAreaQuantity("COMP", "AREA3", 10.0),
        ),
        purchase_supply=(PurchaseSupplySnapshot("po-line:1", "COMP", 4.0, 0.0, "2026-09-20", "submitted"),),
        demands=(
            DemandSnapshot("demand:S1:UTLN0001", "S1", "UTLN0001", 1.0, "2026-09-10"),
            DemandSnapshot("demand:S2:UTLN0002", "S2", "UTLN0002", 1.0, "2026-10-01"),
        ),
    )

    result = plan_inventory(snapshot).to_dict()
    component = result["parts"]["COMP"]

    assert result["mode"] == "canonical"
    assert result["authoritative_path"] == "canonical"
    assert result["writes_permitted"] is False
    assert component["system_demand"] == 8.0
    assert component["planning_eligible_on_hand"] == 3.0
    assert component["open_purchase_supply"] == 4.0
    assert component["allocated_supply"] == 7.0
    assert component["allocated_purchase_supply"] == 4.0
    assert component["planning_available"] == 0.0
    assert component["to_make"] == 1.0
    assert {row["supply_id"] for row in component["evidence"]["allocations"]} == {
        "supply:area:COMP:STORES",
        "supply:area:COMP:AREA2",
        "po-line:1",
    }
    assert component["evidence"]["shortages"] == [
        {
            "shortage_id": "shortage:demand:S2:UTLN0002/001:COMP",
            "demand_id": "demand:S2:UTLN0002/001:COMP",
            "part_number": "COMP",
            "quantity": 1.0,
        }
    ]
    area3 = next(row for row in component["evidence"]["supply"] if row["supply_id"] == "supply:area:COMP:AREA3")
    assert area3["eligible"] is False
    assert area3["reason_codes"] == ["inventory_area_policy"]


def test_inventory_plan_preserves_signed_available_area_quantities() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:signed-inventory",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(
            version="stores-paint-v1",
            rules=(
                InventoryAreaRule("STORES", "AVAILABLE"),
                InventoryAreaRule("AREA2", "AVAILABLE"),
            ),
        ),
        parts=(
            PartSnapshot("UTLN0001", "A", "ROOT", 0.0),
            PartSnapshot("COMP", "P", "COMP", 0.0),
        ),
        bom_lines=(BomLineSnapshot("UTLN0001", "COMP", 4.0, "001"),),
        inventory=(
            InventoryAreaQuantity("COMP", "STORES", -2.0),
            InventoryAreaQuantity("COMP", "AREA2", 5.0),
        ),
        purchase_supply=(),
        demands=(DemandSnapshot("demand:S1:UTLN0001", "S1", "UTLN0001", 1.0, "2026-10-01"),),
    )

    component = plan_inventory(snapshot).to_dict()["parts"]["COMP"]

    assert component["planning_eligible_on_hand"] == 3.0
    assert component["allocated_supply"] == 3.0
    assert component["planning_available"] == 0.0
    assert component["to_make"] == 1.0


def test_inventory_plan_excludes_unreleased_blanket_from_open_supply() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:blanket",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(version="v1", rules=()),
        parts=(
            PartSnapshot("UTLN0001", "A", "ROOT", 5.0),
            PartSnapshot("COMP", "P", "COMP", 5.0),
        ),
        bom_lines=(BomLineSnapshot("UTLN0001", "COMP", 1.0, "001"),),
        inventory=(),
        purchase_supply=(
            PurchaseSupplySnapshot(
                "po-line:blanket",
                "COMP",
                5.0,
                0.0,
                "2026-09-15",
                "submitted",
                blanket_released=False,
            ),
        ),
        demands=(DemandSnapshot("demand:S1:UTLN0001", "S1", "UTLN0001", 1.0, "2026-10-01"),),
    )

    component = plan_inventory(snapshot).to_dict()["parts"]["COMP"]

    assert component["open_purchase_supply"] == 0.0
    assert component["allocated_supply"] == 0.0
    assert component["to_make"] == 1.0
    blanket = next(row for row in component["evidence"]["supply"] if row["kind"] == "purchase_line")
    assert blanket["open_commitment"] is False
    assert "purchase_supply_status" in blanket["reason_codes"]


def test_inventory_plan_keeps_held_blanket_release_as_open_commitment() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:held-blanket",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(version="v1", rules=()),
        parts=(
            PartSnapshot("UTLN0001", "A", "ROOT", 0.0),
            PartSnapshot("COMP", "P", "COMP", 0.0),
        ),
        bom_lines=(BomLineSnapshot("UTLN0001", "COMP", 1.0, "001"),),
        inventory=(),
        purchase_supply=(
            PurchaseSupplySnapshot(
                "po-line:held-blanket",
                "COMP",
                5.0,
                0.0,
                "2026-09-15",
                "held",
                held=True,
                blanket_released=True,
            ),
        ),
        demands=(DemandSnapshot("demand:S1:UTLN0001", "S1", "UTLN0001", 1.0, "2026-10-01"),),
    )

    component = plan_inventory(snapshot).to_dict()["parts"]["COMP"]
    blanket = next(row for row in component["evidence"]["supply"] if row["kind"] == "purchase_line")

    assert component["open_purchase_supply"] == 5.0
    assert component["allocated_supply"] == 0.0
    assert component["to_make"] == 1.0
    assert blanket["open_commitment"] is True
    assert blanket["eligible"] is False
    assert "purchase_supply_hold" in blanket["reason_codes"]


def test_inventory_plan_counts_aerial_and_direct_kit_demand() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:aerial-scope",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(version="v1", rules=()),
        parts=(
            PartSnapshot("UTLN0001", "A", "AERIAL", 0.0),
            PartSnapshot("KIT-ROOT", "A", "NON-AERIAL KIT", 0.0),
            PartSnapshot("COMP", "P", "COMP", 0.0),
        ),
        bom_lines=(
            BomLineSnapshot("UTLN0001", "COMP", 2.0, "001"),
            BomLineSnapshot("KIT-ROOT", "COMP", 9.0, "001"),
        ),
        inventory=(),
        purchase_supply=(),
        demands=(
            DemandSnapshot("demand:S1:UTLN0001", "S1", "UTLN0001", 1.0, "2026-10-01"),
            DemandSnapshot("demand:S2:KIT-ROOT", "S2", "KIT-ROOT", 1.0, "2026-10-01"),
        ),
    )

    component = plan_inventory(snapshot).to_dict()["parts"]["COMP"]

    assert component["system_demand"] == component["to_make"] == 11.0
    assert {row["planning_demand_id"] for row in component["evidence"]["demands"]} == {
        "demand:S1:UTLN0001",
        "demand:S2:KIT-ROOT",
    }


def test_planning_snapshot_is_immutable() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:immutable",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(
            version="stores-paint-v1",
            rules=(InventoryAreaRule("STORES", "AVAILABLE"),),
        ),
        parts=(PartSnapshot("ROOT", "A", "ROOT", 0.0),),
        bom_lines=(),
        inventory=(),
        purchase_supply=(),
        demands=(DemandSnapshot("demand:S1:ROOT", "S1", "ROOT", 1.0, "2026-10-01"),),
    )

    try:
        snapshot.snapshot_id = "changed"
    except AttributeError:
        pass
    else:
        raise AssertionError("PlanningSnapshot must be immutable")


def test_purchase_delivery_warning_uses_snapshot_as_of_date() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:pinned-date",
        as_of_date="2099-01-10",
        policy=InventoryAreaPolicy(version="v1", rules=()),
        parts=(
            PartSnapshot("ROOT", "A", "ROOT", 0.0),
            PartSnapshot("COMP", "P", "COMP", 1.0),
        ),
        bom_lines=(BomLineSnapshot("ROOT", "COMP", 1.0, "001"),),
        inventory=(),
        purchase_supply=(PurchaseSupplySnapshot("po-line:1", "COMP", 1.0, 0.0, "2099-01-09", "submitted"),),
        demands=(DemandSnapshot("demand:S1:ROOT", "S1", "ROOT", 1.0, "2099-02-01"),),
    )

    result = plan_production_orders(
        snapshot,
        ["ROOT"],
        ["demand:S1:ROOT"],
    ).to_dict()

    assert result["as_of_date"] == "2099-01-10"
    assert result["selections"][0]["nodes"][0]["planning_available"] == 1.0
    assert result["evidence"]["supply"][0]["timing_warnings"][0]["reason_codes"] == ["purchase_delivery_overdue"]


def test_stocked_assembly_does_not_create_canonical_child_demand() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:stocked-assembly",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(version="v1", rules=(InventoryAreaRule("STORES", "AVAILABLE"),)),
        parts=(
            PartSnapshot("ROOT", "A", "ROOT", 0.0),
            PartSnapshot("SUB", "A", "SUB", 0.0),
            PartSnapshot("COMP", "P", "COMP", 0.0),
        ),
        bom_lines=(
            BomLineSnapshot("ROOT", "SUB", 1.0, "001"),
            BomLineSnapshot("SUB", "COMP", 2.0, "001"),
        ),
        inventory=(InventoryAreaQuantity("SUB", "STORES", 1.0),),
        purchase_supply=(),
        demands=(DemandSnapshot("demand:S1:ROOT", "S1", "ROOT", 1.0, "2026-10-01"),),
    )

    result = plan_production_orders(
        snapshot,
        ["ROOT"],
        ["demand:S1:ROOT"],
    ).to_dict()

    assert [node["part_number"] for node in result["selections"][0]["nodes"]] == ["SUB"]


def test_competing_allocations_have_unique_component_occurrence_ids() -> None:
    snapshot = PlanningSnapshot(
        snapshot_id="planning:allocation-identity",
        as_of_date="2026-09-03",
        policy=InventoryAreaPolicy(version="v1", rules=(InventoryAreaRule("STORES", "AVAILABLE"),)),
        parts=(
            PartSnapshot("UTLN0001", "A", "OTHER", 0.0),
            PartSnapshot("UTLN0002", "A", "SELECTED", 0.0),
            PartSnapshot("COMP", "P", "COMP", 0.0),
        ),
        bom_lines=(
            BomLineSnapshot("UTLN0001", "COMP", 1.0, "001"),
            BomLineSnapshot("UTLN0001", "COMP", 1.0, "002"),
            BomLineSnapshot("UTLN0002", "COMP", 1.0, "001"),
        ),
        inventory=(InventoryAreaQuantity("COMP", "STORES", 2.0),),
        purchase_supply=(),
        demands=(
            DemandSnapshot("demand:S1:UTLN0001", "S1", "UTLN0001", 1.0, "2026-09-10"),
            DemandSnapshot("demand:S2:UTLN0002", "S2", "UTLN0002", 1.0, "2026-10-01"),
        ),
    )

    result = plan_production_orders(
        snapshot,
        ["UTLN0002"],
        ["demand:S2:UTLN0002"],
    ).to_dict()
    competing = [row for row in result["evidence"]["allocations"] if row["kind"] == "competing_demand"]

    assert len(competing) == 2
    assert len({row["allocation_id"] for row in competing}) == 2
    assert len({row["demand_id"] for row in competing}) == 2


def test_cached_book_lines_equal_fresh_allocation_for_competing_sales_orders():
    from decimal import Decimal

    snapshot = PlanningSnapshot(
        snapshot_id="planning:retained-book-lines",
        as_of_date="2026-11-20",
        policy=InventoryAreaPolicy("stores", (InventoryAreaRule("STORES", "AVAILABLE"),)),
        parts=(
            PartSnapshot("AERIAL", "A", "finished unit", 0),
            PartSnapshot("SUB", "A", "welded subassembly", 0, minimum_stock=1),
            PartSnapshot("STEEL", "P", "purchased plate", 3),
        ),
        bom_lines=(
            BomLineSnapshot("AERIAL", "SUB", 1.25, "001"),
            BomLineSnapshot("SUB", "STEEL", 0.375, "001"),
        ),
        inventory=(InventoryAreaQuantity("AERIAL", "STORES", 1), InventoryAreaQuantity("STEEL", "STORES", -2)),
        purchase_supply=(
            PurchaseSupplySnapshot("po:open", "STEEL", 1, 0, None, "OPEN"),
            PurchaseSupplySnapshot("po:pegged", "STEEL", 2, 0, "2026-12-01", "OPEN", peg_demand_id="s3"),
        ),
        demands=(
            DemandSnapshot("s1", "SO1", "AERIAL", 1, "2026-11-21"),
            DemandSnapshot("s2", "SO2", "AERIAL", 1, "2026-11-22"),
            DemandSnapshot("s3", "SO3", "AERIAL", 1, "2026-11-23"),
            DemandSnapshot("s4", "SO4", "AERIAL", 3, "2026-11-24"),
        ),
    )
    retained = plan_inventory(snapshot, retain_book_lines=True)
    a, b, c, partial = snapshot.demands
    for selected in [(a,), (b,), (c,), (c, a), (c, b, a)]:
        projected, exact = retained.book_selections(selected)
        full = plan_book(snapshot, ["AERIAL"] * len(selected), [d.demand_id for d in selected])
        expected = full.to_dict()
        assert projected == {key: value for key, value in expected.items() if key not in ("items", "evidence")}
        assert exact == full.exact_shortages()
        assert all(isinstance(qty, Decimal) for qty in exact.values())
        projected["selections"].clear()
        assert retained.book_selections(selected)[0]["selections"]
    assert retained.book_selections((b, partial)) is None
    assert retained.book_selections(()) is None
    assert plan_inventory(snapshot).book_selections((a,)) is None
