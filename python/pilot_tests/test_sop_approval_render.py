"""Approval records freeze readable, passive content without live links or private originals."""

from hashlib import sha256
from io import BytesIO

from pypdf import PdfReader

from book_builder.service.controlled_content import validate_original
from book_builder.service.controlled_values import ControlledFile
from book_builder.service.sop_approval_render import render
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_sop_rules import picture, visual_content


def read(pdf):
    assert pdf.sha256 == sha256(pdf.data).hexdigest()
    file = ControlledFile(sha256=pdf.sha256, byte_length=len(pdf.data), media_type="application/pdf")
    assert validate_original(file, pdf.data) == pdf.pages
    pages = PdfReader(BytesIO(pdf.data)).pages
    assert all(not page.get("/Annots") for page in pages)
    return [page.extract_text() for page in pages]


def test_record_binds_revision_language_and_approved_text_without_a_station_code():
    english, spanish = render(procedure(), "12", "b" * 64, {})
    assert (english.language, spanish.language) == ("en", "es")
    assert english.sha256 != spanish.sha256
    for pdf, wanted, absent in [
        (english, "Read the gauge.", "Mire la etiqueta."),
        (spanish, "Mire la etiqueta.", "Read the gauge."),
    ]:
        pages = read(pdf)
        assert all("INS-10" in page and "Revision 12" in page and "AUDIT ONLY" in page for page in pages)
        text = " ".join(pages)
        assert wanted in text and absent not in text
        assert "12 to 14 mm" in text
        assert "b" * 64 in text


def test_large_approval_keeps_long_text_and_unsupported_characters_across_bounded_files(monkeypatch):
    import book_builder.service.sop_approval_render as renderer

    monkeypatch.setattr(renderer, "_PAGES", 2)
    content = procedure(
        title="Valve <2> & ✓",
        translations=[],
        steps=[
            {"title": f"Step {n}", "instruction": "A" * 1200, "expected": "Z" * 1190 + f" end-{n}"} for n in range(10)
        ],
    )
    parts = render(content, "17", "c" * 64, {})
    assert len(parts) > 1
    assert [part.volume for part in parts] == list(range(1, len(parts) + 1))
    assert all(part.pages <= 2 for part in parts)
    pages = [page for part in parts for page in read(part)]
    assert all("AUDIT ONLY" in page for page in pages)
    text = " ".join(pages)
    assert "Valve <2> & [U+2713]" in text
    assert all(text.count(f"end-{n}") == 1 for n in range(10))


def test_longest_reference_cannot_overlap_the_audit_warning_or_hide_the_operation():
    content = procedure(
        procedure_id="W" * 31,
        language="eng-GB",
        operation="Fit spring",
        occurrence="Second pass",
        review_on="2027-01-31",
        translations=[],
    )
    [record] = render(content, "9223372036854775807", "a" * 64, {})
    labels = {}

    def label(text, matrix, position, _font, size):
        if text.strip():
            labels[text.strip()] = (position[4], position[5], size)

    page = PdfReader(BytesIO(record.data)).pages[0]
    text = page.extract_text(visitor_text=label)
    reference = next(value for key, value in labels.items() if "Revision 9223372036854775807" in key)
    warning = next(value for key, value in labels.items() if "AUDIT ONLY" in key)
    assert abs(warning[1] - reference[1]) >= max(warning[2], reference[2])
    assert all(value in text for value in ("W" * 31, "Fit spring", "Second pass", "2027-01-31"))


def test_approved_bold_italic_and_combined_emphasis_match_the_saved_step_and_never_publish_private_sources():
    source = dict(code="CONTROL-21", revision="6", page=1, sha256="d" * 64, detail="Sensitive annotation")
    step = dict(
        title="Inspection",
        instruction="Look at the gauge.\r\nStop on red.",
        instruction_marks=[dict(start=19, text="Stop", style="bold")],
        expected="Needle on green",
        expected_marks=[dict(start=10, text="green", style="italic")],
        fields=[dict(label="Reason", text="Avoid injury", marks=[dict(start=6, text="injury", style="both")])],
        document_source=source,
    )
    [file] = render(procedure(steps=[step], translations=[]), "4", "b" * 64, {})
    faces = {}

    def capture(text, _matrix, _position, font, _size):
        if font and text.strip():
            faces[text.strip()] = str(font["/BaseFont"])

    text = PdfReader(BytesIO(file.data)).pages[0].extract_text(visitor_text=capture)
    assert "Stop on red." in text and "Needle on green" in text and "Avoid injury" in text
    assert "Bold" in faces["Stop"] and "Oblique" in faces["green"]
    assert "Bold" in faces["injury"] and "Oblique" in faces["injury"]
    assert "Controlled source" in text
    assert all(secret not in text for secret in ("Sensitive annotation", "CONTROL-21", "d" * 64))


def test_preserves_correct_and_incorrect_photos_with_translated_evidence_and_critical_checks():
    source = visual_content(require_photo=True, link={"procedure_id": "LINK-22", "revision": "2"})
    [a, b] = source["media"]
    content = procedure(
        steps=[source],
        translations=[
            {
                "title": "Comprobar",
                "language": "es",
                "steps": [
                    dict(
                        title="Marca",
                        instruction="Mire la marca.",
                        expected="Azul",
                        captions=["Al ras", "Sobresale"],
                        fields=[
                            {"label": "Clave", "text": "Marca azul."},
                            {"label": "Motivo", "text": "Evite errores."},
                        ],
                    )
                ],
            }
        ],
    )
    english, spanish = render(content, "7", "b" * 64, {a["sha256"]: picture()[1], b["sha256"]: picture("orange")[1]})
    for output, captions in [(english, ("Flush with the edge", "Overhang")), (spanish, ("Al ras", "Sobresale"))]:
        text = " ".join(read(output))
        assert all(
            phrase in text
            for phrase in (
                "Critical check",
                "Photo evidence required.",
                "Pass or fail",
                "Correct example",
                "Incorrect example",
                "LINK-22",
                "Revision 2",
                *captions,
            )
        )
        assert sum(len(page.images) for page in PdfReader(BytesIO(output.data)).pages) == 2
