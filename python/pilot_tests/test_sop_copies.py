"""Issued paper retains a reviewed, passive PDF and an append-only placement history."""

import base64
from hashlib import sha256
from io import BytesIO
from uuid import uuid4

import pytest
from reportlab.pdfgen import canvas

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

COPY = {"copy_id": "P" + "C" * 24, "procedure_id": "INS-10", "revision": "1"}


def sample(pages=1, link=False, *, copy_id=None):
    output = BytesIO()
    doc = canvas.Canvas(output, pagesize=(612, 792))
    for _ in range(pages):
        doc.drawString(60, 600, f"INS-10 Revision 1 {copy_id or COPY['copy_id']}")
        if link:
            doc.linkURL("https://example.invalid/", (65, 150, 186, 163))
        doc.showPage()
    doc.save()
    return output.getvalue()


def issue(raw):
    return dict(
        **COPY,
        sha256=sha256(raw).hexdigest(),
        size=len(raw),
        pages=1,
        location="Bay 4",
        language="en",
        paper={"steps_per_page": 2, "colour": "teal"},
        reviewed=True,
    )


def upload(call, raw, sid=ADMIN.sid):
    chunk = 180_000
    for part, start in enumerate(range(0, len(raw), chunk)):
        status, _ = call(
            "sop-upload",
            sid,
            purpose="instruction",
            sha256=sha256(raw).hexdigest(),
            size=len(raw),
            part=part,
            data=base64.b64encode(raw[start : start + chunk]).decode(),
        )
        assert status == 200


def test_recover_exact_bytes_place_and_retire_without_changing_the_instruction(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    raw = sample()
    request = issue(raw)
    identifier = str(uuid4())
    upload(call, raw)
    assert call("sop-issue", **(request | {"language": "fr"}))[0] == 409
    issued = call("sop-issue", command=identifier, **request)
    assert issued[0] == 200 and issued[1]["reference"] == COPY["copy_id"]
    assert call("sop-issue", command=identifier, **request) == issued
    assert call("sop-issue", command=identifier, **(request | {"location": "Bay 5"}))[0] == 409
    query = {"procedure_id": "INS-10"}
    current = call("sop-copies", **query)[1]["items"]
    assert len(current) == 1
    assert current[0]["status"] == "issued" and not current[0]["replace"]
    assert call("sop-copy", **COPY)[1]["state"] == dict(
        version="1", status="issued", current="1", held=False, replace=False
    )
    assert current[0]["paper"]["colour"] == "teal"
    assert current[0]["location"] == "Bay 4" and "data" not in current[0]
    assert call("sop-copies", **query, replacements=True)[1]["items"] == []
    command = dict(**COPY, expected_version="1", action="placed")
    placed = call("sop-placement", **command)
    assert placed[0] == 200 and placed[1]["revision"] == "2"
    assert call("sop-placement", **command)[0] == 409
    publish(call, "1", title="Updated spacing check")
    old = call("sop-copies", replacements=True)[1]["items"][0]
    assert old["status"] == "placed" and old["replace"] and old["current"] == "2"
    assert [row["action"] for row in old["events"]] == ["issued", "placed"]
    historical = call("sop-copy", **COPY)[1]
    assert historical.pop("state") == dict(version="2", status="placed", current="2", held=False, replace=True)
    assert historical["sha256"] == request["sha256"]
    assert base64.b64decode(historical["data"]) == raw
    assert call("sop-copy", **(COPY | {"revision": "2"}))[0] == 409
    assert call("sop-issue", command=identifier, **request) == issued
    upload(call, raw)
    assert call("sop-issue", **(request | {"copy_id": "P" + "E" * 24}))[0] == 409
    removed = dict(**COPY, action="withdrawn", expected_version="2", note="Removed the old sheet")
    assert call("sop-placement", **removed)[0] == 200
    assert call("sop-copies", replacements=True)[1]["items"] == []
    retired = call("sop-copies", **query)[1]["items"][0]
    assert retired["status"] == "withdrawn" and len(retired["events"]) == 3
    assert retired["events"][-1]["note"] == removed["note"]
    latest = call("sop-copy", **COPY)[1]
    assert latest.pop("state") == dict(version="3", status="withdrawn", current="2", held=False, replace=False)
    assert latest == historical
    assert call("sop-placement", **(command | {"expected_version": "3"}))[0] == 409
    assert call("procedure", **query)[1]["current"]["revision"] == "2"


def test_reject_missing_incomplete_foreign_unsafe_or_unreviewed_pdf_and_revocation(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call)
    for raw in (b"sample", sample(2), sample(link=True)):
        upload(call, raw)
        assert call("sop-issue", **issue(raw))[0] == 409
    raw = sample()
    upload(call, raw, OTHER)
    request = issue(raw)
    for reviewed in (False, 1, "true", None):
        with pytest.raises(Rejected):
            call("sop-issue", OTHER, **(request | {"reviewed": reviewed}))
    assert call("sop-issue", **request)[0] == 409
    with pytest.raises(Forbidden):
        call("sop-issue", OPERATOR.sid, **request)
    assert call("sop-copies")[1]["items"] == []
    command = str(uuid4())
    assert call("sop-issue", OTHER, command=command, **request)[0] == 200
    enable("procedures", members=[OTHER])
    for path, body in (
        ("sop-copies", {}),
        ("sop-copy", COPY),
        ("sop-issue", request | {"command": command}),
        ("sop-placement", COPY | {"action": "placed", "expected_version": "1"}),
    ):
        with pytest.raises(Forbidden):
            call(path, OTHER, **body)


def test_open_hold_blocks_placement_but_does_not_hide_existing_paper(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    raw = sample()
    upload(call, raw)
    assert call("sop-issue", **issue(raw))[0] == 200
    stop = call(
        "record-procedure",
        OPERATOR.sid,
        action="run",
        procedure_id="INS-10",
        revision="1",
        expected_current="1",
        language="en",
        job="J5",
        operation="Check",
        answers=[{"step": 1, "value": "fail"}],
        stopped=True,
        note="Loose part",
    )
    assert stop[1]["outcome"] == "held"
    assert call("sop-copies")[1]["items"][0]["held"]
    assert call("sop-copy", **COPY)[1]["state"] == dict(
        version="1", status="issued", current="1", held=True, replace=False
    )
    assert call("sop-placement", **COPY, action="placed", expected_version="1") == (409, {"error": "lean_hold"})
    assert call("sop-placement", **COPY, action="withdrawn", expected_version="1", note="Held")[0] == 200
