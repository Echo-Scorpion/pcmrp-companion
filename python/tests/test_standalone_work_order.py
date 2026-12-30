"""Tests for standalone work order PDF generation."""

import os
import tempfile

from pcmrp.models import BomNode


def _make_node(part_number="ASM-100", description="Test Assembly", children=None, level=0):
    return BomNode(
        part_number=part_number,
        description=description,
        model_no="",
        rev_level="A",
        level=level,
        qty_per=1,
        qty_required=5,
        on_hand=2,
        on_order=0,
        effective_available=2,
        part_assy="A",
        locate="SHOP",
        uom="EA",
        item_number="0001",
        refdesmemo="",
        net_needed=3,
        ticket_type="ASSEMBLY",
        is_override=False,
        avail=2,
        system_demand=0,
        override_notes="",
        override_has_print=None,
        override_print_file="",
        comment="",
        children=children or [],
    )


def test_generate_standalone_work_order_creates_pdf():
    from book_builder.pdf_generator import generate_standalone_work_order

    child = _make_node("CHILD-1", "Child Part", children=[], level=1)
    child.part_assy = "P"
    child.qty_per = 2
    root = _make_node("ASM-100", "Test Assembly", children=[child])

    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_standalone_work_order(root, qty=5, output_dir=tmpdir)
        assert os.path.exists(path)
        assert path.endswith(".pdf")
        assert os.path.getsize(path) > 0


def test_generate_standalone_work_order_filename():
    from book_builder.pdf_generator import generate_standalone_work_order

    root = _make_node("ASM-100", "Test Assembly")

    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_standalone_work_order(root, qty=3, output_dir=tmpdir)
        assert "WO_ASM-100" in os.path.basename(path)
        assert "x3" in os.path.basename(path)


def test_generate_standalone_work_order_no_children():
    """Should still generate a valid PDF even with no BOM children."""
    from book_builder.pdf_generator import generate_standalone_work_order

    root = _make_node("ASM-EMPTY", "Empty Assembly")

    with tempfile.TemporaryDirectory() as tmpdir:
        path = generate_standalone_work_order(root, qty=1, output_dir=tmpdir)
        assert os.path.exists(path)
        assert os.path.getsize(path) > 0
