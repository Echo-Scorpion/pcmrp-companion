import json
import logging
import os
import re
import tempfile

import pytest

pytest.importorskip("pypdf", reason="pypdf required for PDF assembly tests")

from book_builder.book_assembler import BookAssembler
from book_builder.main import IPCHandler
from book_builder.production_book_rendering import _compress_serial
from pcmrp.db import LocalDB
from pcmrp.models import AerialInfo, BomNode, TicketType


def _sections(assembler, *args, **kwargs):
    sections, paths, stats = assembler.generate_sections(*args, **kwargs)
    assert all(os.path.isfile(path) for path in paths)
    return {"sections": sections, **stats}


@pytest.fixture
def output_dir(tmp_path):
    with tempfile.TemporaryDirectory(dir=tmp_path) as directory:
        yield directory


@pytest.fixture
def aerial():
    return AerialInfo("UTLN34088", "UTLN46", "014381", "UTE001", "027529", "Equipment Innovators", "UTLN46")


@pytest.fixture
def simple_tree():
    return [
        BomNode(
            "701502", "STR, MAIN FRAME", "", "A", 0, 1, 1, 0, 0, "A", "WLD", "EA", "0001", "", 1, TicketType.WELD, []
        ),
        BomNode("701504", "BRACKET, SKID", "", "", 0, 2, 2, 0, 0, "A", "PLT", "EA", "0002", "", 2, TicketType.FAB, []),
    ]


def test_assemble_book_section_order(simple_tree, aerial, output_dir):
    assembler = BookAssembler(output_dir)
    result = _sections(assembler, simple_tree, [aerial])
    sections = result["sections"]
    section_names = [s["name"] for s in sections]
    # New section order: cover, top_level_bom, ..., shortage, work orders, bom_comments
    assert section_names[0] == "cover"
    assert any(name.startswith("top_level_bom_") for name in section_names)
    assert "shortage_list" in section_names
    assert "bom_comments" in section_names


def test_explicit_empty_shipout_types_do_not_use_description_fallback(simple_tree, aerial, tmp_path):
    from pypdf import PdfReader

    simple_tree[0].description = "MANUAL, SERVICE AND MAINTENANCE"
    for label, filters in (("unspecified", None), ("empty", [])):
        out = tmp_path / label
        out.mkdir()
        assembler = BookAssembler(str(out))
        result = _sections(assembler, simple_tree, [aerial], shipout_types=filters, work_order_types=[])
        path = next(section["path"] for section in result["sections"] if section["name"] == "shipout_list")
        text = "".join(page.extract_text() for page in PdfReader(path).pages)
        assert ("SERVICE AND MAINTENANCE" in text) == (filters is None)


def _create_fake_pdf(path):
    """Create a minimal valid PDF for testing."""
    from reportlab.pdfgen import canvas as pdf_canvas

    c = pdf_canvas.Canvas(str(path))
    c.drawString(100, 100, "Test Drawing")
    c.save()


def test_assemble_with_drawings(simple_tree, aerial, output_dir):
    """Verify that a drawing PDF is inserted after its matching work order."""
    drawings_dir = os.path.join(output_dir, "drawings")
    os.makedirs(drawings_dir)

    # Create a fake drawing PDF matching the first node's part number (701502)
    drawing_file = os.path.join(drawings_dir, "701502.pdf")
    _create_fake_pdf(drawing_file)

    assembler = BookAssembler(output_dir, drawings_path=drawings_dir)
    result = _sections(assembler, simple_tree, [aerial])
    section_names = [s["name"] for s in result["sections"]]

    # The drawing section should appear right after the work order for 701502
    assert "drawing_701502" in section_names
    wo_idx = section_names.index("wo_701502")
    drawing_idx = section_names.index("drawing_701502")
    assert drawing_idx == wo_idx + 1

    # No drawing for 701504 since we didn't create one
    assert "drawing_701504" not in section_names


def test_assemble_no_drawings_path(simple_tree, aerial, output_dir):
    """Verify backward compatibility when no drawings_path is provided."""
    assembler = BookAssembler(output_dir)
    result = _sections(assembler, simple_tree, [aerial])
    section_names = [s["name"] for s in result["sections"]]

    # No drawing sections should appear
    assert not any(name.startswith("drawing_") for name in section_names)

    # Basic sections should still be present (new names)
    assert "cover" in section_names
    assert any(name.startswith("top_level_bom_") for name in section_names)


# --- Output organization tests ---


@pytest.fixture
def db_path(tmp_path):
    """Return a path for a temporary SQLite database."""
    return str(tmp_path / "test.db")


@pytest.fixture
def ipc_handler(db_path):
    """Create an IPCHandler with no PCMRP data (for output_dir tests only)."""
    return IPCHandler(pcmrp_data_path=None, db_path=db_path)


class TestResolveOutputDir:
    """Test the _resolve_output_dir fallback chain: params -> config -> default."""

    def test_uses_params_when_provided(self, ipc_handler, tmp_path):
        """Params output_path takes highest priority."""
        custom_dir = str(tmp_path / "custom_output")
        result = ipc_handler._resolve_output_dir({"output_path": custom_dir})
        assert result == custom_dir

    def test_falls_back_to_config(self, ipc_handler, tmp_path):
        """When params has no output_path, fall back to db config."""
        config_dir = str(tmp_path / "config_output")
        ipc_handler.db.set_config("output_path", config_dir)
        result = ipc_handler._resolve_output_dir({})
        assert result == config_dir

    def test_falls_back_to_default(self, ipc_handler):
        """When neither params nor config have output_path, use default."""
        result = ipc_handler._resolve_output_dir({})
        expected = os.path.join(os.path.expanduser("~"), "Desktop", "AerialBooks")
        assert result == expected

    def test_params_override_config(self, ipc_handler, tmp_path):
        """Params output_path overrides config even when config is set."""
        config_dir = str(tmp_path / "config_output")
        custom_dir = str(tmp_path / "custom_output")
        ipc_handler.db.set_config("output_path", config_dir)
        result = ipc_handler._resolve_output_dir({"output_path": custom_dir})
        assert result == custom_dir

    def test_empty_string_params_falls_through(self, ipc_handler, tmp_path):
        """Empty string in params should fall through to config."""
        config_dir = str(tmp_path / "config_output")
        ipc_handler.db.set_config("output_path", config_dir)
        result = ipc_handler._resolve_output_dir({"output_path": ""})
        assert result == config_dir


class TestTimestampedSubfolder:
    """Test that _make_run_dir creates a timestamped subfolder."""

    def test_creates_subfolder_with_serial_and_timestamp(self, ipc_handler, tmp_path):
        """Run directories retain the serial and timestamp plus a unique suffix."""
        base_dir = str(tmp_path / "output")
        os.makedirs(base_dir)
        run_dir = ipc_handler._make_run_dir(base_dir, "UTLN34088")
        assert os.path.isdir(run_dir)
        folder_name = os.path.basename(run_dir)
        assert re.fullmatch(r"UTLN34088_\d{8}_\d{6}_[a-z0-9_]+", folder_name)

    def test_subfolder_is_inside_base_dir(self, ipc_handler, tmp_path):
        """Run dir must be a child of the base output directory."""
        base_dir = str(tmp_path / "output")
        os.makedirs(base_dir)
        run_dir = ipc_handler._make_run_dir(base_dir, "UTLN34088")
        assert os.path.dirname(run_dir) == base_dir

    def test_multiple_serials_joined(self, ipc_handler, tmp_path):
        """When serial contains multiple parts, use them all."""
        base_dir = str(tmp_path / "output")
        os.makedirs(base_dir)
        run_dir = ipc_handler._make_run_dir(base_dir, "UTLN34088_UTLN34089")
        folder_name = os.path.basename(run_dir)
        assert folder_name.startswith("UTLN34088_UTLN34089_")

    def test_windows_invalid_chars_are_sanitized(self, ipc_handler, tmp_path):
        """Windows-invalid path chars in serial should be replaced in the run folder name."""
        base_dir = str(tmp_path / "output")
        os.makedirs(base_dir)
        serial = "UTLN34089_015596:703045-01_015596:700387-01"
        run_dir = ipc_handler._make_run_dir(base_dir, serial)
        folder_name = os.path.basename(run_dir)
        assert ":" not in folder_name
        assert folder_name.startswith("UTLN34089_015596_703045-01_015596_700387-01_")


class TestDrawingStats:
    """Test that assemble() returns drawing_found / drawings_missing counts."""

    def test_drawing_stats_in_result_with_drawings(self, simple_tree, aerial, output_dir):
        """Result should include drawings_found and drawings_missing counts."""
        drawings_dir = os.path.join(output_dir, "drawings")
        os.makedirs(drawings_dir)

        # Create a fake drawing for the first node (701502) only
        _create_fake_pdf(os.path.join(drawings_dir, "701502.pdf"))

        assembler = BookAssembler(output_dir, drawings_path=drawings_dir)
        result = _sections(assembler, simple_tree, [aerial])

        assert "drawings_found" in result
        assert "drawings_missing" in result
        # 701502 found, 701504 missing
        assert result["drawings_found"] == 1
        assert result["drawings_missing"] == 1

    def test_drawing_stats_no_drawings_path(self, simple_tree, aerial, output_dir):
        """When no drawings_path is set, all make nodes should be missing."""
        assembler = BookAssembler(output_dir)
        result = _sections(assembler, simple_tree, [aerial])

        assert "drawings_found" in result
        assert "drawings_missing" in result
        # Both nodes are make nodes with net_needed > 0
        assert result["drawings_found"] == 0
        assert result["drawings_missing"] == 2

    def test_drawing_stats_all_found(self, simple_tree, aerial, output_dir):
        """When all drawings exist, drawings_missing should be 0."""
        drawings_dir = os.path.join(output_dir, "drawings")
        os.makedirs(drawings_dir)

        _create_fake_pdf(os.path.join(drawings_dir, "701502.pdf"))
        _create_fake_pdf(os.path.join(drawings_dir, "701504.pdf"))

        assembler = BookAssembler(output_dir, drawings_path=drawings_dir)
        result = _sections(assembler, simple_tree, [aerial])

        assert result["drawings_found"] == 2
        assert result["drawings_missing"] == 0


class TestCompressSerial:
    """Test _compress_serial helper for smart serial number truncation."""

    def test_single_aerial(self):
        """Single aerial returns as-is."""
        assert _compress_serial(["UTLN34044"]) == "UTLN34044"

    def test_two_aerials_contiguous(self):
        """Two contiguous aerials compress to range with minimal suffix."""
        assert _compress_serial(["UTLN34044", "UTLN34045"]) == "UTLN34044-5"

    def test_contiguous_range(self):
        """Three contiguous aerials compress to range."""
        assert _compress_serial(["UTLN34044", "UTLN34045", "UTLN34046"]) == "UTLN34044-6"

    def test_range_crossing_tens(self):
        """Range crossing a tens boundary shows enough suffix digits."""
        assert _compress_serial(["UTLN34049", "UTLN34050", "UTLN34051"]) == "UTLN34049-51"

    def test_range_crossing_hundreds(self):
        """Range crossing a hundreds boundary shows enough suffix digits."""
        assert _compress_serial(["UTLN34099", "UTLN34100", "UTLN34101"]) == "UTLN34099-101"

    def test_non_contiguous_same_prefix(self):
        """Non-contiguous parts with same prefix fall back to underscore join."""
        assert _compress_serial(["UTLN34044", "UTLN34046", "UTLN34048"]) == "UTLN34044_UTLN34046_UTLN34048"

    def test_different_prefixes(self):
        """Different prefixes fall back to underscore join."""
        assert _compress_serial(["UTLN34044", "ARP12345"]) == "UTLN34044_ARP12345"

    def test_many_aerials_contiguous(self):
        """Five contiguous aerials compress to range."""
        parts = ["UTLN34044", "UTLN34045", "UTLN34046", "UTLN34047", "UTLN34048"]
        assert _compress_serial(parts) == "UTLN34044-8"


# --- New Phase 5.1 tests ---


class TestSectionSelection:
    """Test section selection via the sections param."""

    def test_section_selection_excludes_unchecked(self, simple_tree, aerial, output_dir):
        """Sections with False values should be excluded from output."""
        assembler = BookAssembler(output_dir)
        result = _sections(
            assembler,
            simple_tree,
            [aerial],
            sections={
                "cover": True,
                "checklist": False,
                "top_level_bom": False,
                "expanded_boms": False,
                "shipout": False,
                "shortage": False,
                "bom_comments": False,
            },
        )
        section_names = [s["name"] for s in result["sections"]]
        assert "cover" in section_names
        # These should NOT be present
        assert not any(name.startswith("top_level_bom_") for name in section_names)
        assert "shipout_list" not in section_names
        assert "shortage_list" not in section_names
        assert "bom_comments" not in section_names

    def test_sections_none_includes_all(self, simple_tree, aerial, output_dir):
        """When sections=None, all sections should be included."""
        assembler = BookAssembler(output_dir)
        result = _sections(assembler, simple_tree, [aerial], sections=None)
        section_names = [s["name"] for s in result["sections"]]
        assert "cover" in section_names
        assert any(name.startswith("top_level_bom_") for name in section_names)
        assert "shipout_list" in section_names
        assert "shortage_list" in section_names
        assert "bom_comments" in section_names


class TestDynamicWorkOrderTypes:
    """Test dynamic work order type resolution."""

    def test_unavailable_registry_logs_the_failure_without_inventing_types(
        self, simple_tree, aerial, output_dir, caplog
    ):
        class UnavailableRegistry:
            def list_part_types(self):
                raise OSError("Registry is offline")

        caplog.set_level(logging.INFO, logger="sidecar")
        assembler = BookAssembler(output_dir, db=UnavailableRegistry())
        result = _sections(assembler, simple_tree, [aerial])
        assert not any(s["name"].startswith(("divider_", "wo_")) for s in result["sections"])
        failures = [
            json.loads(record.message) for record in caplog.records if "part_types_load_error" in record.message
        ]
        assert failures == [{"event": "part_types_load_error", "error": "Registry is offline"}]

    def test_dynamic_work_order_types_from_param(self, simple_tree, aerial, output_dir):
        """When work_order_types param is provided, use only those types."""
        assembler = BookAssembler(output_dir)
        result = _sections(assembler, simple_tree, [aerial], work_order_types=["WELD"])
        section_names = [s["name"] for s in result["sections"]]
        # Should have WELD divider but not FAB or ASSEMBLY
        assert "divider_WELD" in section_names
        assert "divider_FAB" not in section_names
        assert "divider_ASSEMBLY" not in section_names

    def test_dynamic_work_order_types_from_db(self, simple_tree, aerial, tmp_path):
        """When work_order_types is None and db set, query the registry."""
        output_dir = str(tmp_path / "output")
        os.makedirs(output_dir)
        db_path = str(tmp_path / "test.db")
        db = LocalDB(db_path)
        # DB already has default types: WELD, FAB, ASSEMBLY, SUB_ASSEMBLY (all is_work_order)

        assembler = BookAssembler(output_dir, db=db)
        result = _sections(assembler, simple_tree, [aerial], work_order_types=None)
        section_names = [s["name"] for s in result["sections"]]
        assert "divider_WELD" in section_names
        assert "divider_FAB" in section_names
        assert "divider_ASSEMBLY" not in section_names

    def test_empty_work_order_types_skips_all(self, simple_tree, aerial, output_dir):
        """When work_order_types=[] (empty list), no work order sections generated."""
        assembler = BookAssembler(output_dir)
        result = _sections(assembler, simple_tree, [aerial], work_order_types=[])
        section_names = [s["name"] for s in result["sections"]]
        assert not any(name.startswith("divider_") for name in section_names)
        assert not any(name.startswith("wo_") for name in section_names)

    def test_selected_type_with_no_orders_skips_divider(self, simple_tree, aerial, output_dir):
        """Selected work-order categories with no orders should not emit divider pages."""
        assembler = BookAssembler(output_dir)
        result = _sections(assembler, simple_tree, [aerial], work_order_types=["ASSEMBLY"])
        section_names = [s["name"] for s in result["sections"]]
        assert "divider_ASSEMBLY" not in section_names
        assert not any(name.startswith("wo_") for name in section_names)

    def test_force_work_order_generates_when_net_need_is_zero(self, aerial, output_dir, tmp_path):
        """A transient per-book force should emit the work order even without shortage."""
        tree = [
            BomNode(
                "FORCED-PEDESTAL",
                "Pedestal",
                "",
                "A",
                0,
                2,
                2,
                5,
                5,
                "A",
                "FAB",
                "EA",
                "0001",
                "",
                0,
                TicketType.FAB,
                [],
            ),
            BomNode(
                "SKIP-WELD",
                "Skip Weldment",
                "",
                "A",
                0,
                1,
                1,
                5,
                5,
                "A",
                "WELD",
                "EA",
                "0002",
                "",
                0,
                TicketType.WELD,
                [],
            ),
        ]
        db = LocalDB(str(tmp_path / "test.db"))
        assembler = BookAssembler(output_dir, db=db)
        result = _sections(
            assembler,
            tree,
            [aerial],
            sections={
                "cover": False,
                "checklist": False,
                "top_level_bom": False,
                "expanded_boms": False,
                "shipout": False,
                "shortage": False,
                "bom_comments": False,
            },
            forced_work_order_part_numbers=["FORCED-PEDESTAL"],
            work_order_types=["FAB", "WELD"],
        )

        section_names = [s["name"] for s in result["sections"]]
        assert "divider_FAB" in section_names
        assert "wo_FORCED-PEDESTAL" in section_names
        assert "divider_WELD" not in section_names
        assert "wo_SKIP-WELD" not in section_names

        rows = db.execute(
            "SELECT qty_open FROM work_order_coverage_ledger WHERE part_number = ?",
            ("FORCED-PEDESTAL",),
        )
        assert rows == []  # Document generation must not create production execution state.


class TestSectionOrderMatchesPlan:
    """Test that the section order matches the Phase 5.1 plan."""

    def test_section_order_matches_plan(self, simple_tree, aerial, output_dir):
        """Verify correct section ordering: cover, shortage, shipout, checklist, top_bom, expanded, work orders, comments."""
        assembler = BookAssembler(output_dir)
        result = _sections(assembler, simple_tree, [aerial])
        section_names = [s["name"] for s in result["sections"]]

        # Find indices of key sections
        cover_idx = section_names.index("cover")
        shortage_idx = section_names.index("shortage_list")
        shipout_idx = section_names.index("shipout_list")
        top_bom_idx = next(i for i, n in enumerate(section_names) if n.startswith("top_level_bom_"))
        comments_idx = section_names.index("bom_comments")

        # Verify ordering: cover < shortage < shipout < top_bom < work orders < comments
        assert cover_idx < shortage_idx
        assert shortage_idx < shipout_idx
        assert shipout_idx < top_bom_idx
        assert top_bom_idx < comments_idx


class TestMultiAerialTopLevelBom:
    """Test that multi-aerial builds get one Top Level BOM per aerial."""

    def test_multi_aerial_top_level_bom_per_aerial(self, simple_tree, output_dir):
        """Multi-aerial should generate one top level BOM per aerial."""
        aerial1 = AerialInfo("UTLN34088", "Aerial 1", "014381", "UTE001", "027529", "Customer A", "UTLN46")
        aerial2 = AerialInfo("UTLN34089", "Aerial 2", "014382", "UTE001", "027530", "Customer A", "UTLN46")

        assembler = BookAssembler(output_dir)
        result = _sections(assembler, simple_tree, [aerial1, aerial2])
        section_names = [s["name"] for s in result["sections"]]

        assert "top_level_bom_UTLN34088" in section_names
        assert "top_level_bom_UTLN34089" in section_names

    def test_multi_aerial_top_level_bom_paths_are_distinct(self, simple_tree, output_dir):
        """Top-level BOM files must be unique to avoid overwrite/duplicate pages."""
        aerial1 = AerialInfo("UTLN34088", "Aerial 1", "014381", "UTE001", "027529", "Customer A", "UTLN46")
        aerial2 = AerialInfo("UTLN34089", "Aerial 2", "014382", "UTE001", "027530", "Customer A", "UTLN46")

        assembler = BookAssembler(output_dir)
        section_list, _pdf_paths, _stats = assembler.generate_sections(simple_tree, [aerial1, aerial2])
        bom_paths = [s["path"] for s in section_list if s["name"].startswith("top_level_bom_")]
        assert len(bom_paths) == 2
        assert os.path.basename(bom_paths[0]) != os.path.basename(bom_paths[1])


class TestRootExpandedTopLevelBom:
    """Test root-exploded top-level BOM mode for combined kit/part packets."""

    def test_top_level_root_expanded_uses_expanded_docs(self, simple_tree, aerial, output_dir):
        """root_expanded mode should emit top-level section names backed by expanded BOM PDFs."""
        assembler = BookAssembler(output_dir)
        sections, _pdfs, _stats = assembler.generate_sections(
            simple_tree,
            [aerial],
            sections={
                "cover": False,
                "checklist": False,
                "top_level_bom": True,
                "expanded_boms": False,
                "shipout": False,
                "shortage": False,
                "bom_comments": False,
            },
            top_level_bom_mode="root_expanded",
        )

        top_sections = [s for s in sections if s["name"].startswith("top_level_bom_")]
        assert {s["name"] for s in top_sections} == {"top_level_bom_701502", "top_level_bom_701504"}
        assert all("EXPANDED_BOM_" in os.path.basename(s["path"]) for s in top_sections)
        assert not any(s["name"].startswith("expanded_bom_") for s in sections)

    def test_root_expanded_avoids_filename_collisions_for_duplicate_roots(self, aerial, output_dir):
        """Duplicate root part numbers should create distinct expanded BOM filenames."""
        dup_tree = [
            BomNode(
                "KIT-ROOT",
                "Kit Root A",
                "",
                "A",
                0,
                1,
                1,
                0,
                0,
                "A",
                "KIT",
                "EA",
                "0001",
                "",
                1,
                TicketType.ASSEMBLY,
                [],
            ),
            BomNode(
                "KIT-ROOT",
                "Kit Root B",
                "",
                "A",
                0,
                1,
                1,
                0,
                0,
                "A",
                "KIT",
                "EA",
                "0002",
                "",
                1,
                TicketType.ASSEMBLY,
                [],
            ),
        ]

        assembler = BookAssembler(output_dir)
        sections, _pdfs, _stats = assembler.generate_sections(
            dup_tree,
            [aerial],
            sections={
                "cover": False,
                "checklist": False,
                "top_level_bom": True,
                "expanded_boms": False,
                "shipout": False,
                "shortage": False,
                "bom_comments": False,
            },
            top_level_bom_mode="root_expanded",
        )

        top_paths = [s["path"] for s in sections if s["name"].startswith("top_level_bom_")]
        assert len(top_paths) == 2
        assert os.path.basename(top_paths[0]) != os.path.basename(top_paths[1])
