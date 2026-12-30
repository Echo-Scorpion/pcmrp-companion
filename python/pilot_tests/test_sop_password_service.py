"""Signed reads only, using detached synthetic approvals and physical copy events."""

import base64
from hashlib import sha256
from io import BytesIO
from secrets import token_urlsafe

import pytest
from pypdf import PdfReader

from book_builder.bridge_assertions import Rejected
from book_builder.service import sop_protected_pdf
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_posted_guides import TARGET, activate, posted  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_approval_pdfs import FIRST, SPANISH
from pilot_tests.test_sop_copies import COPY, issue, sample, upload
from pilot_tests.test_sop_sites import DENIED, NORTH, SOUTH, configure
from pilot_tests.test_source_publication import store  # noqa: F401

ROUTE = "sop-protected-pdf"
APPROVAL = dict(**FIRST, file=SPANISH)
STALE = (409, {"error": "stale_lean"})


def selection(call, target):
    route = "sop-copy" if "copy_id" in target else "sop-approval-pdfs"
    status, original = call(route, **target)
    assert status == 200
    item = original if "copy_id" in target else original["items"][0]
    return dict(**target, expected_state=original["state"], original_sha256=item["sha256"]), original


def download(call, target, **options):
    password = token_urlsafe(24)
    status, reply = call(ROUTE, **target, **options, password=password)
    assert status == 200
    assert password not in str(reply) and "password" not in reply
    assert reply["algorithm"] == "AES-256"
    for field in ("procedure_id", "revision", "original_sha256", "file", "copy_id"):
        assert reply.get(field) == target.get(field)
    data = base64.b64decode(reply["data"], validate=True)
    assert len(data) == reply["size"] <= sop_protected_pdf.MAX_PROTECTED
    assert sha256(data).hexdigest() == reply["sha256"] != reply["original_sha256"]
    document = PdfReader(BytesIO(data))
    assert document.is_encrypted and not document.decrypt("") and not document.decrypt(token_urlsafe(23))
    assert document.decrypt(password)
    assert len(document.pages) == reply["pages"]
    return "\n".join(page.extract_text() for page in document.pages)


def test_password_download_is_not_a_command_and_keeps_approved_and_issued_originals(posted, policy_instance):  # noqa: F811
    call, _, view = posted
    publish(call)
    token = activate(call)
    links = call("sop-posts", **TARGET)
    raw = sample()
    upload(call, raw)
    assert call("sop-issue", **issue(raw))[0] == 200
    approval, approved = selection(call, APPROVAL)
    copy, issued = selection(call, COPY)

    def ledger():
        with policy_instance.connect() as db:
            return db.execute(
                "SELECT (SELECT count(*) FROM companion_service.lean_commands) AS commands, "
                "(SELECT count(*) FROM companion_service.sop_copy_events) AS events, "
                "(SELECT count(*) FROM companion_service.sop_approval_pdfs) AS files"
            ).fetchone()

    before = ledger()
    audit = download(call, approval)
    assert "AUDIT ONLY" in audit and "DO NOT USE AT STATION" in audit
    assert "Mire la etiqueta" in audit and approved["items"][0]["source_sha256"] in audit
    assert COPY["copy_id"] in download(call, copy)
    assert selection(call, APPROVAL)[1] == approved and selection(call, COPY)[1] == issued
    assert call("sop-posts", **TARGET) == links
    assert view(token, "pdf")[1]["status"] == "pdf"
    assert ledger() == before
    for request in (copy, approval):
        with pytest.raises(Rejected):
            call(ROUTE, **request)
        with pytest.raises(Rejected):
            call(ROUTE, **request, password="")
        with pytest.raises(Forbidden):
            call(ROUTE, OPERATOR.sid, **request, password=token_urlsafe(20))
        wrong = request | {"original_sha256": "e" * 64}
        assert call(ROUTE, **wrong, password=token_urlsafe(20)) == STALE
    assert ledger() == before


def test_recheck_copy_state_after_encryption_and_recover_without_changing_history(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    raw = sample()
    upload(call, raw)
    assert call("sop-issue", **issue(raw))[0] == 200
    request, _ = selection(call, COPY)
    with sop_protected_pdf._WRITER:
        assert call(ROUTE, **request, password=token_urlsafe(20)) == (409, {"error": "sop_copy_busy"})
    protect = sop_protected_pdf.protect

    def place_during_save(*args):
        result = protect(*args)
        assert call("sop-placement", **COPY, expected_version="1", action="placed")[0] == 200
        return result

    with monkeypatch.context() as patch:
        patch.setattr(sop_protected_pdf, "protect", place_during_save)
        assert call(ROUTE, **request, password=token_urlsafe(20)) == STALE
    fresh, original = selection(call, COPY)
    assert original["state"]["status"] == "placed"
    assert COPY["copy_id"] in download(call, fresh)
    assert selection(call, COPY)[1] == original
    publish(call, "1", title="A different gauge")
    assert call(ROUTE, **fresh, password=token_urlsafe(20)) == STALE


def test_recheck_site_before_returning_a_protected_approval_and_keep_archives_audit_only(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="South / Mill")
    request, _ = selection(call, APPROVAL)
    assert "AUDIT ONLY" in download(call, request, sid=OTHER)
    protect = sop_protected_pdf.protect

    def revoke_during_save(*args):
        result = protect(*args)
        configure(call, NORTH, SOUTH)
        return result

    with monkeypatch.context() as patch:
        patch.setattr(sop_protected_pdf, "protect", revoke_during_save)
        assert call(ROUTE, OTHER, **request, password=token_urlsafe(20)) == DENIED
    assert call(ROUTE, OTHER, **request, password=token_urlsafe(20)) == DENIED
    assert call("sop-set-archived", **FIRST, expected_version="0", archived=True, reason="Retired")[0] == 200
    assert call(ROUTE, **request, password=token_urlsafe(20)) == STALE
    archived, _ = selection(call, APPROVAL)
    assert archived["expected_state"]["archived"]
    assert "DO NOT USE AT STATION" in download(call, archived)
    assert call("procedure", **FIRST) == DENIED
