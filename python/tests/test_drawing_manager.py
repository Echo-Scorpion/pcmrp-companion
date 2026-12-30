"""Tests for DrawingManager and its drawing-file helpers."""

import tempfile
from pathlib import Path

import pytest

pytest.importorskip("pypdf", reason="pypdf required for drawing manager tests")

from pypdf import PdfWriter

from book_builder.document_drawing import print_part
from book_builder.drawing_manager import DrawingManager, extract_part_number
from book_builder.production_catalog import PrintResolver
from pcmrp.models import BomNode, TicketType


def _make_node(
    part_number: str = "TEST001",
    description: str = "WIDGET",
    locate: str = "PLT",
    **overrides,
) -> BomNode:
    """Create a minimal BomNode for testing."""
    node = BomNode(
        part_number=part_number,
        description=description,
        model_no="",
        rev_level="",
        level=0,
        qty_per=1,
        qty_required=1,
        on_hand=0,
        effective_available=0,
        part_assy="A",
        locate=locate,
        uom="EA",
        item_number="0001",
        refdesmemo="",
        net_needed=1,
        ticket_type=TicketType.FAB,
    )
    # Apply any overrides (e.g. override_has_print, override_print_file)
    for key, value in overrides.items():
        setattr(node, key, value)
    return node


class TestDrawingManager:
    """Tests for DrawingManager."""

    def test_exact_match(self):
        """PDF named exactly PARTNO.pdf is found."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "PARTNO.pdf"
            pdf_path.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("PARTNO")
            assert result is not None
            assert result.name == "PARTNO.pdf"

    def test_case_insensitive(self):
        """PDF named partno.pdf is found for PARTNO lookup."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "partno.pdf"
            pdf_path.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("PARTNO")
            assert result is not None
            assert result.name == "partno.pdf"

    def test_raw_material_purchased_excluded(self):
        """Purchased raw material returns None (no drawing needed)."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "RAW001.pdf"
            writer = PdfWriter()
            writer.add_blank_page(612, 792)
            writer.write(pdf_path)
            node = _make_node(
                part_number="RAW001",
                description="PLATE 1/4",
                ticket_type=TicketType.PURCHASED,
                part_assy="P",
            )
            mgr = PrintResolver(tmpdir)
            result = mgr.resolve(print_part(node))
            assert result.files == () and result.exclusion is not None

    def test_raw_material_description_fab_not_excluded(self):
        """FAB assembly with raw-material-like description still gets drawing."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "FAB001.pdf"
            writer = PdfWriter()
            writer.add_blank_page(612, 792)
            writer.write(pdf_path)
            node = _make_node(
                part_number="FAB001",
                description="PLATE, MOUNTING BRACKET",
                ticket_type=TicketType.FAB,
            )
            mgr = PrintResolver(tmpdir)
            result = mgr.resolve(print_part(node))
            assert result.files and result.exclusion is None

    def test_missing_drawing(self):
        """Part number with no matching PDF returns None."""
        with tempfile.TemporaryDirectory() as tmpdir:
            # Create a different PDF so the directory is not empty
            (Path(tmpdir) / "OTHER.pdf").touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("NONEXISTENT")
            assert result is None

    def test_none_path(self):
        """DrawingManager(None) always returns None."""
        mgr = DrawingManager(None)
        assert mgr.find_drawing("ANYTHING") is None
        assert mgr.has_drawing("ANYTHING") is False

    def test_override_has_print_false(self):
        """Node with override_has_print=False returns None even when PDF exists."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "PART123.pdf"
            writer = PdfWriter()
            writer.add_blank_page(612, 792)
            writer.write(pdf_path)
            node = _make_node(
                part_number="PART123",
                override_has_print=False,
            )
            mgr = PrintResolver(tmpdir)
            result = mgr.resolve(print_part(node))
            assert result.files == () and result.exclusion is not None

    def test_override_print_file(self):
        """Node with override_print_file uses custom filename for lookup."""
        with tempfile.TemporaryDirectory() as tmpdir:
            # Create the custom PDF, not the original part number PDF
            custom_pdf = Path(tmpdir) / "CUSTOM.pdf"
            writer = PdfWriter()
            writer.add_blank_page(612, 792)
            writer.write(custom_pdf)
            node = _make_node(
                part_number="ORIG001",
                override_print_file="CUSTOM.pdf",
            )
            mgr = PrintResolver(tmpdir)
            result = mgr.resolve(print_part(node))
            assert result.files and result.exclusion is None
            assert Path(result.files[0]).name == "CUSTOM.pdf"

    def test_has_drawing_returns_bool(self):
        """has_drawing returns True when drawing exists, False otherwise."""
        with tempfile.TemporaryDirectory() as tmpdir:
            (Path(tmpdir) / "EXISTS.pdf").touch()
            mgr = DrawingManager(tmpdir)
            assert mgr.has_drawing("EXISTS") is True
            assert mgr.has_drawing("NOPE") is False

    def test_nonexistent_path(self, tmp_path):
        """DrawingManager with a nonexistent path returns None."""
        mgr = DrawingManager(str(tmp_path / "no-drawings-here"))
        assert mgr.find_drawing("ANYTHING") is None

    def test_lazy_index(self):
        """Index is not built until find_drawing is called."""
        with tempfile.TemporaryDirectory() as tmpdir:
            mgr = DrawingManager(tmpdir)
            # Index should be None before first access
            assert mgr._index is None
            mgr.find_drawing("TEST")
            # Index should be built after first access
            assert mgr._index is not None


class TestDrawingManagerPrefixMatch:
    """Tests for extract_part_number-based matching in DrawingManager.

    After fixing Bug #8, the third pass uses extract_part_number() instead of
    naive stem.split('-')[0]. Files with non-AutoCAD suffixes (e.g.
    UTLN34085-MAIN-FRAME.pdf) are NOT indexed under the first dash-token.
    These files require an exact or supported AutoCAD-suffix match.
    """

    def test_non_autocad_dash_suffix_not_indexed(self):
        """PDF named UTLN34085-MAIN-FRAME.pdf is NOT found by UTLN34085.

        The suffix '-MAIN-FRAME' is not an AutoCAD suffix, so
        extract_part_number returns the full stem, so the file does not match.
        """
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "UTLN34085-MAIN-FRAME.pdf"
            pdf_path.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("UTLN34085")
            assert result is None

    def test_non_autocad_space_suffix_not_indexed(self):
        """PDF named 'UTLN34085 MAIN FRAME.pdf' is NOT found by UTLN34085."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "UTLN34085 MAIN FRAME.pdf"
            pdf_path.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("UTLN34085")
            assert result is None

    def test_autocad_suffix_still_matched(self):
        """PDF with AutoCAD suffix like UTLN34085-Layout2.pdf IS found."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "utln34085-Layout2.pdf"
            pdf_path.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("UTLN34085")
            assert result is not None

    def test_exact_and_suffix_match_produces_multipage(self):
        """When exact and AutoCAD-suffix file both map to same key, a list is returned."""
        with tempfile.TemporaryDirectory() as tmpdir:
            exact_pdf = Path(tmpdir) / "UTLN34085.pdf"
            exact_pdf.touch()
            suffix_pdf = Path(tmpdir) / "UTLN34085-Layout2.pdf"
            suffix_pdf.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("UTLN34085")
            assert result is not None
            # Both files map to "UTLN34085": exact from pass 1, suffix-stripped from pass 2
            assert isinstance(result, list)
            names = {p.name for p in result}
            assert "UTLN34085.pdf" in names
            assert "UTLN34085-Layout2.pdf" in names

    def test_prefix_match_no_false_positives(self):
        """A file should not match a different part number."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf_path = Path(tmpdir) / "UTLN34085-Layout2.pdf"
            pdf_path.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("UTLN34086")
            assert result is None

    def test_non_autocad_files_not_indexed_by_dash_prefix(self):
        """Two files with non-AutoCAD suffixes do not produce prefix entries."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf1 = Path(tmpdir) / "UTLN34085-FRAME.pdf"
            pdf1.touch()
            pdf2 = Path(tmpdir) / "UTLN34085-BRACKET.pdf"
            pdf2.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("UTLN34085")
            assert result is None


class TestExtractPartNumber:
    """Tests for AutoCAD Batch Plot suffix stripping."""

    def test_simple_layout_suffix(self):
        assert extract_part_number("434910-Layout2") == "434910"

    def test_part_number_with_dash(self):
        assert extract_part_number("701-0868-Layout2") == "701-0868"

    def test_page_suffix(self):
        assert extract_part_number("700282-Page 1") == "700282"

    def test_drawing_suffix(self):
        assert extract_part_number("700182-Drawing") == "700182"

    def test_instructions_layout_suffix(self):
        assert extract_part_number("702526 - Instructions-Layout") == "702526"

    def test_chained_suffixes(self):
        assert extract_part_number("702136-Layout3-Layout2") == "702136"

    def test_nested_layout_suffix(self):
        assert extract_part_number("703299-Layout1-Layout") == "703299"

    def test_no_suffix(self):
        assert extract_part_number("434910") == "434910"

    def test_case_insensitive(self):
        assert extract_part_number("434910-layout2") == "434910"

    def test_three_segment_part_with_suffix(self):
        assert extract_part_number("751-0143-Layout2") == "751-0143"

    def test_page_2_suffix(self):
        assert extract_part_number("700282-Page 2") == "700282"

    def test_layout_no_number(self):
        assert extract_part_number("500280-Layout") == "500280"

    def test_instructions_layout_with_spaces(self):
        assert extract_part_number("703021 - Instructions-Layout") == "703021"

    def test_empty_result_returns_original(self):
        """If stripping would produce empty string, return original."""
        assert extract_part_number("-Layout2") == "-Layout2"

    def test_five_digit_dashed_part(self):
        assert extract_part_number("701-1031-Layout2") == "701-1031"

    def test_four_digit_dashed_part(self):
        assert extract_part_number("701-1794-Layout2") == "701-1794"

    def test_dashed_part_no_suffix(self):
        """Plain dashed part number with no AutoCAD suffix passes through."""
        assert extract_part_number("751-0819") == "751-0819"

    def test_dashed_part_with_layout_suffix(self):
        """Dashed part number with Layout suffix is stripped correctly."""
        assert extract_part_number("701-0868-Layout2") == "701-0868"


class TestDrawingManagerThirdPassFix:
    """Tests for the fixed third pass using extract_part_number."""

    def test_dashed_filename_not_broken_by_naive_split(self):
        """File '751-0819-MAIN-FRAME.pdf' should NOT index under '751' alone.

        The old code used stem.split('-')[0] which would produce '751'.
        The fix uses extract_part_number which preserves dashes in part numbers.
        """
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf = Path(tmpdir) / "751-0819-MAIN-FRAME.pdf"
            pdf.touch()
            mgr = DrawingManager(tmpdir)
            # extract_part_number("751-0819-MAIN-FRAME") returns "751-0819-MAIN-FRAME"
            # (no AutoCAD suffix) so clean == key, third pass does nothing.
            # The file should NOT be indexed under "751".
            result = mgr.find_drawing("751")
            assert result is None

    def test_dashed_layout_file_indexed_correctly(self):
        """File '751-0819-Layout2.pdf' indexes under '751-0819' via second pass."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf = Path(tmpdir) / "751-0819-Layout2.pdf"
            pdf.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("751-0819")
            assert result is not None
            assert result.name == "751-0819-Layout2.pdf"

    def test_find_drawing_dashed_part_returns_path(self):
        """find_drawing with a dashed part number returns the correct Path."""
        with tempfile.TemporaryDirectory() as tmpdir:
            pdf = Path(tmpdir) / "701-0868-Layout2.pdf"
            pdf.touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("701-0868")
            assert result is not None
            assert isinstance(result, Path)
            assert result.name == "701-0868-Layout2.pdf"


class TestDrawingManagerSuffixIndex:
    """Tests for DrawingManager indexing with AutoCAD suffix stripping."""

    def test_dashed_part_number_matched(self):
        """Part number 701-0868 found from file 701-0868-Layout2.pdf."""
        with tempfile.TemporaryDirectory() as tmpdir:
            (Path(tmpdir) / "701-0868-Layout2.pdf").touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("701-0868")
            assert result is not None
            assert result.name == "701-0868-Layout2.pdf"

    def test_multi_page_drawing_returns_list(self):
        """Multiple pages for same part return a list."""
        with tempfile.TemporaryDirectory() as tmpdir:
            (Path(tmpdir) / "700282-Page 1.pdf").touch()
            (Path(tmpdir) / "700282-Page 2.pdf").touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("700282")
            assert result is not None
            assert isinstance(result, list)
            assert len(result) == 2

    def test_single_file_returns_path(self):
        """Single file for a part returns a Path, not a list."""
        with tempfile.TemporaryDirectory() as tmpdir:
            (Path(tmpdir) / "434910-Layout2.pdf").touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("434910")
            assert result is not None
            assert isinstance(result, Path)

    def test_chained_suffix_indexed(self):
        """702136-Layout3-Layout2.pdf indexed under 702136."""
        with tempfile.TemporaryDirectory() as tmpdir:
            (Path(tmpdir) / "702136-Layout3-Layout2.pdf").touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("702136")
            assert result is not None

    def test_instructions_layout_indexed(self):
        """702526 - Instructions-Layout.pdf indexed under 702526."""
        with tempfile.TemporaryDirectory() as tmpdir:
            (Path(tmpdir) / "702526 - Instructions-Layout.pdf").touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("702526")
            assert result is not None

    def test_drawing_suffix_indexed(self):
        """700182-Drawing.pdf indexed under 700182."""
        with tempfile.TemporaryDirectory() as tmpdir:
            (Path(tmpdir) / "700182-Drawing.pdf").touch()
            mgr = DrawingManager(tmpdir)
            result = mgr.find_drawing("700182")
            assert result is not None

    def test_has_drawing_with_suffix(self):
        """has_drawing works with suffix-stripped filenames."""
        with tempfile.TemporaryDirectory() as tmpdir:
            (Path(tmpdir) / "701-0868-Layout2.pdf").touch()
            mgr = DrawingManager(tmpdir)
            assert mgr.has_drawing("701-0868") is True
            assert mgr.has_drawing("NONEXISTENT") is False


@pytest.mark.parametrize("order", ["forward", "reverse", "rotated"])
def test_packet_order_is_independent_of_directory_enumeration(tmp_path, monkeypatch, order):
    names = [
        "701-0868-Page 10.pdf",
        "701-0868-Instructions-Layout10.pdf",
        "701-0868-Page 2.pdf",
        "701-0868.pdf",
        "701-0868-Layout2.pdf",
        "701-0868-Instructions-Layout2.pdf",
        "701-0868-Page 02.pdf",
    ]
    paths = [tmp_path / name for name in names]
    for path in paths:
        path.touch()
    arranged = paths if order == "forward" else list(reversed(paths)) if order == "reverse" else paths[3:] + paths[:3]
    original = Path.iterdir
    monkeypatch.setattr(Path, "iterdir", lambda folder: iter(arranged) if folder == tmp_path else original(folder))
    actual = DrawingManager(str(tmp_path)).find_drawing("701-0868")
    assert [path.name for path in actual] == [
        "701-0868.pdf",
        "701-0868-Layout2.pdf",
        "701-0868-Page 02.pdf",
        "701-0868-Page 2.pdf",
        "701-0868-Page 10.pdf",
        "701-0868-Instructions-Layout2.pdf",
        "701-0868-Instructions-Layout10.pdf",
    ]
