"""Only an intentionally published, current manual can be opened by a signed reader."""

from hashlib import sha256
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from docx import Document

from book_builder.service import sop_sources
from book_builder.service.controlled_content import validate_original
from book_builder.service.controlled_values import ControlledConflict, ControlledFile
from book_builder.service.lean_procedures import ProcedureContent
from book_builder.service.lean_values import LeanConflict
from pilot_tests.test_sop_sources import SOURCE, _content, _row

MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
MARK = SOURCE | {"page": 1, "manual": True}


def document():
    doc = Document()
    doc.add_heading("Check the first piece", level=1)
    doc.add_paragraph("Measure the blank. Verify the job and dimensions.")
    stream = BytesIO()
    doc.save(stream)
    return stream.getvalue()


def validate(data):
    file = ControlledFile(sha256=sha256(data).hexdigest(), byte_length=len(data), media_type=MIME)
    return validate_original(file, data)


def test_original_word_uses_one_whole_document_not_an_invented_page_count():
    assert validate(document()) == 1


@pytest.mark.parametrize(
    "target,marker",
    [
        ("word/vbaProject.bin", b"none"),
        ("word/embeddings/active.xml", b"<item/>"),
        ("../word/bad.xml", b"<item/>"),
        ("word/settings.xml", b"<!DOCTYPE data><data/>"),
        ("word/document.xml", b"<document/>"),
        ("word/vbaProject.xml", b"<test/>"),
        (
            "word/_rels/broken.xml.rels",
            b'<Relationships><Relationship Target="https://example.invalid" TargetMode="External"/></Relationships>',
        ),
        ("word/part.xml", b"<a>" + b"a" * (8 * 1024 * 1024) + b"</a>"),
        (
            "word/fields.xml",
            b'<w:instrText xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">DDEAUTO</w:instrText>',
        ),
    ],
    ids=["macro", "embedded", "path", "declaration", "empty", "vb", "link", "too-large", "unsafe-field"],
)
def test_original_word_refuses_active_external_ambiguous_or_oversized_files(target, marker):
    output = BytesIO()
    with ZipFile(BytesIO(document())) as archive, ZipFile(output, "w", compression=ZIP_DEFLATED) as other:
        for name in archive.namelist():
            if name != target:
                other.writestr(name, archive.read(name))
        other.writestr(target, marker)
    with pytest.raises(ControlledConflict, match="invalid_original"):
        validate(output.getvalue())


def test_manual_intent_is_explicit_and_limited_to_an_entire_document():
    assert "manual" not in _content().steps[0].document_source.model_dump()
    with pytest.raises(ValueError):
        _content(SOURCE | {"manual": True})
    contents = _content(MARK).model_dump()
    with pytest.raises(ValueError):
        ProcedureContent.model_validate(contents | {"steps": contents["steps"] * 2})


def test_reader_only_gets_complete_current_approved_manual_without_author_metadata():
    content = _content(MARK)
    db = Mock()
    db.execute.return_value = [_row(kind="sop", media_type=MIME)]
    selected = SimpleNamespace(status="approved", revision="1")
    access = SimpleNamespace(supervised=[], enabled=["documents", "procedures"])

    def lookup(revision="1", held=False):
        return sop_sources.for_read(db, content, selected, access, current_revision=revision, held=held)

    result = lookup()
    assert result["manual"].sha256 == MARK["sha256"]
    assert result["manual"].detail is None
    assert result["content"].steps[0].document_source is None
    assert not result.get("source_snapshot")
    assert not lookup("2").get("manual")
    assert not lookup(held=True).get("manual")
    selected.status = "draft"
    assert not lookup().get("manual")
    selected.status = "approved"
    access.enabled = ["procedures"]
    assert "WELD" not in str(lookup())
    access.enabled = ["documents", "procedures"]
    for change in (dict(latest=2), dict(withdrawn=True), dict(kind="drawing"), dict(media_type="image/png")):
        db.execute.return_value = [_row(**({"kind": "sop", "media_type": MIME} | change))]
        assert not lookup().get("manual")
        with pytest.raises(LeanConflict, match="sop_source"):
            sop_sources.check_approval(db, content)
