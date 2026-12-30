"""PDF composition preservation through the Documents prepare/render seam."""

import os
from contextlib import nullcontext
from datetime import datetime
from types import MappingProxyType, SimpleNamespace
from unittest.mock import MagicMock, patch

from pypdf import PdfReader, PdfWriter

from pcmrp.models import BomNode
from pcmrp.planning_inputs import PlanningConfiguration
from pcmrp.sourcing import resolve_supply_methods


def _write_dummy_pdf(path):
    """Create a minimal valid PDF for testing."""
    w = PdfWriter()
    w.add_blank_page(width=200, height=200)
    with open(path, "wb") as f:
        w.write(f)


def _make_part_data(part_number="TEST-ASM", descript="Test Assembly"):
    """Create a mock part master dict matching snapshot schema."""
    return {
        "DESCRIPT": descript,
        "MODEL_NO": "",
        "MODELNO": "",
        "REV_LEVEL": "A",
        "REVLEVEL": "A",
        "ONHAND": 0,
        "PART_ASSY": "A",
        "LOCATE": "SHOP",
        "UOM": "EA",
    }


def _make_handler(tmp_path, part_data=None):
    """Create a minimal JsonRpcHandler with mocked internals."""
    from book_builder.main import IPCHandler
    from book_builder.production_catalog import ProductionCatalog

    handler = IPCHandler.__new__(IPCHandler)
    handler._pcmrp_snapshot = SimpleNamespace(source=MagicMock(), reader=MagicMock(), read=nullcontext, offline=False)
    handler._pcmrp_snapshot.reader.is_stale.return_value = False
    handler.db = MagicMock()
    handler.db.get_config = MagicMock(return_value="")
    handler.db.db_path = str(tmp_path / "overrides.db")
    handler.db.list_part_types = MagicMock(return_value=[])
    # These tests isolate PDF composition; real operation capture is covered by
    # the document-owner and consistent-input integration fixtures.
    if part_data is None:
        part_data = {"TEST-ASM": _make_part_data()}
    captured = SimpleNamespace(
        configuration=PlanningConfiguration(MappingProxyType({}), (), ()),
        sourcing=resolve_supply_methods(part_data, (), None),
        source_time=datetime.now().isoformat(),
        snapshot_id="composition-fixture",
        as_of_date=datetime.now().date().isoformat(),
        policy=SimpleNamespace(version="composition-fixture"),
    )
    handler._production_planning = SimpleNamespace(operation=lambda: nullcontext(captured), capture=lambda: captured)
    handler._production_catalog = ProductionCatalog(
        snapshot=handler._pcmrp_snapshot,
        planning=handler._production_planning,
        db=handler.db,
        resolve_data_subdir=lambda _name: str(tmp_path),
    )

    # Stub the helper methods
    handler._resolve_output_dir = MagicMock(return_value=str(tmp_path))
    handler._make_run_dir = MagicMock(return_value=str(tmp_path))
    handler._require_reader = MagicMock()
    handler.reader.build_indexes = MagicMock()

    # Mock get_part to return proper part data (on both readers)
    handler.reader.get_part = MagicMock(side_effect=part_data.get)
    handler.snap_reader.get_part = MagicMock(side_effect=part_data.get)

    return handler


def _confirmed_packet(handler, params):
    documents = handler._get_production_documents()
    prepared = documents.prepare_individual_work_orders(params, "composition-fixture")
    return documents.render_prepared_work_orders(
        prepared["resource"],
        {**params, "preparation_id": "composition-fixture", "accepted_warning_ids": prepared["view"]["warning_ids"]},
    )


def _make_mock_node(part_number="TEST-ASM"):
    """Create a minimal BomNode for testing."""
    return BomNode(
        part_number=part_number,
        description="Test Assembly",
        model_no="",
        rev_level="A",
        level=0,
        qty_per=1,
        qty_required=2,
        on_hand=0,
        on_order=0,
        effective_available=0,
        part_assy="A",
        locate="SHOP",
        uom="EA",
        item_number="0001",
        refdesmemo="",
        net_needed=2,
        ticket_type="ASSEMBLY",
        is_override=False,
        avail=0,
        system_demand=0,
        override_notes="",
        override_has_print=None,
        override_print_file="",
        comment="",
        children=[],
    )


def test_generate_work_order_packet_basic(tmp_path):
    """Handler produces a single packet for one item, no drawing."""
    handler = _make_handler(tmp_path)
    mock_node = _make_mock_node()

    wo_path = str(tmp_path / "WO_TEST-ASM.pdf")
    _write_dummy_pdf(wo_path)

    with (
        patch("book_builder.bom_exploder.BomExploder") as MockExploder,
        patch("book_builder.pdf_generator.generate_standalone_work_order") as mock_gen,
    ):
        mock_exploder_inst = MockExploder.return_value
        mock_exploder_inst.explode_descriptive.return_value = [mock_node]

        mock_gen.return_value = wo_path

        result = _confirmed_packet(handler, {"items": [{"part_number": "TEST-ASM", "qty": 2}]})

    assert "packets" in result
    assert len(result["packets"]) == 1
    pkt = result["packets"][0]
    assert pkt["part_number"] == "TEST-ASM"
    assert pkt["qty"] == 2
    assert pkt["output_path"] == wo_path
    assert pkt["has_drawing"] is False
    # Merged PDF should exist
    assert result["merged_path"]
    assert os.path.isfile(result["merged_path"])


def test_generate_work_order_packet_empty_items(tmp_path):
    """Empty items list should return empty packets."""
    handler = _make_handler(tmp_path)

    result = _confirmed_packet(handler, {"items": []})
    assert {key: result[key] for key in ("packets", "merged_path", "drawing_problems", "drawing_resources")} == {
        "packets": [],
        "merged_path": "",
        "drawing_problems": [],
        "drawing_resources": {"version": 1, "files": []},
    }


def test_generate_work_order_packet_skips_missing_part(tmp_path):
    """A missing part-master record is skipped with an explicit reason."""
    handler = _make_handler(tmp_path, part_data={})

    with (
        patch("book_builder.bom_exploder.BomExploder") as MockExploder,
        patch("book_builder.pdf_generator.generate_standalone_work_order"),
    ):
        mock_exploder_inst = MockExploder.return_value
        mock_exploder_inst.explode_descriptive.return_value = []

        result = _confirmed_packet(handler, {"items": [{"part_number": "NONEXISTENT", "qty": 1}]})

    assert {
        key: result[key] for key in ("packets", "merged_path", "drawing_problems", "drawing_resources", "skipped")
    } == {
        "packets": [],
        "merged_path": "",
        "drawing_problems": [],
        "drawing_resources": {"version": 1, "files": []},
        "skipped": [{"part_number": "NONEXISTENT", "reason": "Part not found"}],
    }


def test_generate_work_order_packet_default_qty(tmp_path):
    """A local packet defaults to one unit and has no service job reference."""
    handler = _make_handler(tmp_path)
    mock_node = _make_mock_node()

    wo_path = str(tmp_path / "WO_TEST-ASM.pdf")
    _write_dummy_pdf(wo_path)

    with (
        patch("book_builder.bom_exploder.BomExploder") as MockExploder,
        patch("book_builder.pdf_generator.generate_standalone_work_order") as mock_gen,
    ):
        mock_exploder_inst = MockExploder.return_value
        mock_exploder_inst.explode_descriptive.return_value = [mock_node]

        mock_gen.return_value = wo_path

        result = _confirmed_packet(handler, {"items": [{"part_number": "TEST-ASM"}]})

    assert result["packets"][0]["qty"] == 1
    # Root node is constructed from part data with children from explode
    root_arg = mock_gen.call_args[0][0]
    assert root_arg.part_number == "TEST-ASM"
    assert root_arg.children == [mock_node]
    assert mock_gen.call_args[1] == {
        "qty": 1,
        "output_dir": str(tmp_path),
        "as_of_date": datetime.now().date().isoformat(),
        "reference": None,
    }


def test_generate_work_order_packet_multiple_items(tmp_path):
    """Multiple items produce multiple packets and a merged PDF."""
    handler = _make_handler(
        tmp_path,
        part_data={
            "PART-A": _make_part_data("PART-A", "Part A Assembly"),
            "PART-B": _make_part_data("PART-B", "Part B Assembly"),
        },
    )

    node_a = _make_mock_node("PART-A")
    node_b = _make_mock_node("PART-B")

    wo_a = str(tmp_path / "WO_PART-A.pdf")
    wo_b = str(tmp_path / "WO_PART-B.pdf")
    _write_dummy_pdf(wo_a)
    _write_dummy_pdf(wo_b)

    with (
        patch("book_builder.bom_exploder.BomExploder") as MockExploder,
        patch("book_builder.pdf_generator.generate_standalone_work_order") as mock_gen,
    ):
        mock_exploder_inst = MockExploder.return_value
        mock_exploder_inst.explode_descriptive.side_effect = [[node_a], [node_b]]

        mock_gen.side_effect = [wo_a, wo_b]

        result = _confirmed_packet(
            handler,
            {
                "items": [
                    {"part_number": "PART-A", "qty": 3},
                    {"part_number": "PART-B", "qty": 5},
                ]
            },
        )

    assert len(result["packets"]) == 2
    assert result["packets"][0]["part_number"] == "PART-A"
    assert result["packets"][0]["qty"] == 3
    assert result["packets"][1]["part_number"] == "PART-B"
    assert result["packets"][1]["qty"] == 5
    # Merged PDF has pages from both packets
    assert result["merged_path"]
    merged = PdfReader(result["merged_path"])
    assert len(merged.pages) == 2  # 1 page per packet


def test_generate_work_order_packet_with_drawing(tmp_path):
    """When a drawing exists, has_drawing is True and merge is called."""
    handler = _make_handler(tmp_path)
    mock_node = _make_mock_node()

    wo_path = str(tmp_path / "WO_TEST-ASM.pdf")
    _write_dummy_pdf(wo_path)

    drawing_path = tmp_path / "TEST-ASM.pdf"
    _write_dummy_pdf(str(drawing_path))

    with (
        patch("book_builder.bom_exploder.BomExploder") as MockExploder,
        patch("book_builder.pdf_generator.generate_standalone_work_order") as mock_gen,
    ):
        mock_exploder_inst = MockExploder.return_value
        mock_exploder_inst.explode_descriptive.return_value = [mock_node]

        mock_gen.return_value = wo_path

        result = _confirmed_packet(handler, {"items": [{"part_number": "TEST-ASM", "qty": 1}]})

    pkt = result["packets"][0]
    assert pkt["has_drawing"] is True
    assert pkt["output_path"] == wo_path

    # Verify the individual packet PDF has 2 pages (1 WO + 1 drawing)
    reader = PdfReader(wo_path)
    assert len(reader.pages) == 2

    # Merged PDF should also have 2 pages
    merged = PdfReader(result["merged_path"])
    assert len(merged.pages) == 2


def test_generate_work_order_packet_with_multipage_drawing(tmp_path):
    """Multi-page drawing (list of Paths) is correctly merged."""
    handler = _make_handler(tmp_path)
    mock_node = _make_mock_node()

    wo_path = str(tmp_path / "WO_TEST-ASM.pdf")
    _write_dummy_pdf(wo_path)

    drawing_page_1 = tmp_path / "TEST-ASM-Page 1.pdf"
    drawing_page_2 = tmp_path / "TEST-ASM-Page 2.pdf"
    _write_dummy_pdf(str(drawing_page_1))
    _write_dummy_pdf(str(drawing_page_2))

    with (
        patch("book_builder.bom_exploder.BomExploder") as MockExploder,
        patch("book_builder.pdf_generator.generate_standalone_work_order") as mock_gen,
    ):
        mock_exploder_inst = MockExploder.return_value
        mock_exploder_inst.explode_descriptive.return_value = [mock_node]

        mock_gen.return_value = wo_path

        result = _confirmed_packet(handler, {"items": [{"part_number": "TEST-ASM", "qty": 1}]})

    pkt = result["packets"][0]
    assert pkt["has_drawing"] is True

    # Verify the individual packet has 3 pages (1 WO + 2 drawing pages)
    reader = PdfReader(wo_path)
    assert len(reader.pages) == 3
