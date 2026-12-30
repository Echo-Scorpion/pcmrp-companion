"""Inert unsupported-content canaries, rejected before general DOCX parsing."""

from dataclasses import replace

import pytest
from checklist_canaries import CASES, changed
from checklist_fixture import checklist_parts, package_bytes
from docx_content import admit
from docx_envelope import AdmissionError, Limits
from docx_transform import replace_admitted


@pytest.mark.parametrize(("name", "part", "old", "new", "reason"), CASES, ids=[row[0] for row in CASES])
def test_unsupported_content_never_reaches_the_general_docx_parser(monkeypatch, name, part, old, new, reason):
    calls = []
    monkeypatch.setattr("docx.Document", lambda *_: calls.append("parser"))
    with pytest.raises(AdmissionError, match=f"^{reason}$"):
        replace_admitted(changed(part, old, new), (("{{SERIAL}}", "TEST-742"),))
    assert calls == []


@pytest.mark.parametrize(
    ("part", "mime"),
    [
        ("word/vbaProject.bin", "application/vnd.ms-office.vbaProject"),
        ("word/embeddings/ole.bin", "application/vnd.openxmlformats-officedocument.oleObject"),
        ("word/media/inert.svg", "image/svg+xml"),
    ],
)
def test_unused_forbidden_parts_are_rejected_with_inert_markers(part, mime):
    parts = checklist_parts()
    parts[part] = b"INERT MARKER ONLY; not a macro, object, image or exploit"
    parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(
        "</Types>", f'<Override PartName="/{part}" ContentType="{mime}"/></Types>'
    )
    with pytest.raises(AdmissionError, match="^content-type-unsupported$"):
        admit(package_bytes(parts))


def test_aliases_cannot_hide_fields_and_plain_url_text_is_not_an_active_link():
    parts = checklist_parts()
    parts["word/footer1.xml"] = parts["word/footer1.xml"].replace("xmlns:w=", "xmlns:alias=").replace("w:", "alias:")
    parts["word/document.xml"] = parts["word/document.xml"].replace(
        "Inspect frame", "https://example.invalid/plain-text"
    )
    assert admit(package_bytes(parts)).inventory["fields"]["word/footer1.xml"] == ["PAGE", "NUMPAGES"]
    parts["word/footer1.xml"] = parts["word/footer1.xml"].replace("NUMPAGES", "HYPERLINK")
    with pytest.raises(AdmissionError, match="^feature-value$"):
        admit(package_bytes(parts))


def test_small_image_limit_boundary_is_rejected_before_decode():
    with pytest.raises(AdmissionError, match="^image-dimension-limit$"):
        admit(package_bytes(checklist_parts()), limits=replace(Limits(), image_pixels=63))


@pytest.mark.parametrize("part", ["word/media/marker.png", "word/media/marker.jpg"])
def test_trailing_image_payload_is_rejected(part):
    parts = checklist_parts()
    parts[part] += b"INERT TRAILING PAYLOAD"
    with pytest.raises(AdmissionError, match="^image-structure$"):
        admit(package_bytes(parts))


@pytest.mark.parametrize(
    ("part", "old", "new", "reason"),
    [
        ("word/document.xml", 'w:val="Title"', 'w:val="Absent"', "style-reference"),
        ("word/document.xml", '<w:numId w:val="1"/>', '<w:numId w:val="7"/>', "numbering-reference"),
        ("word/styles.xml", 'w:styleId="Title"', 'w:styleId="Normal"', "style-identity"),
        ("word/styles.xml", '<w:basedOn w:val="Normal"/>', '<w:basedOn w:val="Title"/>', "style-cycle"),
        (
            "word/document.xml",
            '<w:headerReference w:type="default" r:id="header"/>',
            '<w:headerReference w:type="default" r:id="header"/><w:headerReference w:type="default" r:id="header"/>',
            "section-reference",
        ),
        ("word/document.xml", '<w:gridCol w:w="4320"/>', "", "feature-children"),
        (
            "word/document.xml",
            '<w:tcPr><w:tcW w:w="4320" w:type="dxa"/></w:tcPr>',
            '<w:tcPr><w:tcW w:w="4320" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr>',
            "table-grid",
        ),
        (
            "word/document.xml",
            "<w:r><w:t>Synthetic Production Checklist</w:t></w:r>",
            "<w:r><w:t>Synthetic Production Checklist</w:t><w:rPr><w:b/></w:rPr></w:r>",
            "feature-order",
        ),
    ],
)
def test_ambiguous_style_numbering_layout_and_reference_structure_is_rejected(part, old, new, reason):
    with pytest.raises(AdmissionError, match=f"^{reason}$"):
        admit(changed(part, old, new))


@pytest.mark.parametrize(
    ("part", "old", "new", "reason"),
    [
        ("word/numbering.xml", 'w:numId="1"', 'w:numId="01"', "feature-value"),
        ("word/numbering.xml", 'w:abstractNumId="0"', 'w:abstractNumId="-0"', "feature-value"),
        ("word/document.xml", '<wp:docPr id="2"', '<wp:docPr id="1"', "drawing-identity"),
        ("word/styles.xml", 'w:styleId="Title"', 'w:styleId="Title" w:default="1"', "style-default"),
    ],
)
def test_reviewed_identity_ambiguities_fail_closed(part, old, new, reason):
    with pytest.raises(AdmissionError, match=f"^{reason}$"):
        admit(changed(part, old, new))
