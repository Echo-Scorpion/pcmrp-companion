"""One Catalog decision for packet inclusion, independent of drawing browsing."""

from dataclasses import FrozenInstanceError
from pathlib import Path

import pytest
from pypdf import PdfWriter
from reportlab.pdfgen import canvas

from book_builder.production_catalog import PrintPart, PrintResolver


def drawing(path, *markers):
    pdf = canvas.Canvas(str(path))
    for marker in markers or ("SYNTHETIC DRAWING",):
        pdf.drawString(72, 720, marker)
        pdf.showPage()
    pdf.save()
    return path


def test_exclusion_precedence_does_not_require_an_available_root(tmp_path):
    resolver = PrintResolver(str(tmp_path / "absent"))
    result = resolver.resolve(PrintPart("PART", "PURCHASED", True, False, "CUSTOM.pdf"))
    assert result.exclusion == "explicit_exclusion"
    assert result.files == () and result.problems == ()
    result = resolver.resolve(PrintPart("PART", "PURCHASED", True, True))
    assert result.exclusion == "purchased_raw_material"
    assert result.files == () and result.problems == ()


def test_custom_file_precedes_raw_exclusion_but_never_uses_a_suffix_fallback(tmp_path):
    custom = drawing(tmp_path / "CUSTOM.pdf")
    drawing(tmp_path / "CUSTOM-Page 2.pdf")
    drawing(tmp_path / "PART.pdf")
    resolver = PrintResolver(str(tmp_path))
    part = PrintPart("PART", "PURCHASED", True, True, "custom.pdf")
    result = resolver.resolve(part)
    assert result.files == (str(custom),) and result.exclusion is None
    custom.unlink()
    result = resolver.resolve(part)
    assert result.files == ()
    assert [p.reason for p in result.problems] == ["custom_file_missing"]
    with pytest.raises(FrozenInstanceError):
        result.files = ("changed",)


def test_root_missing_association_and_unreadable_pdf_are_distinct(tmp_path):
    part = PrintPart("PART", "FAB", False)
    assert PrintResolver(None).resolve(part).problems[0].reason == "root_unavailable"
    assert PrintResolver(str(tmp_path)).resolve(part).problems[0].reason == "no_association"
    (tmp_path / "PART.pdf").write_bytes(b"not a PDF")
    result = PrintResolver(str(tmp_path)).resolve(part)
    assert result.files == ()
    assert [(p.filename, p.reason) for p in result.problems] == [("PART.pdf", "unreadable_file")]


def test_denied_root_stat_preserves_exclusion_and_reports_unavailable(tmp_path, monkeypatch):
    original = Path.is_dir

    def denied(path):
        if path == tmp_path:
            raise PermissionError("Synthetic root unavailable")
        return original(path)

    monkeypatch.setattr(Path, "is_dir", denied)
    resolver = PrintResolver(str(tmp_path))
    assert resolver.resolve(PrintPart("PART", "FAB", False, False)).exclusion == "explicit_exclusion"
    assert resolver.resolve(PrintPart("PART", "FAB", False)).problems[0].reason == "root_unavailable"


def test_one_bad_file_does_not_hide_other_ordered_files_or_claim_it_was_included(tmp_path):
    exact = drawing(tmp_path / "PART.pdf", "BASE PAGE 1", "BASE PAGE 2")
    (tmp_path / "PART-Page 2.pdf").write_bytes(b"broken")
    last = drawing(tmp_path / "PART-Page 10.pdf")
    result = PrintResolver(str(tmp_path)).resolve(PrintPart("PART", "FAB", True))
    assert result.files == (str(exact), str(last))
    assert [p.filename for p in result.problems] == ["PART-Page 2.pdf"]
    assert result.exclusion is None


def test_vanished_association_is_reported_after_the_index_was_built(tmp_path):
    path = drawing(tmp_path / "PART.pdf")
    resolver = PrintResolver(str(tmp_path))
    part = PrintPart("PART", "FAB", False)
    assert resolver.resolve(part).files
    path.unlink()
    result = resolver.resolve(part)
    assert result.files == ()
    assert result.problems[0].reason == "file_missing"


@pytest.mark.parametrize("kind", ["empty", "encrypted", "denied"])
def test_pdf_without_readable_pages_is_not_included(tmp_path, monkeypatch, kind):
    path = tmp_path / "PART.pdf"
    writer = PdfWriter()
    if kind == "encrypted":
        writer.add_blank_page(612, 792)
        writer.encrypt("synthetic-test-password")
    writer.write(path)
    if kind == "denied":
        original = Path.open

        def denied(self, *args, **kwargs):
            if self == path:
                raise PermissionError("Synthetic denied read")
            return original(self, *args, **kwargs)

        monkeypatch.setattr(Path, "open", denied)
    result = PrintResolver(str(tmp_path)).resolve(PrintPart("PART", "FAB", False))
    assert result.files == ()
    assert result.problems[0].reason == "unreadable_file"
