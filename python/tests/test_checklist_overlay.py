"""Tests for checklist PDF overlay stamping."""

import os

import pytest

pytest.importorskip("pypdf", reason="pypdf required for checklist overlay tests")
pytest.importorskip("reportlab", reason="reportlab required for checklist overlay tests")

from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

from book_builder.checklist_manager import (
    SERIAL_POSITIONS,
    ChecklistManager,
)


@pytest.fixture
def tmp_templates(tmp_path):
    """Create a temporary templates directory with a dummy PDF checklist."""
    checklist_dir = tmp_path / "Production Checklists"
    checklist_dir.mkdir()
    return tmp_path


def _create_dummy_pdf(path, text="Template Page"):
    """Create a minimal valid PDF file for testing."""
    c = canvas.Canvas(str(path), pagesize=letter)
    c.setFont("Helvetica", 14)
    c.drawString(72, 700, text)
    c.save()


class TestStampCreatesValidPdf:
    def test_stamp_creates_pdf(self, tmp_templates, tmp_path):
        """Verify stamp_serial_on_pdf creates a valid output PDF."""
        checklist_dir = tmp_templates / "Production Checklists"
        template_pdf = checklist_dir / "UTLN35A & UVN35A Production Checklist.pdf"
        _create_dummy_pdf(template_pdf, "UTLN35A Checklist")

        mgr = ChecklistManager(str(tmp_templates))
        output_dir = str(tmp_path / "output")
        os.makedirs(output_dir)

        result = mgr.fill_checklist("UTLN35A", "UTLN35A-1234", output_dir)

        assert result is not None
        assert result.endswith(".pdf")
        assert os.path.exists(result)

        # Verify output is a valid PDF with at least one page
        reader = PdfReader(result)
        assert len(reader.pages) >= 1

    def test_stamp_multi_page_template(self, tmp_templates, tmp_path):
        """Verify overlay is applied to multi-page templates."""
        checklist_dir = tmp_templates / "Production Checklists"
        template_pdf = checklist_dir / "UTLN41 & UTLN46 Production Checklist.pdf"

        # Create a 2-page template
        writer = PdfWriter()
        for page_text in ["Page 1", "Page 2"]:
            from io import BytesIO

            buf = BytesIO()
            c = canvas.Canvas(buf, pagesize=letter)
            c.drawString(72, 700, page_text)
            c.save()
            buf.seek(0)
            reader = PdfReader(buf)
            writer.add_page(reader.pages[0])
        with open(str(template_pdf), "wb") as f:
            writer.write(f)

        mgr = ChecklistManager(str(tmp_templates))
        output_dir = str(tmp_path / "output")
        os.makedirs(output_dir)

        result = mgr.fill_checklist("UTLN41", "UTLN41-5678", output_dir)
        assert result is not None
        reader = PdfReader(result)
        assert len(reader.pages) == 2


class TestStampContainsSerial:
    def test_stamp_contains_serial(self, tmp_path):
        """Verify the serial number text appears in the output PDF."""
        template_pdf = tmp_path / "template.pdf"
        _create_dummy_pdf(template_pdf)

        output_path = str(tmp_path / "stamped.pdf")
        serial = "UTLN35A-9999"

        ChecklistManager.stamp_serial_on_pdf(str(template_pdf), serial, output_path)

        assert os.path.exists(output_path)

        # Extract text from the output PDF to verify serial is present
        reader = PdfReader(output_path)
        page_text = reader.pages[0].extract_text()
        assert serial in page_text

    def test_stamp_custom_position(self, tmp_path):
        """Verify custom position parameter is accepted and produces valid output."""
        template_pdf = tmp_path / "template.pdf"
        _create_dummy_pdf(template_pdf)

        output_path = str(tmp_path / "stamped_custom.pdf")
        serial = "CUSTOM-POS-001"

        result = ChecklistManager.stamp_serial_on_pdf(str(template_pdf), serial, output_path, position=(100, 500))

        assert result == output_path
        assert os.path.exists(output_path)
        reader = PdfReader(output_path)
        page_text = reader.pages[0].extract_text()
        assert serial in page_text


class TestFallbackToDocx:
    @pytest.mark.skipif(
        os.environ.get("PCMRP_TEST_WORD_COM") != "1",
        reason="Word COM integration requires PCMRP_TEST_WORD_COM=1 and installed Word",
    )
    def test_falls_back_to_docx_when_no_pdf(self, tmp_templates, tmp_path):
        """When no .pdf template exists but .docx does, converts to PDF via Word COM."""
        checklist_dir = tmp_templates / "Production Checklists"

        # Create a minimal .docx template (no PDF)
        from docx import Document

        doc = Document()
        doc.add_paragraph("S/N: UTLN34088")
        docx_path = checklist_dir / "UTLN35A & UVN35A Production Checklist.docx"
        doc.save(str(docx_path))

        mgr = ChecklistManager(str(tmp_templates))
        output_dir = str(tmp_path / "output")
        os.makedirs(output_dir)

        result = mgr.fill_checklist("UTLN35A", "UTLN35A-DOCX", output_dir)

        assert result is not None
        assert result.endswith(".pdf")
        assert os.path.exists(result)
        text = "\n".join(page.extract_text() for page in PdfReader(result).pages)
        assert "UTLN35A-DOCX" in text
        assert "UTLN34088" not in text

    def test_returns_none_when_no_template(self, tmp_templates, tmp_path):
        """Returns None when neither .pdf nor .docx template exists."""
        mgr = ChecklistManager(str(tmp_templates))
        output_dir = str(tmp_path / "output")
        os.makedirs(output_dir)

        result = mgr.fill_checklist("UTLN35A", "UTLN35A-NONE", output_dir)
        assert result is None

    def test_returns_none_for_unknown_model(self, tmp_templates, tmp_path):
        """Returns None for a model prefix not in the registry."""
        mgr = ChecklistManager(str(tmp_templates))
        output_dir = str(tmp_path / "output")
        os.makedirs(output_dir)

        result = mgr.fill_checklist("UNKNOWN_MODEL", "SN-0000", output_dir)
        assert result is None

    def test_prefers_pdf_over_docx(self, tmp_templates, tmp_path):
        """When both .pdf and .docx exist, prefers PDF overlay."""
        checklist_dir = tmp_templates / "Production Checklists"

        # Create both formats
        pdf_path = checklist_dir / "UTLN35A & UVN35A Production Checklist.pdf"
        _create_dummy_pdf(pdf_path)

        from docx import Document

        doc = Document()
        doc.add_paragraph("S/N:")
        docx_path = checklist_dir / "UTLN35A & UVN35A Production Checklist.docx"
        doc.save(str(docx_path))

        mgr = ChecklistManager(str(tmp_templates))
        output_dir = str(tmp_path / "output")
        os.makedirs(output_dir)

        result = mgr.fill_checklist("UTLN35A", "UTLN35A-BOTH", output_dir)

        assert result is not None
        assert result.endswith(".pdf"), "Should prefer PDF when both formats exist"


class TestRegistryCompat:
    def test_all_registry_entries_have_positions(self):
        """Verify all unique templates have serial position entries."""
        unique_bases = set(
            v
            for v in {
                "UTLN35A & UVN35A Production Checklist",
                "UTLN41 & UTLN46 Production Checklist",
                "UTLI35A & UVI35A Production Checklist",
                "UTLI41A & UTLI46A Production Checklist",
                "UVI35B & UTLI35B Production Checklist",
                "UJI & UJN Production Checklist",
                "UTN & UTI Production Checklist",
            }
        )
        for base in unique_bases:
            assert base in SERIAL_POSITIONS, f"Missing position for {base}"


class TestStandaloneStampFunction:
    def test_stamp_serial_on_pdf(self, tmp_path):
        """Test the standalone stamp function directly."""
        template = tmp_path / "input.pdf"
        _create_dummy_pdf(template, "Test Template")
        output = str(tmp_path / "output.pdf")

        result = ChecklistManager.stamp_serial_on_pdf(str(template), "SN-12345", output)

        assert result == output
        assert os.path.exists(output)
        reader = PdfReader(output)
        assert len(reader.pages) == 1
        text = reader.pages[0].extract_text()
        assert "SN-12345" in text
        assert "Test Template" in text
