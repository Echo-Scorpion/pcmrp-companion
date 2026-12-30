"""Bounded checks against the released manufacturing planner, using only synthetic captures.

Expected balances use integer tenths, rational quantities or a count of whole packages.
They do not call the planner's ledger, requirement walker or rounding helpers.
"""

import json
from contextlib import nullcontext
from dataclasses import replace
from datetime import date
from fractions import Fraction
from itertools import product
from types import SimpleNamespace

import pytest

from pcmrp.planning_inputs import CompanionPlanningInputs, PlanningConfiguration
from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    PurchaseSupplySnapshot,
    capture_planning_snapshot,
    inventory_material_positions,
    plan_book,
    plan_inventory,
    plan_production_orders,
    reconfigure_inventory,
)
from pcmrp.purchase_sizing import PartOrderTerms, purchase_sizing

POLICY = InventoryAreaPolicy(
    "test",
    (
        InventoryAreaRule("STORES", "AVAILABLE"),
        InventoryAreaRule("AREA2", "AVAILABLE"),
        InventoryAreaRule("AREA3", "RESTRICTED"),
        InventoryAreaRule("AREA4", "EXCLUDED"),
    ),
)


def snapshot(parts, *, lines=(), bins=(), purchases=(), sales=()):
    return PlanningSnapshot("synthetic", "2026-01-02", POLICY, parts, lines, bins, purchases, sales)


def capture(parts, lines, sales, configuration=None):
    """Present synthetic source rows to the real, pinned capture boundary without a database."""
    reader = SimpleNamespace(
        planning_read=nullcontext,
        get_all_parts=lambda: parts,
        get_all_bom_rows=lambda: lines,
        get_open_sales_orders=lambda: sales,
        get_snapshot_time=lambda: None,
    )
    inputs = CompanionPlanningInputs(configuration or PlanningConfiguration({}, (), ()), (), ())
    return capture_planning_snapshot(reader, None, inputs=inputs, as_of=date(2026, 1, 2), source_purchase_supply=())


def test_inventory_deficit_does_not_consume_the_same_receipt_twice():
    basis = snapshot(
        (PartSnapshot("PIN", "P", "", 2),),
        bins=(InventoryAreaQuantity("PIN", "STORES", -1),),
        purchases=(PurchaseSupplySnapshot("open", "PIN", 2, 0, None, "OPEN"),),
    )
    row = plan_inventory(basis).part("PIN")
    extra = plan_book(basis, ["PIN"], additional_unit=True).to_dict()["selections"][0]["root_planning"]
    assert (row["planning_eligible_on_hand"], row["inventory_deficit"]) == (-1, 1)
    assert (row["allocated_purchase_supply"], row["to_make"]) == (1, 0)
    assert extra["to_make"] == 0
    assert row["planning_available"] == extra["planning_available"] == 1


def test_inventory_balances_match_signed_tenths_across_shelf_and_receipt_boundaries():
    # Restricted, excluded and unreviewed bins have intentionally different signs.
    ignored = tuple(
        InventoryAreaQuantity("PIN", area, qty) for area, qty in (("AREA3", 40), ("AREA4", -30), ("AREA5", 20))
    )
    blocked = (
        PurchaseSupplySnapshot("other", "PIN", 5, 0, None, "OPEN", peg_demand_id="other-sale"),
        PurchaseSupplySnapshot("hold", "PIN", 5, 0, None, "HELD", held=True),
        PurchaseSupplySnapshot("blanket", "PIN", 5, 0, None, "OPEN", blanket_released=False),
        PurchaseSupplySnapshot("closed", "PIN", 5, 0, None, "CLOSED"),
    )
    sales = (
        DemandSnapshot("late", "S1", "PIN", 0.7, None),
        DemandSnapshot("early", "S2", "PIN", 0.3, "2026-01-05"),
    )
    for stores, paint, floor, ceiling, receipt, count in product(
        (-13, 0, 11), (-7, 0, 7), (0, 5), (0, 4, 20), (0, 3, 10, 25), (0, 1, 2)
    ):
        stock = stores + paint
        orders = (0, 7, 10)[count]
        required = orders + floor
        shortage = max(0, required - stock - receipt)
        receipt_used = min(receipt, max(0, required - stock))
        basis = snapshot(
            (PartSnapshot("PIN", "P", "", 10 + receipt / 10, floor / 10, ceiling / 10),),
            bins=(
                InventoryAreaQuantity("PIN", "STORES", stores / 10),
                InventoryAreaQuantity("PIN", "AREA2", paint / 10),
                *ignored,
            ),
            purchases=(PurchaseSupplySnapshot("free", "PIN", (receipt + 2) / 10, 0.2, None, "PARTIAL"), *blocked),
            sales=sales[:count],
        )
        row = plan_inventory(basis).part("PIN")
        expected = {
            "planning_eligible_on_hand": stock,
            "inventory_deficit": max(0, -stock),
            "open_purchase_supply": receipt + 100,
            "order_demand": orders,
            "shelf_demand": floor,
            "system_demand": required,
            "allocated_purchase_supply": receipt_used,
            "allocated_supply": min(required, max(0, stock)) + receipt_used,
            "to_make": shortage,
            "planning_available": max(0, stock + receipt - required),
        }
        assert {key: row[key] for key in expected} == {key: value / 10 for key, value in expected.items()}, basis
        if floor or ceiling:
            assert row["stock_targets"] == {
                "minimum": floor / 10,
                "maximum": ceiling / 10 or None,
                "shortage_to_minimum": shortage / 10,
                "replenishment_quantity": shortage / 10,
            }
        evidence = row["evidence"]
        assert len(evidence["inventory_deficits"]) == int(stock < 0)
        assert [d["demand_id"] for d in evidence["demands"] if not d.get("kind")] == [
            d.demand_id for d in reversed(sales[:count])
        ]
        allocations = evidence["allocations"]
        assert all(a["quantity"] > 0 for a in allocations)
        assert {a["supply_id"] for a in allocations} <= {"free", "supply:area:PIN:STORES", "supply:area:PIN:AREA2"}
        for supply in evidence["supply"]:
            spent = sum(Fraction(str(a["quantity"])) for a in allocations if a["supply_id"] == supply["supply_id"])
            assert Fraction(str(supply["quantity"])) - spent == Fraction(str(supply["remaining_quantity"]))


def test_receipt_pegs_and_delivery_risk_preserve_each_order_prefix():
    # A reserved receipt belongs to the undated order. The other receipt should offset
    # the earliest uncovered quantity even when it arrives late or has no delivery date.
    first = DemandSnapshot("d1", "S1", "PIN", 0.7, "2026-01-05")
    last = DemandSnapshot("d2", "S2", "PIN", 1.2, None)
    for date_due, reserved, free, stock in product(
        (None, "2026-01-01", "2026-01-05", "2026-01-06"), (0, 8, 15), (0, 4, 10), (0, 6, 20)
    ):
        basis = snapshot(
            (PartSnapshot("PIN", "A", "", (free + reserved) / 10, 0.2),),
            bins=(InventoryAreaQuantity("PIN", "STORES", stock / 10),),
            purchases=(
                PurchaseSupplySnapshot("mine", "PIN", reserved / 10, 0, None, "OPEN", peg_demand_id="d2"),
                PurchaseSupplySnapshot("free", "PIN", free / 10, 0, date_due, "ISSUED"),
            ),
            sales=(last, first),
        )
        row = plan_inventory(basis).part("PIN")
        shared = stock + free
        short_floor = max(0, 2 - shared)
        short_first = max(0, 9 - shared) - short_floor
        short_last = max(0, 12 - reserved - max(0, shared - 9))
        report = plan_production_orders(basis, ["PIN"], ["d2", "d1"]).to_dict()
        assert [s["demand_id"] for s in report["selections"]] == ["d2", "d1"]
        assert [s["root_planning"]["to_make"] for s in report["selections"]] == [short_last / 10, short_first / 10]
        assert row["to_make"] == (short_floor + short_first + short_last) / 10
        assert row["planning_available"] == max(0, shared - 9 - max(0, 12 - reserved)) / 10
        evidence = row["evidence"]
        peg = [(a["demand_id"], a["quantity"]) for a in evidence["allocations"] if a["supply_id"] == "mine"]
        assert peg == ([("d2", min(12, reserved) / 10)] if reserved else [])
        line = next(s for s in evidence["supply"] if s["supply_id"] == "free")
        warnings = {w["planning_demand_id"]: w["reason_codes"] for w in line["timing_warnings"]}
        first_risk = {
            None: "purchase_delivery_date_missing",
            "2026-01-01": "purchase_delivery_overdue",
            "2026-01-06": "purchase_delivery_after_need",
        }.get(date_due)
        assert warnings.get("d1", []) == ([first_risk] if first_risk and free else [])
        assert ("demand_need_date_missing" in warnings.get("d2", [])) == bool(free)


def test_open_inventory_lines_and_bom_windows_use_the_same_business_day():
    # A direct component sale and two separate lines for the same finished item compete.
    # The entire first kit is on the shelf. Only the second line needs material.
    parts = (
        {"PARTNO": " kit ", "PART_ASSY": "a", "ONHAND": 1},
        {"PARTNO": "PIN", "PART_ASSY": "P", "ONHAND": 0.3},
    )
    for style, start, end in product(
        ("2026010{}", "2026-01-0{}", "2026-1-{}", "1/{}/2026"), (None, 1, 2, 3), (None, 1, 2, 3)
    ):

        def encoded(day, pattern=style):
            return pattern.format(day) if day else ""

        lines = (("KIT", "pin", 0.3, "01", "", encoded(start), encoded(end)),)
        sale = {"SONO": "S", "PARTNO": " kit ", "QTYORD": 1.3, "QTYFILL": 0.3, "DATEREQ": encoded(2)}
        sales = (
            sale | {"QTYORD": 2.3, "DATEREQ": ""},
            sale,
            sale | {"SONO": "X", "PARTNO": "PIN", "QTYORD": 0.5, "DATEREQ": encoded(1)},
            sale | {"QTYFILL": 1.3},
            sale | {"QTYFILL": 1.4},
            sale | {"SONO": ""},
            sale | {"PARTNO": "MISSING"},
        )
        basis = capture(parts, lines, sales)
        assert [(d.root_part_number, d.quantity, d.need_by_date) for d in basis.demands] == [
            ("KIT", 2, None),
            ("KIT", 1, "2026-01-02"),
            ("PIN", 0.2, "2026-01-01"),
        ]
        assert len({d.demand_id for d in basis.demands}) == 3
        active = start != 3 and end != 1
        assert len(basis.bom_lines) == int(active)
        result = plan_inventory(basis)
        kit = result.part("KIT")
        assert (kit["order_demand"], kit["allocated_supply"], kit["to_make"]) == (3, 1, 2)
        assert kit["evidence"]["allocations"][0]["demand_id"] == basis.demands[1].demand_id
        pin = result.part("PIN")
        assert (pin["order_demand"], pin["allocated_supply"], pin["to_make"]) == (
            (0.8, 0.3, 0.5) if active else (0.2, 0.2, 0)
        )
        assert pin["evidence"]["allocations"][0]["demand_id"] == basis.demands[2].demand_id


def test_one_unit_selections_and_additional_work_draw_on_their_own_order_prefix():
    # Two pins per kit. The change in uncovered pins between two order prefixes
    # is the selected unit's shortage, regardless of selection entry point.
    for early, stock, incoming in product((0.5, 1, 2), (0, 1, 3), (1, 3, 9)):
        first = DemandSnapshot("early", "S1", "KIT", early, "2026-01-03")
        last = DemandSnapshot("last", "S2", "KIT", 2, "2026-01-05")
        basis = snapshot(
            (PartSnapshot("KIT", "A", "", 0), PartSnapshot("PIN", "P", "", incoming)),
            lines=(BomLineSnapshot("KIT", "PIN", 2, "1"),),
            bins=(InventoryAreaQuantity("KIT", "STORES", stock),),
            purchases=(PurchaseSupplySnapshot("receipt", "PIN", incoming, 0, "2026-01-10", "OPEN"),),
            sales=(last, first),
        )
        chosen = "early" if early >= 1 else "last"
        unit = plan_book(basis, ["KIT"]).to_dict()
        assert unit == plan_book(basis, ["KIT"], [chosen]).to_dict()
        assert unit == plan_production_orders(basis, ["KIT"], [chosen], [1]).to_dict()
        extra = plan_book(basis, ["KIT"], additional_unit=True).to_dict()
        for result, prior in ((unit, early if early < 1 else 0), (extra, early + 2)):
            selection = result["selections"][0]
            before = max(0, prior - stock)
            after = max(0, prior + 1 - stock)
            assert selection["root_planning"]["to_make"] == after - before
            assert sum(n["qty_required"] for n in selection["nodes"]) == 2 * (after - before)
            assert sum(n["to_make"] for n in selection["nodes"]) == max(0, 2 * after - incoming) - max(
                0, 2 * before - incoming
            )
        added = extra["selections"][0]
        assert added["need_by_date"] is None
        if added["nodes"]:
            receipt = next(s for s in extra["evidence"]["supply"] if s["supply_id"] == "receipt")
            assert receipt["timing_warnings"] == [
                {
                    "planning_demand_id": added["demand_id"],
                    "need_by_date": None,
                    "reason_codes": ["demand_need_date_missing"],
                }
            ]
        with pytest.raises(ValueError, match="No complete open unit"):
            plan_book(basis, ["KIT"] * (int(early) + 3))
        with pytest.raises(ValueError, match="no more than the open quantity"):
            plan_production_orders(basis, ["KIT"], ["early"], [early + 0.5])


def test_serial_release_and_native_make_or_buy_gate_every_bom_level():
    # A serial is held completely until release. A native Part that is not a
    # serial still needs the finished item, even when its reference BOM is ignored.
    for number, flag, raw, stock, nested in product(
        ("UTLN12", "ASP9", "UTLN-KIT", "KIT"), ("P", "A"), ("FAB", "PURCHASED"), (-1, 1, 3), (False, True)
    ):
        parts = (
            {"PARTNO": "ROOT", "PART_ASSY": "A"},
            {"PARTNO": number, "PART_ASSY": flag, "RAW_PARTTYPE": raw, "ONHAND": stock, "MINQTY": 1, "MAXQTY": 20},
            {"PARTNO": "PIN", "PART_ASSY": "P"},
        )
        lines = (("ROOT", number, 1, "1", "", "", ""), (number, "PIN", 0.3, "1", "", "", ""))
        ordered = "ROOT" if nested else number
        basis = capture(parts, lines, ({"SONO": "S", "PARTNO": ordered, "QTYORD": 2},))
        plan = plan_inventory(basis)
        row, pin = plan.part(number), plan.part("PIN")
        held = number in ("UTLN12", "ASP9") and flag == "P"
        expand = flag == "A" and raw == "FAB"
        shelf_make = 0 if held else max(0, 1 - stock)
        sale_make = 0 if held else max(0, 3 - stock) - shelf_make
        assert (row["shelf_demand"], row["order_demand"]) == ((0, 0) if held else (1, 2))
        assert row["to_make"] == shelf_make + sale_make
        assert row["allocated_supply"] == (0 if held else max(0, stock))
        assert pin["shelf_demand"] == (3 * shelf_make / 10 if expand else 0)
        assert pin["order_demand"] == (3 * sale_make / 10 if expand else 0)
        report = plan_production_orders(basis, [ordered], [basis.demands[0].demand_id]).to_dict()
        assert report["selections"][0]["quantity"] == 2
        items = {r["part_number"]: r for r in report["items"]}
        if flag == "A" or raw == "FAB":
            assert items[number]["qty_required"] == (0 if held else 2)
            assert items[number]["net_needed"] == (sale_make if raw == "FAB" else 0)
        else:
            assert number not in items


def test_signed_duplicate_components_match_build_local_integer_model():
    # The two PIN usages have the same item number. PIN#2 is a real part whose path
    # must not be taken by a generated duplicate. A kit removes PIN from its own
    # build only. A loose kit with no positive usage cannot give us inventory.
    parts = (
        PartSnapshot("BUILD", "A", "", 0),
        PartSnapshot("KIT", "A", "", 0),
        PartSnapshot("PIN", "A", "", 0, 0.2, 1),
        PartSnapshot("PIN#2", "P", "", 0),
        PartSnapshot("WIRE", "P", "", 0),
    )
    for orders, kit_stock, pins, removal, reverse in product(
        (1, 2), (0, 1, 2), (0, 3, 7), (0, 3, 8, 12), (False, True)
    ):
        lines = (
            BomLineSnapshot("BUILD", "PIN", 0.3, "1"),
            BomLineSnapshot("BUILD", "KIT", 1, "K/2"),
            BomLineSnapshot("BUILD", "PIN", 0.5, "1"),
            BomLineSnapshot("BUILD", "PIN#2", 0.1, "1"),
            BomLineSnapshot("KIT", "PIN", -removal / 10, ""),
            BomLineSnapshot("PIN", "WIRE", 2.5, ""),
        )
        sale = DemandSnapshot("main", "M", "BUILD", orders, "2026-01-04")
        basis = snapshot(
            parts,
            lines=lines[::-1] if reverse else lines,
            bins=(InventoryAreaQuantity("KIT", "STORES", kit_stock), InventoryAreaQuantity("PIN", "STORES", pins / 10)),
            sales=(
                sale,
                DemandSnapshot("loose", "K", "KIT", 1, None),
                DemandSnapshot("spare", "P", "PIN", 0.1, "2026-01-03"),
            ),
        )
        # All PIN amounts are in tenths. Two tenths for the shelf and one for an
        # earlier sale compete before this build. Only uncovered kits make removals.
        net = max(0, 8 * orders - removal * max(0, orders - kit_stock))
        build_short = max(0, net - max(0, pins - 3))
        floor_short = max(0, 2 - pins)
        all_short = max(0, net + 3 - pins)
        plan = plan_inventory(basis, retain_book_lines=True)
        pin, wire = plan.part("PIN"), plan.part("WIRE")
        assert (pin["order_demand"], pin["shelf_demand"], pin["to_make"]) == ((net + 1) / 10, 0.2, all_short / 10)
        assert wire["shelf_demand"] == floor_short / 4
        assert wire["order_demand"] == (all_short - floor_short) / 4
        assert wire["to_make"] == all_short / 4
        assert plan.part("PIN#2")["order_demand"] == orders / 10
        preview = inventory_material_positions(basis)
        for number in preview:
            assert preview[number]["to_make"] == plan.view["parts"][number]["to_make"]
        report = plan_production_orders(basis, ["BUILD"], ["main"]).to_dict()
        selection = report["selections"][0]
        nodes = selection["nodes"]
        assert len({n["demand_id"] for n in nodes}) == len(nodes)
        first = min(net, (5 if reverse else 3) * orders)
        positive = [n for n in nodes if n["part_number"] == "PIN" and n["qty_per"] > 0]
        assert [n["qty_required"] for n in positive] == [first / 10, (net - first) / 10]
        assert sum(Fraction(str(n["to_make"])) for n in positive) == Fraction(build_short, 10)
        parents = {tuple(n["path"]): n["demand_id"] for n in nodes}
        assert plan.occurrence_parent("main") is None
        for path, demand_id in parents.items():
            assert plan.occurrence_parent(demand_id) == (parents[path[:-1]] if len(path) > 1 else "main")
        if orders == 1:
            cached, _ = plan.book_selections([sale])
            assert cached["selections"] == [selection] == plan_book(basis, ["BUILD"], ["main"]).to_dict()["selections"]


def test_only_uncovered_assembly_cycles_fail_and_no_prior_plan_is_mutated():
    for adjustment, stock in product((0, -1), (0, 1)):
        basis = snapshot(
            (PartSnapshot("ROOT", "A", "", 0), PartSnapshot("KIT", "A", "", 0), PartSnapshot("PIN", "P", "", 0)),
            lines=(BomLineSnapshot("ROOT", "KIT", 1, ""), BomLineSnapshot("ROOT", "PIN", adjustment, "")),
            bins=(InventoryAreaQuantity("KIT", "STORES", stock),),
            sales=(DemandSnapshot("S", "S", "ROOT", 1, None),),
        )
        baseline = plan_inventory(basis, retain_book_lines=True)
        before = baseline.to_dict()
        cyclic = replace(basis, bom_lines=(*basis.bom_lines, BomLineSnapshot("KIT", "ROOT", 1, "1")))
        if stock:
            assert plan_inventory(cyclic).to_dict() == before
        else:
            with pytest.raises(ValueError, match="BOM cycle"):
                plan_inventory(cyclic)
            with pytest.raises(ValueError, match="BOM cycle"):
                plan_book(cyclic, ["ROOT"])
        assert baseline.to_dict() == before == plan_inventory(basis).to_dict()


def test_distinct_bom_paths_never_overwrite_exact_book_shortages_or_parent_links():
    # The first two paths both flatten to "1:A/1/2:PIN". A literal percent
    # sequence in the third path must stay distinct from a slash in the second.
    parents = (("A", "1/2", 1), ("A/1", "2", 2), ("A%2F1", "2", 3))
    parts = tuple(PartSnapshot(n, "A", "", 0) for n in ("ROOT", "A", "A/1", "A%2F1", "PIN"))
    sale = DemandSnapshot("S", "S", "ROOT", 1, None)
    for reverse, stock in product((False, True), (0, 1)):
        rows = parents[::-1] if reverse else parents
        lines = tuple(BomLineSnapshot("ROOT", parent, 1, "1") for parent, _, _ in rows)
        lines += tuple(BomLineSnapshot(parent, "PIN", per, item) for parent, item, per in rows)
        basis = snapshot(parts, lines=lines, bins=(InventoryAreaQuantity("PIN", "STORES", stock),), sales=(sale,))
        plan = plan_inventory(basis, retain_book_lines=True)
        cached, exact = plan.book_selections([sale])
        fresh = plan_book(basis, ["ROOT"])
        assert exact == fresh.exact_shortages()
        assert cached["selections"] == fresh.to_dict()["selections"]
        nodes = cached["selections"][0]["nodes"]
        assert len(exact) == len(nodes) == 6
        for index, (parent, item, per) in enumerate(rows):
            branch, leaf = nodes[2 * index : 2 * index + 2]
            assert leaf["path"] == [f"1:{parent}", f"{item}:PIN"]
            assert plan.occurrence_parent(leaf["demand_id"]) == branch["demand_id"]
            assert exact[leaf["demand_id"]] == per - (stock if index == 0 else 0)
        assert sum(q for key, q in exact.items() if plan.occurrence_parent(key) != "S") == 6 - stock


def test_one_deficit_plus_a_fraction_on_the_same_bom_line_crosses_a_pack_boundary():
    # A source quantity of 0.01 at eight levels adds 10^-16 to one unit of
    # deficit. The displayed total can round to 1, but one unit cannot cover it.
    parts = tuple(PartSnapshot(str(i), "A", "", 0) for i in range(8)) + (PartSnapshot("8", "P", "", 0),)
    terms = PartOrderTerms.from_source("8", {"UNIT": "EA", "POUNIT": "EA", "ORDMULT": 1}, set())
    for usage in (0, 0.01):
        basis = snapshot(
            parts,
            lines=tuple(BomLineSnapshot(str(i), str(i + 1), 0.01 if i else usage, "") for i in range(8)),
            bins=(InventoryAreaQuantity("8", "STORES", -1),),
            sales=(DemandSnapshot("S", "S", "0", 1, None),),
        )
        plan = plan_inventory(basis)
        # The ordinary JSON responses keep their established numeric shape.
        assert json.loads(json.dumps(plan.to_dict()))["parts"]["8"]["to_make"] == 1
        for row in (plan.view["parts"]["8"], inventory_material_positions(basis)["8"]):
            sized = purchase_sizing(row, terms, sourcing=basis.sourcing["8"])
            assert sized["purchase_quantity"] == (2 if usage else 1)


def test_purchase_sizing_picks_the_first_legal_pack_after_all_demand_is_netted():
    sales = (DemandSnapshot("first", "S1", "PIN", 0.7, None), DemandSnapshot("last", "S2", "PIN", 1.3, None))
    for stock, ceiling in product((-20, 0, 10, 39, 40, 41, 80), (4, 8)):
        basis = snapshot(
            (PartSnapshot("PIN", "P", "", 0, 2, ceiling),),
            bins=(InventoryAreaQuantity("PIN", "STORES", stock / 10),),
            sales=sales,
        )
        row = plan_inventory(basis).view["parts"]["PIN"]
        method = basis.sourcing["PIN"]
        assert method == "buy"
        short = max(0, 40 - stock)
        for unit, size, standard, multiple in product(("EA", "PKG"), (2, 3, 5), (0, 7), (False, True)):
            source = {
                "UNIT": unit,
                "POUNIT": "PKG",
                "PORATIO": size,
                "ORDQTY": standard,
                "ORDMULT": 2 * size if multiple else 0,
            }
            terms = PartOrderTerms.from_source("PIN", source, {"PKG"})
            result = purchase_sizing(row, terms, sourcing=method)
            # Enumerate counts instead of dividing by the pack and rounding up.
            # An explicit stock multiple takes precedence over the standard quantity.
            packs = next(
                n
                for n in range(10)
                if n * size * 10 >= short and (n % 2 == 0 if multiple else not short or n * size >= standard)
            )
            excess = max(0, stock - 20 + packs * size * 10 - ceiling * 10) if packs else 0
            assert result["status"] == ("sized" if short else "no_shortage")
            assert result["purchase_quantity"] == packs
            assert result["rounded_stock_quantity"] == packs * size
            assert result.get("above_maximum_stock", 0) == excess / 10
            assert row["to_make"] == short / 10
            if short:
                conflict = PartOrderTerms.from_source("PIN", source, {"EA", "PKG"})
                blocked = purchase_sizing(row, conflict, sourcing=method)
                assert (blocked["status"], blocked["purchase_quantity"]) == ("review_units", None)
                assert purchase_sizing(row, None, sourcing=method)["status"] == "unknown_pack"


def test_purchased_reference_bom_and_in_house_decals_match_fresh_policy_replays():
    parts = (
        {"PARTNO": "ROOT", "PART_ASSY": "A"},
        {"PARTNO": "OPTION", "PART_ASSY": "A", "RAW_PARTTYPE": "PURCHASED"},
        {"PARTNO": "DECAL", "PART_ASSY": "P", "RAW_PARTTYPE": "DECAL", "ONHAND": 1, "MINQTY": 1, "MAXQTY": 8},
        {"PARTNO": "BOUGHT", "PART_ASSY": "P"},
        {"PARTNO": "PAD", "PART_ASSY": "P", "ONHAND": -0.1},
    )
    lines = (
        ("ROOT", "DECAL", 2, "01", "", "", ""),
        ("ROOT", "OPTION", 1, "02", "", "", ""),
        ("ROOT", "BOUGHT", 1, "03", "", "", ""),
        ("OPTION", "DECAL", -1, "1", "", "", ""),
        ("OPTION", "PAD", 3, "2", "", "", ""),
        ("DECAL", "PAD", 100, "1", "", "", ""),
        ("BOUGHT", "PAD", 200, "1", "", "", ""),
    )
    sales = ({"SONO": "S", "PARTNO": "ROOT", "QTYORD": 1},)
    types = (
        {"name": "DECAL", "sourcing": "make"},
        {"name": "SHOP", "sourcing": "make"},
        {"name": "VENDOR", "sourcing": "buy"},
    )
    terms = PartOrderTerms.from_source("DECAL", {"UNIT": "EA", "POUNIT": "EA", "ORDQTY": 200}, set())
    first = capture(parts, lines, sales, PlanningConfiguration({}, types, ()))
    basis = first
    plan = plan_inventory(first, retain_book_lines=True)
    transitions = ((False, False), (True, False), (True, True), (False, True), (False, False))
    for supplied_option, bought_decal in transitions:
        assignments = {}
        if supplied_option:
            assignments["OPTION"] = {"ticket_type": "SHOP"}
        if bought_decal:
            assignments["DECAL"] = {"ticket_type": "VENDOR"}
        policy = PlanningConfiguration(assignments, types, ())
        earlier, frozen = plan, plan.to_dict()
        basis, plan, _ = reconfigure_inventory(basis, plan, policy)
        fresh = capture(parts, lines, sales, policy)
        assert basis.sourcing == fresh.sourcing
        assert plan.to_dict() == plan_inventory(fresh).to_dict()
        assert earlier.to_dict() == frozen
        assert basis.sourcing["BOUGHT"] == "buy"
        assert basis.sourcing["OPTION"] == ("make" if supplied_option else "buy")
        assert basis.sourcing["DECAL"] == ("buy" if bought_decal else "make")
        assert plan.part("PAD")["to_make"] == (3.1 if supplied_option else 0.1)
        row = plan.view["parts"]["DECAL"]
        assert row["to_make"] == (1 if supplied_option else 2)
        advice = purchase_sizing(row, terms, sourcing=basis.sourcing["DECAL"])
        if bought_decal:
            assert (advice["status"], advice["purchase_quantity"]) == ("sized", 200)
        else:
            assert (advice["status"], advice["stock_unit"]) == ("make_in_house", "EA")
            assert advice["purchase_quantity"] is advice["standard_order_stock"] is advice["purchase_unit"] is None
        cached, _ = plan.book_selections(basis.demands)
        assert cached["selections"] == plan_book(fresh, ["ROOT"]).to_dict()["selections"]
        if basis.snapshot_id != first.snapshot_id:
            with pytest.raises(ValueError, match="matching pinned"):
                reconfigure_inventory(first, plan, policy)
    assert basis.snapshot_id == first.snapshot_id
