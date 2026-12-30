"""Independent cross-consumer regressions discovered by the pre-build-out audit."""

from dataclasses import replace

import pytest
from pypdf import PdfReader

from book_builder.book_assembler import BookAssembler
from book_builder.pdf_generator import generate_work_order
from book_builder.production_book_rendering import _compress_serial
from book_builder.production_documents import ProductionDocuments
from pcmrp.models import AerialInfo, BomNode, TicketType, bom_path_segments
from pcmrp.production_planning import plan_book
from tests.test_production_planning_baseline import planning_handler as _planning_handler

planning_handler = _planning_handler


def _assembly(quantity: float, *, net_needed: float | None = None) -> BomNode:
    return BomNode(
        part_number="ASSY-FRAME",
        description="Synthetic frame",
        model_no="",
        rev_level="A",
        level=0,
        qty_per=quantity,
        qty_required=quantity,
        on_hand=0,
        effective_available=0,
        part_assy="A",
        locate="WELD",
        uom="EA",
        item_number="001",
        refdesmemo="",
        net_needed=quantity if net_needed is None else net_needed,
        ticket_type=TicketType.WELD,
    )


def test_repeated_bom_item_numbers_keep_occurrence_quantities_in_book(planning_handler):
    handler = planning_handler
    tables = handler.reader._tables
    tables["SALES"] = [row for row in tables["SALES"] if row["SONO"] == "S1000"]
    for part in tables["PARTMAST"]:
        if part["PARTNO"] == "ASSY-FRAME":
            part.update(ONHAND=1, AREA2QTY=0)
    original = next(row for row in tables["BOM"] if row["BOMNO"] == "UTLN1000")
    tables["BOM"] = [
        {**original, "QTYPER": 1},
        {**original, "QTYPER": 2},
        *(row for row in tables["BOM"] if row["BOMNO"] == "ASSY-FRAME"),
    ]
    handler.handle_request("refresh_data", {})

    trees = handler.handle_request("explode_bom", {"sales_order": ["S1000"]})
    # One stocked frame covers the first occurrence; only the second needs make.
    assert [node["qty_required"] for node in trees[0]] == [1, 2]
    assert [node["net_needed"] for node in trees[0]] == [0, 2]
    assert [node["children"][0]["qty_required"] for node in trees[0]] == [0, 4]

    snapshot = handler._capture_production_planning_snapshot()
    plan = plan_book(snapshot, ["UTLN1000"], [snapshot.demands[0].demand_id]).to_dict()
    demands = plan["evidence"]["demands"]
    assert len({row["demand_id"] for row in demands}) == len(demands)
    assert plan["items"][0]["qty_required"] == 3
    assert plan["items"][0]["net_needed"] == 2


@pytest.mark.parametrize("quantity, occurrences, expected", [(0.001, 3, 1), (0.1, 30, 3)])
def test_positive_fractional_make_demand_is_not_rounded_away(quantity, occurrences, expected):
    handler = ProductionDocuments.__new__(ProductionDocuments)
    # Three thousandths still require a positive whole Work Order quantity.
    assert handler._collect_make_requirements([_assembly(quantity) for _ in range(occurrences)]) == {
        "ASSY-FRAME": expected
    }


def test_exact_nested_requirement_survives_the_book_to_queue_boundary(planning_handler):
    tables = planning_handler.reader._tables
    template = tables["PARTMAST"][0]
    parts = ["UTLN1000", "LEVEL1", "LEVEL2", "LEVEL3", "LEAF"]
    tables["PARTMAST"] = [
        {
            **template,
            "PARTNO": part,
            "PART_ASSY": "A",
            "PARTTYPE": "WELD",
            "LOCATE": "SHOP",
            "ONHAND": -0.00000002 if part == "LEAF" else 0,
            "AREA2QTY": 0,
        }
        for part in parts
    ]
    tables["BOM"] = [
        {"BOMNO": parent, "PARTNO": child, "QTYPER": quantity, "ITEMNO": "001"}
        for parent, child, quantity in zip(parts[:-1], parts[1:], [0.9999, 0.9999, 1.0001, 1.0001], strict=True)
    ]
    tables["SALES"] = []
    planning_handler.handle_request("refresh_data", {})
    _, trees = planning_handler._plan_book_unit_trees([{"part_number": "UTLN1000"}])
    # Exact fractional oracle: product plus the existing deficit exceeds one.
    from fractions import Fraction

    exact = Fraction(9999, 10000) ** 2 * Fraction(10001, 10000) ** 2 + Fraction(2, 100000000)
    assert exact > 1
    assert planning_handler._get_production_documents()._collect_make_requirements(trees[0])["LEAF"] == 2


@pytest.mark.parametrize(
    "lines",
    [
        [("001", "ASSY"), ("001", "ASSY"), ("001", "ASSY#2"), ("001", "ASSY")],
        [("", "ASSY"), ("1", "ASSY"), ("", "ASSY")],
        [("001", "assy"), ("001", "ASSY")],
    ],
)
def test_bom_occurrence_ids_are_unique_and_stable(lines):
    segments = bom_path_segments(lines)
    assert len(set(segments)) == len(lines)
    assert bom_path_segments(lines) == segments


def test_missing_bom_part_does_not_shift_blank_item_identity(planning_handler):
    tables = planning_handler.reader._tables
    tables["SALES"] = [row for row in tables["SALES"] if row["SONO"] == "S1000"]
    original = next(row for row in tables["BOM"] if row["BOMNO"] == "UTLN1000")
    tables["BOM"] = [
        {**original, "ITEMNO": "", "PARTNO": "MISSING", "QTYPER": 1},
        {**original, "ITEMNO": "", "QTYPER": 3},
    ]
    planning_handler.handle_request("refresh_data", {})
    trees = planning_handler.handle_request("explode_bom", {"sales_order": ["S1000"]})
    assert len(trees[0]) == 1
    assert trees[0][0]["qty_required"] == 3
    assert trees[0][0]["net_needed"] == 1


def test_repeated_individual_packets_keep_distinct_files_and_quantities(planning_handler):
    items = [{"part_number": "ASSY-FRAME", "qty": 2}, {"part_number": "ASSY-FRAME", "qty": 3}]
    checked = planning_handler.handle_request("preflight_check", {"items": items})
    result = planning_handler.handle_request(
        "deliver_individual_work_orders",
        {
            "items": items,
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
            "delivery_mode": "pdf",
            "idempotency_key": "audit-distinct-packet-quantities",
        },
    )
    assert [packet["qty"] for packet in result["packets"]] == [2, 3]
    assert len({packet["output_path"] for packet in result["packets"]}) == 2
    pages = PdfReader(result["merged_path"]).pages
    quantities = []
    for page in pages:
        lines = page.extract_text().splitlines()
        quantities.append(int(lines[lines.index("Date") + 2]))
    assert quantities == [2, 3]


def test_forced_stocked_work_order_scales_components_to_printed_quantity(tmp_path):
    assembly = _assembly(3, net_needed=0)
    assembly.children = [
        replace(
            _assembly(0),
            part_number="BUY-BOLT",
            description="Synthetic bolt",
            part_assy="P",
            ticket_type=TicketType.PURCHASED,
            qty_per=2,
        )
    ]
    aerial = AerialInfo("UTLN0001", "Synthetic unit", "S1", "", "", "Synthetic", "UTLN")
    path = generate_work_order(assembly, aerial, str(tmp_path))
    text = PdfReader(path).pages[0].extract_text()
    # Stock suppressed canonical child demand, but the forced packet makes three.
    assert "6.00" in text


def test_work_order_header_preserves_canonical_fractional_quantity(tmp_path):
    assembly = _assembly(1.5)
    assembly.children = [replace(_assembly(3), part_number="BOLT", part_assy="P", qty_per=2)]
    aerial = AerialInfo("UTLN0001", "Synthetic unit", "S1", "", "", "Synthetic", "UTLN")
    path = generate_work_order(assembly, aerial, str(tmp_path))
    lines = PdfReader(path).pages[0].extract_text().splitlines()
    assert lines[lines.index("Aerial") + 2] == "1.5"
    assert "3.00" in lines


@pytest.mark.parametrize("section", ["expanded_boms", "shipout"])
def test_repeated_book_boms_keep_each_occurrence_document(tmp_path, section):
    nodes = [_assembly(2), _assembly(3)]
    for node in nodes:
        node.children = [
            replace(
                _assembly(node.qty_required * 2),
                part_number="BOLT",
                part_assy="P",
                qty_per=2,
                description=f"Synthetic occurrence {node.qty_required}",
            )
        ]
    assembler = BookAssembler(str(tmp_path))
    aerial = AerialInfo("UTLN0001", "Synthetic unit", "S1", "", "", "Synthetic", "UTLN")
    sections = dict.fromkeys(
        ["cover", "shortage", "shipout", "checklist", "top_level_bom", "expanded_boms", "bom_comments"], False
    )
    sections[section] = True
    generated, _, _ = assembler.generate_sections(
        nodes, [aerial], sections=sections, work_order_types=[], shipout_types=["WELD"]
    )
    bom_paths = [entry["path"] for entry in generated if "bom_" in entry["name"]]
    assert len(bom_paths) == 2
    assert len(set(bom_paths)) == 2
    assert PdfReader(bom_paths[0]).pages[0].extract_text() != PdfReader(bom_paths[1]).pages[0].extract_text()


def test_book_folder_serial_range_is_independent_of_selection_order():
    assert _compress_serial(["UTLN34046", "UTLN34044", "UTLN34045"]) == "UTLN34044-6"


def test_reverse_bom_usage_counts_every_path_and_root(planning_handler):
    tables = planning_handler.reader._tables
    original = next(row for row in tables["BOM"] if row["BOMNO"] == "UTLN1000")
    tables["PARTMAST"].append({**tables["PARTMAST"][0], "PARTNO": "UTLN9999", "DESCRIPT": "Second unit"})
    tables["BOM"].extend(
        [
            {**original, "QTYPER": 2},
            {**original, "BOMNO": "UTLN9999", "QTYPER": 4},
        ]
    )
    planning_handler.handle_request("refresh_data", {})
    usages = planning_handler.handle_request("get_aerials_using_part", {"part_number": "BUY-BOLT"})
    # The fixture also contains an unchanged UTLN2000 -> frame quantity of one.
    assert {row["aerial_id"]: row["qty_required"] for row in usages} == {"UTLN1000": 10, "UTLN2000": 2, "UTLN9999": 8}


def test_reverse_bom_cycle_is_reported_instead_of_empty_usage(planning_handler):
    tables = planning_handler.reader._tables
    original = next(row for row in tables["BOM"] if row["BOMNO"] == "ASSY-FRAME")
    tables["BOM"].append({**original, "PARTNO": "ASSY-FRAME"})
    planning_handler.handle_request("refresh_data", {})
    with pytest.raises(ValueError, match="BOM cycle"):
        planning_handler.handle_request("get_aerials_using_part", {"part_number": "BUY-BOLT"})


@pytest.mark.parametrize("quantity", [0, -2, 1.5, True])
def test_individual_work_order_rejects_invalid_whole_quantity(planning_handler, quantity):
    result = planning_handler.handle_request(
        "deliver_individual_work_orders",
        {
            "items": [{"part_number": "ASSY-FRAME", "qty": quantity}],
            "delivery_mode": "pdf",
            "idempotency_key": "audit-invalid-quantity",
        },
    )
    assert result["status"] == "failed"
    assert "positive whole number" in result["message"]


def test_individual_work_order_reports_bom_cycle(planning_handler):
    tables = planning_handler.reader._tables
    original = next(row for row in tables["BOM"] if row["BOMNO"] == "ASSY-FRAME")
    tables["BOM"].append({**original, "PARTNO": "ASSY-FRAME"})
    planning_handler.handle_request("refresh_data", {})
    result = planning_handler.handle_request(
        "deliver_individual_work_orders",
        {
            "items": [{"part_number": "ASSY-FRAME", "qty": 1}],
            "delivery_mode": "pdf",
            "idempotency_key": "audit-bom-cycle",
        },
    )
    assert result["status"] == "failed"
    assert "BOM cycle" in result["message"]


@pytest.mark.parametrize(
    "has_print, filename, expected", [(False, "ASSY-FRAME.pdf", False), (True, "CUSTOM.pdf", True)]
)
def test_manual_work_order_uses_the_same_drawing_overrides_as_book(
    planning_handler, tmp_path, has_print, filename, expected
):
    from pypdf import PdfWriter

    drawings = tmp_path / "drawings"
    drawings.mkdir()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.write(drawings / filename)
    planning_handler.db.set_override("ASSY-FRAME", has_print=has_print, print_file=filename)
    result = planning_handler.handle_request(
        "deliver_individual_work_orders",
        {
            "idempotency_key": "audit-drawing-overrides",
            "delivery_mode": "pdf",
            "items": [{"part_number": "ASSY-FRAME", "qty": 1}],
            "output_path": str(tmp_path / "output"),
            "drawings_path": str(drawings),
        },
    )
    assert result["packets"][0]["has_drawing"] is expected


def test_deficit_quantity_reaches_inventory_book_report_and_pdf(planning_handler, tmp_path):
    tables = planning_handler.reader._tables
    tables["SALES"] = [row for row in tables["SALES"] if row["SONO"] == "S1000"]
    for row in tables["PARTMAST"]:
        if row["PARTNO"] == "ASSY-FRAME":
            row.update(ONHAND=-2, AREA2QTY=0)
    planning_handler.handle_request("refresh_data", {})
    inventory = planning_handler.handle_request("get_inventory_part_planning", {"part_number": "ASSY-FRAME"})
    assert (inventory["system_demand"], inventory["inventory_deficit"], inventory["net_needed"]) == (3, 2, 5)
    report = planning_handler.handle_request("get_production_orders_data", {"sales_order": ["S1000"]})
    frame = next(row for row in report["items"] if row["part_number"] == "ASSY-FRAME")
    assert frame["net_needed"] == 5
    units = planning_handler._resolve_book_units({"sales_order": ["S1000"]})
    _, trees = planning_handler._plan_book_unit_trees(units)
    assembly = next(node for node in trees[0] if node.part_number == "ASSY-FRAME")
    assert assembly.net_needed == 5
    assert assembly.children[0].qty_required == 10
    aerial = AerialInfo("UTLN1000", "Synthetic unit", "S1000", "", "", "Synthetic", "UTLN")
    lines = PdfReader(generate_work_order(assembly, aerial, str(tmp_path))).pages[0].extract_text().splitlines()
    assert lines[lines.index("Aerial") + 2] == "5"
    assert "10.00" in lines
