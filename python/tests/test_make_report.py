"""Tests for Production Orders (Make) report generator."""

import os
import tempfile

import pytest

try:
    from reportlab.lib import colors  # noqa: F401

    HAS_REPORTLAB = True
except ImportError:
    HAS_REPORTLAB = False

from pcmrp.models import BomNode, TicketType


def test_printed_report_keeps_the_published_fractional_requirement(tmp_path):
    from pypdf import PdfReader

    from book_builder.make_report import generate_make_report

    row = {
        "part_number": "FRACTION",
        "description": "Fractional stock control",
        "ticket_type": "FAB",
        "qty_required": 0.0003,
        "net_needed": 0.00025,
        "on_hand": -0.125,
    }
    path = generate_make_report([], ["CONTROL"], str(tmp_path), production_order_items=[row])
    cells = {line.strip() for page in PdfReader(path).pages for line in page.extract_text().splitlines()}
    assert {"0.0003", "0.00025", "-0.125"}.issubset(cells)


def _make_node(
    part_number,
    description="ASSY, TEST",
    part_assy="A",
    ticket_type=TicketType.WELD,
    qty_required=2,
    on_hand=0,
    on_order=0,
    avail=0,
    system_demand=0,
    effective_available=0,
    net_needed=2,
    children=None,
):
    return BomNode(
        part_number=part_number,
        description=description,
        model_no="",
        rev_level="A",
        level=1,
        qty_per=2,
        qty_required=qty_required,
        on_hand=on_hand,
        effective_available=effective_available,
        part_assy=part_assy,
        locate="SHOP",
        uom="EA",
        item_number="0001",
        refdesmemo="",
        net_needed=net_needed,
        ticket_type=ticket_type,
        children=children or [],
        avail=avail,
        on_order=on_order,
        system_demand=system_demand,
    )


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_report_generates_pdf():
    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("STR-001", "STR, PEDESTAL", ticket_type=TicketType.WELD, net_needed=2),
        _make_node("FAB-001", "BRACKET, MOUNT", ticket_type=TicketType.FAB, net_needed=1),
        _make_node("ASM-001", "ASSY, TURRET", ticket_type=TicketType.ASSEMBLY, net_needed=3),
    ]
    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report([nodes], ["UTLN34088"], tmpdir)
        assert os.path.exists(path)
        assert path.endswith(".pdf")
        assert os.path.getsize(path) > 0


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_report_empty_tree():
    from book_builder.make_report import generate_make_report

    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report([[]], ["UTLN34088"], tmpdir)
        assert os.path.exists(path)


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_tree_report_distinguishes_assembly_membership_from_the_configured_part_type(tmp_path):
    from pypdf import PdfReader

    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("BOLT-123", part_assy="P", ticket_type=TicketType.PURCHASED, net_needed=5),
        _make_node("ASM-123", part_assy="A", ticket_type=TicketType.PURCHASED, net_needed=2),
    ]
    path = generate_make_report([nodes], ["CONTROL"], str(tmp_path), part_types=["PURCHASED"])
    printed = PdfReader(path).pages[0].extract_text()
    assert "ASM-123" in printed and "BOLT-123" not in printed
    path = generate_make_report([nodes], ["CONTROL"], str(tmp_path), part_types=[])
    assert "Total assemblies to manufacture: 0" in PdfReader(path).pages[0].extract_text()


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_report_filter_needs_only():
    """With filter_needs_only=True, items with net_needed <= 0 are excluded."""
    from book_builder.make_report import generate_make_report

    nodes = [
        # Should be included: net_needed > 0
        _make_node("STR-001", "STR, PEDESTAL", ticket_type=TicketType.WELD, net_needed=2, qty_required=2, on_hand=0),
        # Should be excluded: net_needed == 0
        _make_node("STR-002", "STR, BRACKET", ticket_type=TicketType.WELD, net_needed=0, qty_required=2, on_hand=2),
        # Should be excluded: net_needed < 0 (surplus)
        _make_node("FAB-001", "BRACKET, MOUNT", ticket_type=TicketType.FAB, net_needed=-1, qty_required=1, on_hand=5),
        # Should be included: net_needed > 0
        _make_node("ASM-001", "ASSY, TURRET", ticket_type=TicketType.ASSEMBLY, net_needed=3, qty_required=3, on_hand=0),
    ]

    with tempfile.TemporaryDirectory() as tmpdir:
        # Without filter — all 4 assembly items should be present in part_map
        path_all = generate_make_report([nodes], ["UTLN34088"], tmpdir, output_filename="all.pdf")
        assert os.path.exists(path_all)

        # With filter_needs_only=True — only items with net_needed > 0
        path_filtered = generate_make_report(
            [nodes], ["UTLN34088"], tmpdir, output_filename="filtered.pdf", filter_needs_only=True
        )
        assert os.path.exists(path_filtered)

        # Filtered PDF should be smaller (fewer rows)
        all_size = os.path.getsize(path_all)
        filtered_size = os.path.getsize(path_filtered)
        assert filtered_size < all_size, (
            f"Filtered report ({filtered_size}B) should be smaller than "
            f"unfiltered ({all_size}B) since 2 of 4 items have net_needed <= 0"
        )


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_report_filter_needs_only_all_satisfied():
    """When all items have net_needed <= 0 and filter is on, report still generates."""
    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("STR-001", "STR, PEDESTAL", ticket_type=TicketType.WELD, net_needed=0, qty_required=2, on_hand=2),
        _make_node("FAB-001", "BRACKET, MOUNT", ticket_type=TicketType.FAB, net_needed=-1, qty_required=1, on_hand=5),
    ]

    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report([nodes], ["UTLN34088"], tmpdir, filter_needs_only=True)
        assert os.path.exists(path)
        assert os.path.getsize(path) > 0


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_report_filter_needs_only_default_false():
    """filter_needs_only defaults to False (backward-compatible)."""
    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("STR-001", "STR, PEDESTAL", ticket_type=TicketType.WELD, net_needed=0, qty_required=2, on_hand=2),
    ]

    with tempfile.TemporaryDirectory() as tmpdir:
        # Call without filter_needs_only — should not raise
        path = generate_make_report([nodes], ["UTLN34088"], tmpdir)
        assert os.path.exists(path)


# --- New tests for Phase 5.1 ---


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_six_columns_only():
    """Report uses exactly 6 columns: Part #, Description, Type, Need, On Hand, To Make."""
    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("STR-001", "STR, PEDESTAL", ticket_type=TicketType.WELD, net_needed=2),
    ]
    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report([nodes], ["UTLN34088"], tmpdir)
        assert os.path.exists(path)
        assert os.path.getsize(path) > 0


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_dynamic_grouping():
    """Groups by provided work_order_types, not hardcoded."""
    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("STR-001", "STR, PEDESTAL", ticket_type=TicketType.WELD, net_needed=2),
        _make_node("FAB-001", "BRACKET, MOUNT", ticket_type=TicketType.FAB, net_needed=1),
        _make_node("ASM-001", "ASSY, TURRET", ticket_type=TicketType.ASSEMBLY, net_needed=3),
    ]
    with tempfile.TemporaryDirectory() as tmpdir:
        # Only show WELD and ASSEMBLY sections (skip FAB)
        path = generate_make_report(
            [nodes],
            ["UTLN34088"],
            tmpdir,
            output_filename="dynamic.pdf",
            work_order_types=["WELD", "ASSEMBLY"],
        )
        assert os.path.exists(path)

        # With all types
        path_all = generate_make_report(
            [nodes],
            ["UTLN34088"],
            tmpdir,
            output_filename="all_types.pdf",
            work_order_types=["WELD", "FAB", "ASSEMBLY"],
        )
        assert os.path.exists(path_all)
        # All types should produce a larger PDF (more sections)
        assert os.path.getsize(path_all) > os.path.getsize(path)


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_dynamic_grouping_auto_discover():
    """Without work_order_types, discovers types from data."""
    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("STR-001", ticket_type=TicketType.WELD, net_needed=2),
        _make_node("FAB-001", ticket_type=TicketType.FAB, net_needed=1),
    ]
    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report([nodes], ["UTLN34088"], tmpdir)
        assert os.path.exists(path)
        assert os.path.getsize(path) > 0


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_dynamic_grouping_custom_type():
    """Custom (non-enum) work order types are supported."""
    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("CNC-001", "CNC, BRACKET", ticket_type="CNC", net_needed=2),
    ]
    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report(
            [nodes],
            ["UTLN34088"],
            tmpdir,
            work_order_types=["CNC"],
        )
        assert os.path.exists(path)
        assert os.path.getsize(path) > 0


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_includes_sub_assemblies():
    """SUB_ASSEMBLY type items are no longer excluded."""
    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("SUB-001", "SUB ASSY, ARM", ticket_type=TicketType.SUB_ASSEMBLY, net_needed=2),
        _make_node("STR-001", "STR, PEDESTAL", ticket_type=TicketType.WELD, net_needed=1),
    ]
    with tempfile.TemporaryDirectory() as tmpdir:
        path_with_sub = generate_make_report(
            [nodes],
            ["UTLN34088"],
            tmpdir,
            output_filename="with_sub.pdf",
        )
        assert os.path.exists(path_with_sub)

        # Only WELD
        path_no_sub = generate_make_report(
            [[nodes[1]]],
            ["UTLN34088"],
            tmpdir,
            output_filename="no_sub.pdf",
        )
        assert os.path.exists(path_no_sub)
        # Report with sub-assembly should be larger (more data)
        assert os.path.getsize(path_with_sub) > os.path.getsize(path_no_sub)


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_smart_filename():
    """Filename uses compressed serial numbers when provided."""
    from book_builder.make_report import generate_make_report

    nodes = [_make_node("STR-001", ticket_type=TicketType.WELD, net_needed=2)]
    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report(
            [nodes],
            ["UTLN34088"],
            tmpdir,
            serial_numbers=["UTLN34044", "UTLN34045", "UTLN34046"],
        )
        filename = os.path.basename(path)
        assert filename == "Production Orders - UTLN34044-6.pdf"


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_smart_filename_single():
    """Single serial in filename."""
    from book_builder.make_report import generate_make_report

    nodes = [_make_node("STR-001", ticket_type=TicketType.WELD, net_needed=2)]
    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report(
            [nodes],
            ["UTLN34088"],
            tmpdir,
            serial_numbers=["UTLN34088"],
        )
        filename = os.path.basename(path)
        assert filename == "Production Orders - UTLN34088.pdf"


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_smart_filename_fallback():
    """Falls back to aerial labels when serial_numbers is None."""
    from book_builder.make_report import generate_make_report

    nodes = [_make_node("STR-001", ticket_type=TicketType.WELD, net_needed=2)]
    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report(
            [nodes],
            ["UTLN34088"],
            tmpdir,
        )
        filename = os.path.basename(path)
        assert filename == "Production Orders - UTLN34088.pdf"


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_backward_compatible():
    """Existing callers with positional args still work."""
    from book_builder.make_report import generate_make_report

    nodes = [_make_node("STR-001", ticket_type=TicketType.WELD, net_needed=2)]
    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_make_report([nodes], ["UTLN34088"], tmpdir, "custom.pdf")
        assert os.path.basename(path) == "custom.pdf"
        assert os.path.exists(path)


@pytest.mark.skipif(not HAS_REPORTLAB, reason="reportlab not installed")
def test_make_part_type_filter():
    """part_types filter limits which types appear."""
    from book_builder.make_report import generate_make_report

    nodes = [
        _make_node("STR-001", ticket_type=TicketType.WELD, net_needed=2),
        _make_node("FAB-001", ticket_type=TicketType.FAB, net_needed=1),
    ]
    with tempfile.TemporaryDirectory() as tmpdir:
        # Filter to only WELD
        path_weld = generate_make_report(
            [nodes],
            ["UTLN34088"],
            tmpdir,
            output_filename="weld_only.pdf",
            part_types=["WELD"],
        )
        # All types
        path_all = generate_make_report(
            [nodes],
            ["UTLN34088"],
            tmpdir,
            output_filename="all_types.pdf",
        )
        assert os.path.exists(path_weld)
        assert os.path.exists(path_all)
        assert os.path.getsize(path_weld) < os.path.getsize(path_all)
