"""A Report's inspection explains the captured allocations without changing the plan."""

from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    PurchaseSupplySnapshot,
    plan_production_orders,
)


def plan(*, stock=(), lines=(), purchases=()):
    snapshot = PlanningSnapshot(
        "selection-test",
        "2026-12-24",
        InventoryAreaPolicy(
            "test", (InventoryAreaRule("STORES", "AVAILABLE"), InventoryAreaRule("AREA2", "RESTRICTED"))
        ),
        (
            PartSnapshot("BUILD", "A", "Aerial", 0),
            PartSnapshot("BRACKET", "A", "Bracket", 0),
            PartSnapshot("CLIP", "P", "Clip", 0),
            PartSnapshot("PIN", "P", "Pin", 0),
        ),
        (BomLineSnapshot("BUILD", "BRACKET", 1, "1"), *lines),
        tuple(InventoryAreaQuantity(part, area, qty) for part, area, qty in stock),
        purchases,
        (
            DemandSnapshot("prior", "OTHER", "BUILD", 1, "2026-12-23"),
            DemandSnapshot("first", "SO1", "BUILD", 4, "2026-12-27"),
            DemandSnapshot("second", "SO2", "BUILD", 2, "2026-12-28"),
        ),
    )
    return plan_production_orders(snapshot, ["BUILD"], ["first", "second"]).to_dict()


def test_selected_orders_explain_six_without_identifying_competing_orders():
    from book_builder.service.report_allocation import explain_rows

    captured = plan(stock=(("BRACKET", "STORES", 1),))
    details = explain_rows(captured, captured["items"], ["SO1", "SO2"])["BRACKET"]
    assert [(row.sales_order, row.required, row.to_make) for row in details.contributions] == [
        ("SO1", "4", "4"),
        ("SO2", "2", "2"),
    ]
    assert (details.unassigned_required, details.unassigned_to_make) == ("0", "0")
    assert details.allocated_elsewhere == "1"
    assert "OTHER" not in details.model_dump_json()


def test_four_starts_use_only_allocated_stock_and_keep_a_later_receipt_separate():
    from book_builder.service.report_allocation import explain_rows

    captured = plan(
        stock=(("CLIP", "STORES", 10), ("CLIP", "AREA2", 45)),
        lines=(BomLineSnapshot("BRACKET", "CLIP", 2, "1"),),
        purchases=(PurchaseSupplySnapshot("pcmrp-po-line:PO7:2", "CLIP", 8, 4, "2026-12-30", "ISSUED"),),
    )
    details = explain_rows(captured, captured["items"], ["SO1", "SO2"])["BRACKET"]
    assert details.material_starts == "4"
    (clip,) = details.materials
    assert (clip.part_number, clip.required, clip.on_hand, clip.supports, clip.limiting) == (
        "CLIP", "12", "8", "4", True
    )
    (receipt,) = clip.receipts
    assert (receipt.supply_id, receipt.quantity, receipt.available_date, receipt.timing) == (
        "pcmrp-po-line:PO7:2", "4", "2026-12-30", "after_need"
    )


def test_signed_repeated_lines_are_settled_before_material_limits_and_ties_are_kept():
    from book_builder.service.report_allocation import explain_rows

    captured = plan(
        stock=(("CLIP", "STORES", 8), ("PIN", "STORES", 4)),
        lines=(
            BomLineSnapshot("BRACKET", "CLIP", 1.5, "1"),
            BomLineSnapshot("BRACKET", "CLIP", 1, "2"),
            BomLineSnapshot("BRACKET", "CLIP", -0.5, "3"),
            BomLineSnapshot("BRACKET", "PIN", 1, "4"),
        ),
    )
    details = explain_rows(captured, captured["items"], ["SO1"])["BRACKET"]
    assert details.unassigned_required == details.unassigned_to_make == "2"
    assert details.material_starts == "3"
    assert [(row.part_number, row.required, row.on_hand, row.limiting) for row in details.materials] == [
        ("CLIP", "12", "6", True),
        ("PIN", "6", "3", True),
    ]


def test_held_supply_deficit_repair_and_prior_demand_cannot_start_work():
    from book_builder.service.report_allocation import explain_rows

    captured = plan(
        stock=(("CLIP", "STORES", -2),),
        lines=(BomLineSnapshot("BRACKET", "CLIP", 1, "1"),),
        purchases=(
            PurchaseSupplySnapshot("HELD", "CLIP", 15, 0, "2026-12-23", "OPEN", held=True),
            PurchaseSupplySnapshot("DUE", "CLIP", 5, 0, None, "OPEN"),
        ),
    )
    details = explain_rows(captured, captured["items"], [])["BRACKET"]
    assert not details.contributions and details.unassigned_required == "6"
    assert details.material_starts == "0"
    (clip,) = details.materials
    assert [(entry.supply_id, entry.quantity, entry.timing) for entry in clip.receipts] == [
        ("DUE", "2", "undated")
    ]


def test_fractional_requirements_are_not_rounded_or_reassigned_to_another_build():
    from book_builder.service.report_allocation import explain_rows

    captured = plan(
        stock=(("BRACKET", "STORES", 1.1),),
        lines=(BomLineSnapshot("BRACKET", "CLIP", 0.1, "1"),),
    )
    details = explain_rows(captured, captured["items"], ["SO1", "SO2"])["BRACKET"]
    assert [row.to_make for row in details.contributions] == ["3.9", "2"]
    assert details.materials[0].required == "0.59"
    assert details.material_starts == "0"
