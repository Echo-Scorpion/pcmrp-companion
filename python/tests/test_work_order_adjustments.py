"""Work Order review, retained inputs, and printed totals for signed option BOMs."""

import json

import pytest
from pypdf import PdfReader

from book_builder.document_preparation import prepared_json_value, prepared_node, restored_node
from book_builder.pdf_generator import generate_standalone_work_order
from book_builder.production_work_orders import capture_individual_inputs
from book_builder.service.individual_results import CapturedIndividualNode
from book_builder.service.work_order_components import WorkOrderComponents
from tests.book_preparation import render_reviewed_book
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


def add_kit(tables, parent):
    tables["PARTMAST"].append({"PARTNO": "LANG-KIT", "DESCRIPT": "OPTION KIT", "PART_ASSY": "A"})
    tables["BOM"].extend(
        [
            {"BOMNO": parent, "PARTNO": "LANG-KIT", "QTYPER": 1, "ITEMNO": "003"},
            {"BOMNO": "LANG-KIT", "PARTNO": "BUY-BOLT", "QTYPER": -0.75, "ITEMNO": "001"},
            {
                "BOMNO": "LANG-KIT",
                "PARTNO": "BUY-BOLT",
                "QTYPER": -20,
                "ITEMNO": "002",
                "EFFENDDTE": "2000-01-01",
            },
        ]
    )


def test_manual_cross_branch_adjustment_reaches_component_page_and_retained_pdf(
    planning_handler,  # noqa: F811
    tmp_path,
):
    handler = planning_handler
    tables = handler.reader._tables
    add_kit(tables, "ASSY-FRAME")
    tables["BOM"].append({"BOMNO": "ASSY-SINGLE", "PARTNO": "BUY-BOLT", "QTYPER": 1, "ITEMNO": "001"})
    handler.handle_request("refresh_data", {})
    planning = handler._production_planning
    with planning.operation():
        orders = [{"part_number": "ASSY-FRAME", "qty": 3}, {"part_number": "ASSY-SINGLE", "qty": 4}]
        ((_, _, frame), (_, _, other)), skipped = capture_individual_inputs(handler.snap_reader, planning, orders)
        preview = WorkOrderComponents(handler.snap_reader, planning).page({"part_number": "ASSY-FRAME", "offset": 0})
    assert skipped == []
    assert (preview["rows"][0]["qty_per"], preview["rows"][0]["qty_required"]) == (2, 1.25)
    assert (frame.qty_required, other.qty_required) == (3, 4)
    assert (frame.children[0].qty_required, other.children[0].qty_required) == (1.25, 1)
    assert [(n.qty_per, n.qty_required) for n in frame.children[1].children] == [(-0.75, 0)]
    captured = json.loads(json.dumps(prepared_node(frame), default=prepared_json_value))
    CapturedIndividualNode.model_validate_json(json.dumps(captured))
    assert "work_order_total" not in captured["children"][1]
    assert "work_order_total" not in prepared_node(other.children[0])
    current = restored_node(captured)
    page = PdfReader(generate_standalone_work_order(current, 3, str(tmp_path / "current"))).pages[0]
    assert "2.00\n3.75\n" in page.extract_text()

    # A pre-adjustment preparation has only the original unit quantities.
    captured["children"][0].pop("work_order_total")
    captured["children"][0]["qty_required"] = 2
    captured["children"][1]["children"][0]["qty_required"] = -0.75
    legacy = CapturedIndividualNode.model_validate_json(json.dumps(captured))
    assert legacy.children[0].work_order_total is None
    page = PdfReader(generate_standalone_work_order(restored_node(captured), 3, str(tmp_path / "old"))).pages[0]
    assert "2.00\n6.00\n" in page.extract_text()


@pytest.mark.parametrize("forced", [False, True], ids=["planned", "forced-from-stock"])
def test_book_work_order_prints_adjusted_pull_for_its_actual_build_quantity(
    planning_handler,  # noqa: F811
    forced,
):
    handler = planning_handler
    tables = handler.reader._tables
    add_kit(tables, "ASSY-FRAME" if forced else "UTLN1000")
    if forced:
        next(part for part in tables["PARTMAST"] if part["PARTNO"] == "ASSY-FRAME")["ONHAND"] = 100
    handler.handle_request("refresh_data", {})
    params = {"aerials": ["UTLN1000"], "sections": {"checklist": False}, "delivery_mode": "print"}
    if forced:
        params["forced_work_order_part_numbers"] = ["ASSY-FRAME"]
    result = render_reviewed_book(handler._get_production_documents(), params)
    frame = next(group for group in result["print_jobs"] if "wo_ASSY-FRAME" in group["section_names"])
    page = PdfReader(frame["output_path"]).pages[0].extract_text()
    # The selected aerial needs three frames. Two stocked frames leave one real
    # build, needing 2 - 0.75 bolts. Forcing three frames needs 3 * (2 - 0.75).
    assert f"2.00\n{'3.75' if forced else '1.25'}\n" in page
