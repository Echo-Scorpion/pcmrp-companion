"""A station QR is a lookup, never a bearer grant to a controlled manual."""

from base64 import b64decode

import pytest

from book_builder.service.lean_values import scan_grid
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_domain import sample_pdf
from pilot_tests.test_controlled_service import crew, upload  # noqa: F401
from pilot_tests.test_controlled_word import MIME, document
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_sop_sources import SOURCE, _content
from pilot_tests.test_source_publication import store  # noqa: F401

KEY = {"procedure_id": "INS-10"}
LOOKUP = "sop-staff-manual"
ORIGIN = "https://station.example.invalid"
URL = ORIGIN + "/training/#manual=INS-10"


def published(procedures, documents, mime):
    call, enable = procedures
    request, _, _ = documents
    enable("procedures")
    enable("documents")
    data = document() if mime == MIME else sample_pdf()
    file = upload(request, data, mime)
    assert request("/documents/approve", **(file | {"kind": "sop"}))[0] == 200
    source = SOURCE | {"manual": True, "page": 1, "sha256": file["sha256"]}
    content = _content(source).model_dump(mode="json")
    assert save(call, content)[0] == 200
    return data, source, content


@pytest.mark.parametrize("mime", [MIME, "application/pdf"])
def test_unchanging_staff_reference_requires_fresh_approval_and_current_original(lean, crew, mime, monkeypatch):  # noqa: F811
    monkeypatch.setenv("PCMRP_TRAINING_ORIGIN", ORIGIN)
    call, enable = lean
    request, _, _ = crew
    data, source, content = published(lean, crew, mime)
    assert call(LOOKUP, OPERATOR.sid, **KEY)[0] == 409
    assert review(call)[1]["outcome"] == "approved"
    opened = call("procedure", OPERATOR.sid, **KEY)[1]
    assert opened["staff_manual_url"] == URL
    assert opened["staff_manual_grid"] == list(scan_grid(URL))
    assert source["sha256"] not in URL and source["code"] not in URL
    header = call(LOOKUP, OPERATOR.sid, **KEY)[1]
    assert header["revision"] == "1" and header["file"]["sha256"] == source["sha256"]
    assert header["code"] == "WELD" and header["document_revision"] == "1"
    assert not header.get("data_base64") and not header.get("paragraphs")
    query = KEY | {"expected_revision": "1", "expected_sha256": source["sha256"]}
    copy = call(LOOKUP, OPERATOR.sid, **query)[1]
    assert b64decode(copy["data_base64"], validate=True) == data
    if mime == MIME:
        assert "Check the first piece" in copy["paragraphs"]
    else:
        assert not copy.get("paragraphs")
    assert call(LOOKUP, OPERATOR.sid, **(query | {"expected_sha256": "a" * 64}))[0] == 409
    assert save(call, content | {"title": "Practice update"}, "1")[0] == 200
    assert call(LOOKUP, OPERATOR.sid, **query)[0] == 200
    assert review(call, revision="2")[1]["outcome"] == "approved"
    assert call(LOOKUP, OPERATOR.sid, **query)[0] == 409
    assert call("procedure", OPERATOR.sid, **KEY)[1]["staff_manual_url"] == URL
    assert not call("procedure", OPERATOR.sid, **KEY, revision="1")[1].get("staff_manual_url")
    assert call(LOOKUP, OPERATOR.sid, **KEY)[1]["revision"] == "2"
    query["expected_revision"] = "2"
    enable("documents", off=True)
    with pytest.raises(Forbidden):
        call(LOOKUP, OPERATOR.sid, **query)
    assert not call("procedure", OPERATOR.sid, **KEY)[1].get("staff_manual_grid")
    enable("documents")
    assert request("/documents/withdraw", code="WELD", revision="1", reason="Withdraw test manual")[0] == 200
    assert call(LOOKUP, OPERATOR.sid, **query)[0] == 409
    assert call(LOOKUP, OPERATOR.sid, **KEY)[0] == 409


def test_no_publication_no_unconfigured_link_no_archive_backdoor(lean, crew, monkeypatch):  # noqa: F811
    call, _ = lean
    published(lean, crew, "application/pdf")
    assert review(call)[0] == 200
    for invalid in ("", "http://staff.invalid", ORIGIN + "/other", "https://" + ("a." * 89) + "com"):
        monkeypatch.setenv("PCMRP_TRAINING_ORIGIN", invalid)
        detail = call("procedure", OPERATOR.sid, **KEY)[1]
        assert not detail.get("staff_manual_url") and not detail.get("staff_manual_grid")
        assert call(LOOKUP, OPERATOR.sid, **KEY)[0] == 409
    monkeypatch.setenv("PCMRP_TRAINING_ORIGIN", ORIGIN)
    assert call(LOOKUP, OPERATOR.sid, **KEY)[0] == 200
    assert (
        call("sop-set-archived", **KEY, revision="1", expected_version="0", archived=True, reason="Cancelled")[0] == 200
    )
    assert call(LOOKUP, OPERATOR.sid, **KEY)[0] == 409


def test_word_revision_changes_only_reviewed_text_and_updates_the_same_staff_link(
    lean,  # noqa: F811
    crew,  # noqa: F811
    monkeypatch,
):
    """Rerun with the desktop example's DOCX pair for the complete editor round trip."""
    import os
    from io import BytesIO
    from pathlib import Path
    from zipfile import ZipFile

    from docx import Document
    from pilot_tests.test_skills_items import LINK, _apply, _course
    from pilot_tests.test_skills_training import enroll
    from pilot_tests.word_edit_example import example

    monkeypatch.setenv("PCMRP_TRAINING_ORIGIN", ORIGIN)
    base = os.environ.get("PCMRP_EXAMPLE_WORD_SOURCE")
    result = os.environ.get("PCMRP_EXAMPLE_WORD_RESULT")
    assert bool(result) == bool(base)
    first = Path(base).read_bytes() if base else example()
    second = Path(result).read_bytes() if result else example("16", " the plate & pins.")
    one = Document(BytesIO(first))
    two = Document(BytesIO(second))
    assert one.paragraphs[1].text == "Check the plate."
    assert two.paragraphs[1].text == "Check the plate & pins."
    assert two.paragraphs[1].runs[0].bold and two.paragraphs[1].runs[0].text == "Check"
    assert one.tables[0].cell(0, 1).text == "12" and two.tables[0].cell(0, 1).text == "16"
    assert len(two.inline_shapes) == len(one.inline_shapes) == 1
    with ZipFile(BytesIO(first)) as old, ZipFile(BytesIO(second)) as new:
        assert sorted(old.namelist()) == sorted(new.namelist())
        for name in old.namelist():
            if name.startswith("word/media/") or (result and name != "word/document.xml"):
                assert old.read(name) == new.read(name)

    call, enable = lean
    request, _, _ = crew
    enroll(call, enable)
    enable("documents")
    enable("procedures")
    original = upload(request, first, MIME) | {"kind": "sop"}
    assert request("/documents/approve", **original)[0] == 200

    def source(file, revision):
        value = SOURCE | dict(manual=True, page=1, revision=revision, sha256=file["sha256"])
        return _content(value).model_dump(mode="json")

    assert save(call, source(original, "1"))[0] == 200
    assert review(call)[1]["outcome"] == "approved"
    assert call("procedure", OPERATOR.sid, **KEY)[1]["staff_manual_url"] == URL
    _apply(call, LINK)
    assert _course(call)["course"]["sections"][0]["items"][0]["procedure_revision"] == "1"
    revised = upload(request, second, MIME) | {
        "kind": "sop", "expected_revision": "1", "label": "B",
        "source": "Engineering", "reference": None, "source_version": None,
        "reason": "Include pins and make the quantity sixteen.",
    }
    assert request("/documents/approve", **revised)[0] == 200
    assert call(LOOKUP, OPERATOR.sid, **KEY)[0] == 409
    status = call("procedure", **KEY)[1]
    assert save(call, source(revised, "2"), "1", expected_source_snapshot=status["source_snapshot"])[0] == 200
    assert review(call, revision="2")[1]["outcome"] == "approved"
    assert call("procedure", OPERATOR.sid, **KEY)[1]["staff_manual_url"] == URL
    opened = call(LOOKUP, OPERATOR.sid, **KEY, expected_revision="2", expected_sha256=revised["sha256"])[1]
    assert "Check the plate & pins." in opened["paragraphs"] and "16" in opened["paragraphs"]
    assert b64decode(opened["data_base64"], validate=True) == second
    older = request("/documents/content", code="WELD", revision="1", sha256=original["sha256"])[1]
    assert b64decode(older["data_base64"], validate=True) == first
    _apply(call, LINK | dict(previous_procedure_id="INS-10", procedure=dict(procedure_id="INS-10", revision="2")))
    assert _course(call)["course"]["sections"][0]["items"][0]["procedure_revision"] == "2"
