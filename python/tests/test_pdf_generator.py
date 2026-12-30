"""Tests for PDF generator functions."""

import os
import tempfile

import pytest

pytest.importorskip("reportlab", reason="reportlab required for PDF generator tests")

from book_builder.pdf_generator import (
    generate_blank_shortage_template,
    generate_cover_page,
    generate_expanded_bom,
    generate_master_bom,
    generate_section_divider,
    generate_shipout_bom,
    generate_work_order,
)
from pcmrp.models import AerialInfo, BomNode, TicketType


@pytest.fixture
def temp_output_dir():
    """Create a temporary output directory."""
    with tempfile.TemporaryDirectory() as tmpdir:
        yield tmpdir


@pytest.fixture
def sample_aerial():
    """Create a sample AerialInfo fixture."""
    return AerialInfo(
        part_number="AERIAL-001",
        description="High Performance Aerial Assembly",
        sales_order="SO-2024-001",
        account_no="ACC-123456",
        customer_po="PO-XYZ789",
        customer_name="Acme Corp",
        model_prefix="APX-5000",
    )


@pytest.fixture
def sample_bom_node():
    """Create a sample BomNode fixture with children."""
    # Create some leaf nodes (parts)
    bolt = BomNode(
        part_number="BOLT-001",
        description='M8 Bolt 1.25" Length',
        model_no="",
        rev_level="A",
        level=2,
        qty_per=1,
        qty_required=4,
        on_hand=10,
        effective_available=6,
        part_assy="P",
        locate="BIN-01",
        uom="EA",
        item_number="1",
        refdesmemo="",
        net_needed=4,
        ticket_type=TicketType.PURCHASED,
        children=[],
    )

    washer = BomNode(
        part_number="WASHER-001",
        description="Steel Washer 8mm",
        model_no="",
        rev_level="A",
        level=2,
        qty_per=1,
        qty_required=4,
        on_hand=25,
        effective_available=21,
        part_assy="P",
        locate="BIN-02",
        uom="EA",
        item_number="2",
        refdesmemo="",
        net_needed=4,
        ticket_type=TicketType.PURCHASED,
        children=[],
    )

    plate = BomNode(
        part_number="PLATE-001",
        description="PLATE 1/4 4X8 STEEL",
        model_no="",
        rev_level="A",
        level=2,
        qty_per=1,
        qty_required=2,
        on_hand=1,
        effective_available=-1,
        part_assy="P",
        locate="SHOP-FLOOR",
        uom="EA",
        item_number="3",
        refdesmemo="",
        net_needed=1,
        ticket_type=TicketType.FAB,
        children=[],
    )

    # Create a sub-assembly
    sub_assy = BomNode(
        part_number="SUBASSY-001",
        description="Motor Mount Sub-Assembly",
        model_no="MOD-100",
        rev_level="B",
        level=1,
        qty_per=1,
        qty_required=1,
        on_hand=0,
        effective_available=0,
        part_assy="A",
        locate="BENCH",
        uom="EA",
        item_number="0001",
        refdesmemo="",
        net_needed=1,
        ticket_type=TicketType.SUB_ASSEMBLY,
        children=[bolt, washer],
    )

    # Create the main assembly
    main_assy = BomNode(
        part_number="MAIN-ASS-001",
        description="Main Aerial Assembly",
        model_no="APX-5000",
        rev_level="C",
        level=0,
        qty_per=1,
        qty_required=5,
        on_hand=0,
        effective_available=0,
        part_assy="A",
        locate="",
        uom="EA",
        item_number="0000",
        refdesmemo="",
        net_needed=5,
        ticket_type=TicketType.ASSEMBLY,
        children=[sub_assy, plate],
    )

    return main_assy


def test_generate_work_order_creates_file(temp_output_dir, sample_bom_node, sample_aerial):
    """Test that generate_work_order creates a PDF file."""
    filepath = generate_work_order(sample_bom_node, sample_aerial, temp_output_dir)

    assert os.path.exists(filepath)
    assert filepath.endswith(".pdf")
    assert os.path.getsize(filepath) > 0


def test_printed_work_order_preserves_fractional_usage_and_stock(temp_output_dir, sample_bom_node, sample_aerial):
    from pypdf import PdfReader

    sample_bom_node.net_needed = 50
    child = sample_bom_node.children[0]
    child.qty_per = 0.140001
    child.on_hand = -0.125
    path = generate_work_order(sample_bom_node, sample_aerial, temp_output_dir)
    cells = {line.strip() for page in PdfReader(path).pages for line in page.extract_text().splitlines()}
    assert {"0.140001", "7.00005", "-0.125"}.issubset(cells)


def test_every_work_order_page_labels_the_aerial_serial_independently_of_the_sales_order(
    temp_output_dir, sample_bom_node, sample_aerial
):
    from dataclasses import replace

    from pypdf import PdfReader

    def read_header(page, number, order):
        positions = {}

        def capture(text, _page, matrix, _font, _size):
            if text.strip() in {"Aerial", "Sales Order", number, order}:
                positions.setdefault(text.strip(), []).append(matrix[4:6])

        page.extract_text(visitor_text=capture)
        return positions

    # The same assembly can be printed for several aerials and may run onto
    # another page. A loose substring check would also pass for swapped fields.
    for number, order, rows in [
        ("000017", "000071", 1),
        ("DEMO-017", "SO-017", 42),
        ("DEMO (071)", "SO-017", 67),
    ]:
        aerial = replace(sample_aerial, part_number=number, sales_order=order)
        leaf = sample_bom_node.children[0]
        sample_bom_node.children = [replace(leaf, item_number=str(i + 1)) for i in range(rows)]
        path = generate_work_order(sample_bom_node, aerial, temp_output_dir)
        pages = PdfReader(path).pages
        assert (len(pages) > 1) == (rows > 1)
        for page in pages:
            positions = read_header(page, number, order)
            for label, value in [("Aerial", number), ("Sales Order", order)]:
                [(left, top)] = positions[label]
                [(x, y)] = positions[value]
                assert x == pytest.approx(left)
                assert 0 < top - y < 24
            assert positions["Aerial"][0][0] > positions["Sales Order"][0][0]


def test_generate_work_order_filename_format(temp_output_dir, sample_bom_node, sample_aerial):
    """Test that the work order PDF has the correct filename format."""
    filepath = generate_work_order(sample_bom_node, sample_aerial, temp_output_dir)
    filename = os.path.basename(filepath)

    assert filename.startswith("WO_")
    assert "MAIN-ASS-001" in filename
    assert "RevC" in filename


def test_generate_work_order_content(temp_output_dir, sample_bom_node, sample_aerial):
    """Test that the work order PDF contains expected content."""
    filepath = generate_work_order(sample_bom_node, sample_aerial, temp_output_dir)

    # Verify file can be read and has reasonable size
    assert os.path.getsize(filepath) > 2000  # PDFs are typically > 2KB


def test_generated_pdfs_do_not_include_builder_footer_text(temp_output_dir, sample_bom_node, sample_aerial):
    """Generated PDFs should no longer include the legacy builder footer tagline."""
    from pypdf import PdfReader

    paths = [
        generate_work_order(sample_bom_node, sample_aerial, temp_output_dir),
        generate_cover_page([sample_aerial.part_number], sample_aerial.customer_name, temp_output_dir),
        generate_blank_shortage_template(temp_output_dir, [sample_aerial.part_number]),
        generate_section_divider("WELD", temp_output_dir, work_orders=[{"part_number": "P1", "description": "Test"}]),
    ]
    for path in paths:
        text = "\n".join(page.extract_text() or "" for page in PdfReader(path).pages)
        assert "Generated by Aerial Book Builder" not in text


def test_work_order_is_landscape(temp_output_dir, sample_bom_node, sample_aerial):
    """Test that the generated work order PDF has landscape page dimensions."""
    from pypdf import PdfReader

    filepath = generate_work_order(sample_bom_node, sample_aerial, temp_output_dir)
    reader = PdfReader(filepath)

    assert len(reader.pages) >= 1
    page = reader.pages[0]
    width = float(page.mediabox.width)
    height = float(page.mediabox.height)

    # Landscape means width > height
    assert width > height, f"Expected landscape (width > height), got {width} x {height}"


def test_generate_section_divider_creates_file(temp_output_dir):
    """Test that generate_section_divider creates a PDF file."""
    filepath = generate_section_divider("WELD", temp_output_dir)

    assert os.path.exists(filepath)
    assert filepath.endswith(".pdf")
    assert os.path.getsize(filepath) > 0


def test_generate_section_divider_filename_format(temp_output_dir):
    """Test that the section divider PDF has the correct filename format."""
    filepath = generate_section_divider("FAB", temp_output_dir)
    filename = os.path.basename(filepath)

    assert filename.startswith("DIVIDER_")
    assert "FAB" in filename


def test_generate_section_divider_multiple_sections(temp_output_dir):
    """Test generating dividers for multiple sections."""
    sections = ["WELD", "FAB", "ASSEMBLY"]
    filepaths = []

    for section in sections:
        filepath = generate_section_divider(section, temp_output_dir)
        filepaths.append(filepath)
        assert os.path.exists(filepath)
        assert os.path.getsize(filepath) > 0

    # All files should be different
    assert len(set(filepaths)) == len(filepaths)


def test_generate_section_divider_is_landscape(temp_output_dir):
    """Test that the section divider PDF has landscape page dimensions."""
    from pypdf import PdfReader

    filepath = generate_section_divider("WELD", temp_output_dir)
    reader = PdfReader(filepath)

    page = reader.pages[0]
    width = float(page.mediabox.width)
    height = float(page.mediabox.height)

    assert width > height, f"Expected landscape (width > height), got {width} x {height}"


# --- New Phase 5.1 tests ---


class TestCoverPage:
    """Tests for the new cover page generator."""

    def test_cover_page_has_serial_title(self, temp_output_dir):
        """Cover page should be generated with serial numbers."""
        filepath = generate_cover_page(
            ["UTLN34088", "UTLN34089"],
            "Equipment Innovators, Inc.",
            temp_output_dir,
        )
        assert os.path.exists(filepath)
        assert os.path.basename(filepath) == "COVER.pdf"
        assert os.path.getsize(filepath) > 0

    def test_cover_page_is_portrait(self, temp_output_dir):
        """Cover page should be portrait orientation (binder cover)."""
        from pypdf import PdfReader

        filepath = generate_cover_page(["SN-001"], "Customer", temp_output_dir)
        reader = PdfReader(filepath)
        page = reader.pages[0]
        width = float(page.mediabox.width)
        height = float(page.mediabox.height)
        assert height > width

    def test_cover_page_trims_customer_name(self, temp_output_dir):
        """Cover page should trim customer name before comma/newline."""
        # This tests that the function doesn't crash with commas/newlines
        filepath = generate_cover_page(
            ["SN-001"],
            "Acme Corp, Division of BigCo\nAttn: John",
            temp_output_dir,
        )
        assert os.path.exists(filepath)
        assert os.path.getsize(filepath) > 0

    def test_cover_page_single_serial(self, temp_output_dir):
        """Cover page works with a single serial number."""
        filepath = generate_cover_page(["UTLN34088"], "Customer A", temp_output_dir)
        assert os.path.exists(filepath)

    def test_cover_page_supports_custom_subtitle_and_reference(self, temp_output_dir):
        """Cover page should render custom subtitle/reference metadata lines."""
        from pypdf import PdfReader

        filepath = generate_cover_page(
            ["PN-1001"],
            "Customer A",
            temp_output_dir,
            book_subtitle="PART ORDER",
            reference_line="Aerial Reference: N/A",
        )
        reader = PdfReader(filepath)
        text = "\n".join(page.extract_text() or "" for page in reader.pages)
        assert "PART ORDER" in text
        assert "Aerial Reference: N/A" in text


class TestWorkOrderColumnsCleaned:
    """Tests for the cleaned work order columns."""

    def test_work_order_columns_cleaned(self, temp_output_dir, sample_bom_node, sample_aerial):
        """Work order should generate without crashing (columns changed)."""
        filepath = generate_work_order(sample_bom_node, sample_aerial, temp_output_dir)
        assert os.path.exists(filepath)
        assert os.path.getsize(filepath) > 2000

    def test_work_order_with_string_ticket_type(self, temp_output_dir, sample_aerial):
        """Work order should handle string ticket_type (user-created types)."""
        node = BomNode(
            part_number="CUSTOM-001",
            description="Custom Assembly",
            model_no="",
            rev_level="A",
            level=0,
            qty_per=1,
            qty_required=1,
            on_hand=0,
            effective_available=0,
            part_assy="A",
            locate="",
            uom="EA",
            item_number="0001",
            refdesmemo="",
            net_needed=1,
            ticket_type="LASER_CUT",
            children=[],
        )
        filepath = generate_work_order(node, sample_aerial, temp_output_dir)
        assert os.path.exists(filepath)


class TestDescriptionStripsLeadingBullets:
    """Tests for bullet/asterisk stripping from descriptions."""

    def test_description_strips_leading_bullets(self, temp_output_dir, sample_aerial):
        """Descriptions with leading *, bullet, or . should have them stripped."""
        node = BomNode(
            part_number="STRIP-001",
            description="* Leading asterisk item",
            model_no="",
            rev_level="A",
            level=0,
            qty_per=1,
            qty_required=1,
            on_hand=0,
            effective_available=0,
            part_assy="A",
            locate="",
            uom="EA",
            item_number="0001",
            refdesmemo="",
            net_needed=1,
            ticket_type=TicketType.WELD,
            children=[
                BomNode(
                    part_number="CHILD-001",
                    description="\u2022 Bulleted child description",
                    model_no="",
                    rev_level="A",
                    level=1,
                    qty_per=2,
                    qty_required=2,
                    on_hand=5,
                    effective_available=3,
                    part_assy="P",
                    locate="BIN-01",
                    uom="EA",
                    item_number="1",
                    refdesmemo="",
                    net_needed=0,
                    ticket_type=TicketType.PURCHASED,
                    children=[],
                ),
                BomNode(
                    part_number="CHILD-002",
                    description=". Dotted child description",
                    model_no="",
                    rev_level="A",
                    level=1,
                    qty_per=1,
                    qty_required=1,
                    on_hand=0,
                    effective_available=0,
                    part_assy="P",
                    locate="BIN-02",
                    uom="EA",
                    item_number="2",
                    refdesmemo="",
                    net_needed=1,
                    ticket_type=TicketType.PURCHASED,
                    children=[],
                ),
            ],
        )
        # Should not crash — the stripping happens inside generate_work_order
        filepath = generate_work_order(node, sample_aerial, temp_output_dir)
        assert os.path.exists(filepath)
        assert os.path.getsize(filepath) > 2000


class TestExpandedBom:
    """Tests for the expanded BOM generator."""

    def test_expanded_bom_renders_recursive_tree(self, temp_output_dir, sample_bom_node):
        """Expanded BOM should create a PDF with recursive children."""
        filepath = generate_expanded_bom(sample_bom_node, temp_output_dir)
        assert os.path.exists(filepath)
        assert os.path.getsize(filepath) > 1000
        assert "EXPANDED_BOM_MAIN-ASS-001" in os.path.basename(filepath)

    def test_expanded_bom_is_landscape(self, temp_output_dir, sample_bom_node):
        """Expanded BOM should be landscape orientation."""
        from pypdf import PdfReader

        filepath = generate_expanded_bom(sample_bom_node, temp_output_dir)
        reader = PdfReader(filepath)
        page = reader.pages[0]
        width = float(page.mediabox.width)
        height = float(page.mediabox.height)
        assert width > height

    def test_expanded_bom_with_no_children(self, temp_output_dir):
        """Expanded BOM for a node with no children should still generate."""
        node = BomNode(
            part_number="LEAF-001",
            description="Leaf Part",
            model_no="",
            rev_level="A",
            level=0,
            qty_per=1,
            qty_required=1,
            on_hand=0,
            effective_available=0,
            part_assy="P",
            locate="",
            uom="EA",
            item_number="0001",
            refdesmemo="",
            net_needed=1,
            ticket_type=TicketType.PURCHASED,
            children=[],
        )
        filepath = generate_expanded_bom(node, temp_output_dir)
        assert os.path.exists(filepath)

    def test_expanded_bom_includes_top_level_comments_only(self, temp_output_dir):
        """Expanded BOM should render only top-level comments (after table)."""
        from pypdf import PdfReader

        child = BomNode(
            part_number="CHILD-COMMENT-001",
            description="Commented Child Part",
            model_no="",
            rev_level="A",
            level=1,
            qty_per=1,
            qty_required=1,
            on_hand=0,
            effective_available=0,
            part_assy="P",
            locate="BIN-01",
            uom="EA",
            item_number="0001",
            refdesmemo="Child refdes memo should not render in expanded table",
            net_needed=1,
            ticket_type=TicketType.PURCHASED,
            children=[],
            comment="Child part comment should not render in expanded table",
        )
        root = BomNode(
            part_number="ROOT-COMMENT-001",
            description="Root Assembly",
            model_no="",
            rev_level="A",
            level=0,
            qty_per=1,
            qty_required=1,
            on_hand=0,
            effective_available=0,
            part_assy="A",
            locate="",
            uom="EA",
            item_number="0000",
            refdesmemo="REFERENCE ELECTRICAL SCHEMATIC 1539.",
            net_needed=1,
            ticket_type=TicketType.ASSEMBLY,
            children=[child],
            comment="INSTALL START AND STOP RELAYS FOR GM AND FORD UTLN35A HE HYDRAULICS.",
        )

        filepath = generate_expanded_bom(root, temp_output_dir)
        reader = PdfReader(filepath)
        text = "\n".join(page.extract_text() or "" for page in reader.pages)
        assert "BOM Comments:" in text
        assert "REFERENCE ELECTRICAL SCHEMATIC 1539." in text
        assert "INSTALL START AND STOP RELAYS FOR GM AND FORD UTLN35A HE HYDRAULICS." in text
        assert "Child refdes memo should not render in expanded table" not in text
        assert "Child part comment should not render in expanded table" not in text


class TestShipoutBom:
    """Tests for shipout BOM generation."""

    def test_shipout_bom_includes_comments(self, temp_output_dir):
        from pypdf import PdfReader

        assembly = BomNode(
            part_number="SHIP-ASSY-001",
            description="Shipout Kit Assembly",
            model_no="",
            rev_level="A",
            level=0,
            qty_per=1,
            qty_required=1,
            on_hand=0,
            effective_available=0,
            part_assy="A",
            locate="SHIP",
            uom="EA",
            item_number="0000",
            refdesmemo="",
            net_needed=1,
            ticket_type=TicketType.ASSEMBLY,
            children=[
                BomNode(
                    part_number="SHIP-CHILD-001",
                    description="Packed Hardware",
                    model_no="",
                    rev_level="A",
                    level=1,
                    qty_per=1,
                    qty_required=1,
                    on_hand=5,
                    effective_available=5,
                    part_assy="P",
                    locate="SHIP",
                    uom="EA",
                    item_number="0001",
                    refdesmemo="Pack in box A",
                    net_needed=0,
                    ticket_type=TicketType.PURCHASED,
                    children=[],
                    comment="Include install sheet",
                ),
            ],
        )

        filepath = generate_shipout_bom(assembly, temp_output_dir)
        reader = PdfReader(filepath)
        text = "\n".join(page.extract_text() or "" for page in reader.pages)
        assert "Pack in box A" in text
        assert "Include install sheet" in text


class TestBlankShortageTemplate:
    """Tests for the blank shortage template generator."""

    def test_blank_shortage_template_creates_file(self, temp_output_dir):
        """Blank shortage template should create a PDF."""
        filepath = generate_blank_shortage_template(temp_output_dir)
        assert os.path.exists(filepath)
        assert filepath.endswith(".pdf")
        assert os.path.getsize(filepath) > 0

    def test_blank_shortage_template_is_portrait(self, temp_output_dir):
        """Blank shortage template should be portrait (handwriting space)."""
        from pypdf import PdfReader

        filepath = generate_blank_shortage_template(temp_output_dir)
        reader = PdfReader(filepath)
        page = reader.pages[0]
        width = float(page.mediabox.width)
        height = float(page.mediabox.height)
        assert height > width


class TestMasterBomPulledColumn:
    """Tests for the master BOM Pulled column addition."""

    def test_master_bom_creates_file(self, temp_output_dir, sample_aerial):
        """Master BOM should still create a valid PDF."""
        tree = [
            BomNode(
                "P-001", "Assembly Part", "", "A", 0, 1, 1, 0, 0, "A", "WLD", "EA", "0001", "", 1, TicketType.WELD, []
            ),
        ]
        filepath = generate_master_bom(tree, sample_aerial, temp_output_dir)
        assert os.path.exists(filepath)
        assert os.path.getsize(filepath) > 1000

    def test_master_bom_suffix_generates_distinct_files(self, temp_output_dir, sample_aerial):
        """Suffixes should avoid filename collisions in multi-unit runs."""
        tree = [
            BomNode(
                "P-001", "Assembly Part", "", "A", 0, 1, 1, 0, 0, "A", "WLD", "EA", "0001", "", 1, TicketType.WELD, []
            ),
        ]
        p1 = generate_master_bom(tree, sample_aerial, temp_output_dir, filename_suffix="UTLN34088")
        p2 = generate_master_bom(tree, sample_aerial, temp_output_dir, filename_suffix="UTLN34089")
        assert os.path.exists(p1)
        assert os.path.exists(p2)
        assert os.path.basename(p1) != os.path.basename(p2)
