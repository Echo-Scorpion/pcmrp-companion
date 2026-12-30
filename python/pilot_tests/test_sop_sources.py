"""Synthetic approved pages. No document original is placed in the instruction or its search index."""

from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from book_builder.service import sop_sources
from book_builder.service.lean_values import LeanConflict
from pilot_tests.test_controlled_domain import sample_image, sample_pdf
from pilot_tests.test_controlled_service import crew, upload  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_rules import visual_content
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_source_publication import store  # noqa: F401

ID = dict(procedure_id="INS-10", revision="1")
SOURCE = dict(code="WELD", revision="1", page=2, sha256="a" * 64, detail="Detail B, inside face")
ACCESS = (409, {"error": "sop_source_access"})
STALE = (409, {"error": "sop_source"})


def _content(source=SOURCE):
    return procedure(translations=[], steps=[visual_content(media=[], document_source=source)])


def _row(**changes):
    return (
        dict(
            code="WELD",
            revision=1,
            latest=1,
            pages=2,
            file_sha256="a" * 64,
            digest="a" * 64,
            withdrawn=False,
            stopped=False,
        )
        | changes
    )


def test_redaction_restores_unchanged_steps_without_exposing_hidden_identity_or_allowing_removal():
    db = Mock()
    original = _content()
    for access in (
        SimpleNamespace(supervised=[], enabled=["documents"]),
        SimpleNamespace(supervised=["procedures"], enabled=[]),
    ):
        hidden = sop_sources.for_read(db, original, None, access)
        assert "WELD" not in str(hidden) and SOURCE["sha256"] not in str(hidden)
        assert hidden["source_review_required"] == bool(access.supervised)
        moved = hidden["content"].model_copy(update={"folder": "Shop / Gauges"})
        request = SimpleNamespace(content=moved, expected_source_snapshot=None)
        restored = sop_sources.for_save(db, request, original)
        assert restored.steps == original.steps and restored.folder == "Shop / Gauges"
        request.content = _content(None).model_copy(
            update={"steps": (moved.steps[0].model_copy(update={"title": "Cut"}),)}
        )
        with pytest.raises(LeanConflict, match="sop_source_access"):
            sop_sources.for_save(db, request, original)
    db.execute.assert_not_called()
    assert original.steps[0].document_source.code == "WELD"


@pytest.mark.parametrize(
    "changes,state",
    [
        ({}, "current"),
        (dict(pages=1), "unavailable"),
        (dict(digest="b" * 64), "unavailable"),
        (dict(file_sha256="f" * 64), "unavailable"),
        (dict(latest=2), "superseded"),
        (dict(latest=2, withdrawn=True), "withdrawn"),
        (dict(withdrawn=True, stopped=True), "withdrawn"),
    ],
)
def test_a_source_is_bound_to_the_exact_file_page_and_approval(changes, state):
    db = Mock()
    db.execute.return_value = [_row(**changes)]
    access = SimpleNamespace(supervised=["procedures"], enabled=["documents"])
    content = _content()
    result = sop_sources.for_read(db, content, None, access)
    assert result["source_status"][0].state == state
    assert result["source_status"][0].current_revision == (
        None if changes.get("stopped") else str(changes.get("latest", 1))
    )
    assert len(result["source_snapshot"]) == 64
    if state != "current":
        with pytest.raises(LeanConflict, match="sop_source"):
            sop_sources.check_approval(db, content)
    else:
        sop_sources.check_approval(db, content)


def _approved(procedures, documents):
    call, enable = procedures
    request, _, _ = documents
    enable("procedures", supervisors=[OTHER])
    enable("documents")
    file = upload(request, sample_pdf())
    assert request("/documents/approve", **file)[0] == 200
    return call, enable, request, _content(SOURCE | {"sha256": file["sha256"]}).model_dump(mode="json")


@pytest.mark.parametrize("format", ["docx", "pdf"])
def test_manual_requires_current_release_reader_access_and_exact_passive_original(lean, crew, format):  # noqa: F811
    from base64 import b64decode

    from pilot_tests.test_controlled_word import MIME, document

    call, enable = lean
    request, _, _ = crew
    enable("procedures")
    enable("documents")
    data, mime = (document(), MIME) if format == "docx" else (sample_pdf(), "application/pdf")
    file = upload(request, data, mime)
    if format == "docx":
        assert request("/documents/approve", **file) == (409, {"error": "invalid_original"})
    assert request("/documents/approve", **(file | {"kind": "sop"}))[0] == 200
    content = _content(SOURCE | {"manual": True, "page": 1, "sha256": file["sha256"]}).model_dump(mode="json")
    assert save(call, content)[0] == 200
    assert not call("procedure", **ID)[1].get("manual")
    assert review(call)[1]["outcome"] == "approved"
    result = call("procedure", OPERATOR.sid, **ID)[1]
    assert result["manual"] == {"code": "WELD", "revision": "1", "manual": True, "page": 1, "sha256": file["sha256"]}
    assert not result["content"]["steps"][0].get("document_source")
    original = request("/documents/content", OPERATOR.sid, code="WELD", revision="1", sha256=file["sha256"])[1]
    assert b64decode(original["data_base64"]) == data
    enable("documents", off=True)
    assert "WELD" not in str(call("procedure", OPERATOR.sid, **ID)[1])
    enable("documents")
    assert request("/documents/withdraw", code="WELD", revision="1", reason="Withdraw test manual")[0] == 200
    assert not call("procedure", OPERATOR.sid, **ID)[1].get("manual")


def test_signed_page_association_is_private_and_revocation_applies_to_command_recovery(lean, crew):  # noqa: F811
    call, enable, _, content = _approved(lean, crew)
    data = dict(content=content, expected_revision="0", expected_status=None, command=str(uuid4()))
    assert call("save-procedure", OTHER, **data) == ACCESS
    for change in (dict(page=3), dict(sha256="b" * 64), dict(revision="2"), dict(code="WRONG")):
        wrong = _content(content["steps"][0]["document_source"] | change).model_dump(mode="json")
        assert save(call, wrong) == STALE
    saved = call("save-procedure", **data)
    assert saved[0] == 200
    assert review(call, OTHER) == ACCESS
    key = str(uuid4())
    signed = review(call, command=key)
    assert signed[1]["outcome"] == "approved"
    detail = call("procedure", **ID)[1]
    assert detail["source_status"] == [dict(step=1, state="current", current_revision="1")]
    assert detail["content"]["steps"][0]["document_source"] == content["steps"][0]["document_source"]
    for sid in (OPERATOR.sid, OTHER):
        response = call("procedure", sid, **ID)[1]
        assert "document_source" not in str(response) and "WELD" not in str(response)
        assert not response.get("source_snapshot") and not response.get("source_status")
    assert call("procedures", OTHER, search="WELD")[1]["items"] == []
    enable("documents", off=True)
    assert call("save-procedure", **data) == ACCESS
    assert review(call, command=key) == ACCESS
    hidden = call("procedure", **ID)[1]
    assert hidden["source_review_required"] and "document_source" not in str(hidden)
    changed = hidden["content"] | {"steps": [dict(hidden["content"]["steps"][0], title="Different task")]}
    assert save(call, changed, "1") == ACCESS
    moved = hidden["content"] | {"folder": "Bay 4", "revision_note": "Move to Bay 4"}
    assert save(call, moved, "1")[0] == 200
    assert review(call, revision="2") == ACCESS
    enable("documents")
    assert review(call, command=key) == signed
    restored = call("procedure", procedure_id="INS-10", revision="2")[1]
    assert restored["content"]["steps"] == detail["content"]["steps"]
    assert restored["content"]["folder"] == "Bay 4"


def test_replaced_and_withdrawn_sources_block_new_use_but_keep_historical_pages(lean, crew):  # noqa: F811
    call, _, request, content = _approved(lean, crew)
    assert save(call, content)[0] == 200
    assert review(call)[1]["outcome"] == "approved"
    draft = content | {"revision_note": "Check the callout"}
    assert save(call, draft, "1")[0] == 200
    second = upload(request, sample_image(), "image/png") | dict(
        expected_revision="1", label="B", source_version="005.10"
    )
    assert request("/documents/approve", **second)[0] == 200
    prior = call("procedure", **ID)[1]
    assert prior["source_status"] == [dict(step=1, state="superseded", current_revision="2")]
    assert review(call, revision="2") == STALE
    assert save(call, dict(content, procedure_id="COPY")) == STALE
    assert request("/documents/withdraw", code="WELD", revision="1", reason="Retire the first drawing")[0] == 200
    historical = call("procedure", **ID)[1]
    assert historical["source_status"] == [dict(step=1, state="withdrawn", current_revision="2")]
    assert historical["content"] == prior["content"]
    assert (
        request(
            "/documents/content", code="WELD", revision="1", sha256=content["steps"][0]["document_source"]["sha256"]
        )[0]
        == 200
    )
    assert review(call, revision="2", decision="return", reviewed_languages=[])[0] == 200
    updated = _content(SOURCE | dict(revision="2", page=1, sha256=second["sha256"])).model_dump(mode="json")
    next_draft = dict(content=updated, expected_revision="2", expected_status="returned")
    assert call("save-procedure", **next_draft) == ACCESS
    assert call("save-procedure", **next_draft, expected_source_snapshot="b" * 64)[0] == 409
    assert call("save-procedure", **next_draft, expected_source_snapshot=prior["source_snapshot"])[0] == 200
    assert review(call, revision="3")[1]["outcome"] == "approved"
    assert call("procedure", **ID)[1]["content"] == prior["content"]


def test_archive_snapshot_distinguishes_original_grants_and_exact_authorized_membership(lean, crew):  # noqa: F811
    from hashlib import sha256

    from book_builder.bridge_assertions import Rejected
    from pilot_tests.test_sop_sites import release

    call, enable = lean
    request, _, _ = crew
    enable("procedures", supervisors=[OTHER])
    enable("documents")
    file = upload(request, sample_pdf())
    assert request("/documents/approve", **(file | {"kind": "sop"}))[0] == 200
    source = SOURCE | {"manual": True, "page": 1, "sha256": file["sha256"]}
    assert save(call, _content(source).model_dump(mode="json"))[0] == 200
    assert review(call)[1]["outcome"] == "approved"
    detail = call("procedure", **ID, check_library_holds=True)[1]
    manual = f"INS-10\t1\t0\t{detail['source_snapshot']}\t{file['sha256']}\n"
    plain = "SECOND\t1\t0\t\t\n"

    def check(expected, selection="all", **filters):
        status, result = call("procedures", show="approved", directory=True, archive_check=selection, **filters)
        assert status == 200 and result["items"] == [] and result["next_offset"] is None
        assert result["archive_snapshot"] == sha256(expected.encode()).hexdigest()

    check(manual)
    release(call, "SECOND", "Shared")
    # The same revision list may now contain an unusable original.
    check(manual + plain)
    check(plain, [1])
    check(plain, [0], search="SECOND")
    assert "archive_snapshot" not in call("procedures", show="approved", directory=True)[1]
    assert call("procedures", OPERATOR.sid, show="approved", directory=True, archive_check="all")[0] == 409
    for invalid in ([], [0, 0], [1, 0], [-1], [True], list(range(10001))):
        with pytest.raises(Rejected):
            call("procedures", show="approved", directory=True, archive_check=invalid)
    for filters in ({"search": "SECOND"}, {"offset": 1}, {"folder": "Shared"}, {"thumbnails": True}):
        with pytest.raises(Rejected):
            call("procedures", show="approved", directory=True, archive_check="all", **filters)
    assert call("procedures", show="approved", directory=True, archive_check=[2])[0] == 409
    # Supervising Procedures alone cannot reauthorize a controlled original.
    assert call("procedures", OTHER, show="approved", directory=True, archive_check="all")[0] == 409
    assert request("/documents/withdraw", code="WELD", revision="1", reason="Withdraw test manual")[0] == 200
    assert call("procedures", show="approved", directory=True, archive_check="all")[0] == 409
    check(plain, [1])


@pytest.mark.parametrize("size,state", [(8 * 1024 * 1024, "current"), (8 * 1024 * 1024 + 1, "unavailable")])
def test_staff_manual_must_fit_the_restricted_reader_while_page_links_remain_usable(size, state):
    db = Mock()
    db.execute.return_value = [_row(kind="sop", media_type="application/pdf", byte_length=size)]
    access = SimpleNamespace(supervised=["procedures"], enabled=["documents"])
    for manual, expected in ((False, "current"), (True, state)):
        result = sop_sources.for_read(
            db, _content(SOURCE | {"page": 1} | ({"manual": True} if manual else {})), None, access
        )
        assert result["source_status"][0].state == expected
