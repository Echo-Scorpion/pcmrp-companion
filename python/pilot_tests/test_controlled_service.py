"""Signed operations against a new disposable PostgreSQL database for each example."""

import base64
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from uuid import uuid4

import psycopg
import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged, DocumentNotFound
from book_builder.service.controlled_schema import verify_controlled_extension
from book_builder.service.controlled_values import CHUNK_BYTES
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_domain import FIELDS, SCOPE, VALID, file_for, sample_image, sample_pdf
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

LEFT = SCOPE | {"bom_revision": "D", "occurrence": "ROOT/010/020"}
RIGHT = LEFT | {"occurrence": "ROOT/010/030"}
FINISH = {"job": "WO-15", "serial": "23", "operation": "1 · Finish"}
MY_WORK = FINISH | {"part": "BRACKET", "order_number": "SO-43", "bom_revision": "D"}
TEMPLATE = {
    "code": "WELD",
    "title": "Bracket inspection",
    "label": "A",
    "expected_revision": "0",
    "scope": {"part": "BRACKET"},
    "instructions": "Check the joint before painting.",
    "reason": "Initial release",
    "confirmed": True,
    "fields": FIELDS,
}


@pytest.fixture
def crew(users, operations):  # noqa: F811
    send, save, _ = users

    def request(route, sid=ADMIN.sid, key=None, **data):
        body = {"expected_context": context(operations, sid=sid)} | data
        reading = route.endswith(("/list", "/detail", "/content"))
        return send(route, sid, body=body, command_id="" if reading else key or str(uuid4()))

    def switch(system, **changes):
        current = send("/users/systems")[1]["revision"]
        options = {"system": system, "expected_revision": current} | changes
        assert configure(send, operations, **options)[0] == 200

    return request, switch, save


def upload(request, data, media_type="application/pdf", *, sid=ADMIN.sid, upload_id=None):
    file = file_for(data, media_type).model_dump()
    upload_id = upload_id or str(uuid4())
    for offset in range(0, len(data), CHUNK_BYTES):
        key = str(uuid4())
        chunk = {
            "file": file,
            "upload_id": upload_id,
            "offset": offset,
            "data_base64": base64.b64encode(data[offset : offset + CHUNK_BYTES]).decode(),
        }
        status, receipt = request("/documents/upload", sid, key, **chunk)
        assert status == 200 and receipt["received"] == min(offset + CHUNK_BYTES, len(data))
        assert request("/documents/upload", sid, key, **chunk) == (status, receipt)
    return {k: v for k, v in TEMPLATE.items() if k != "fields"} | {
        "upload_id": upload_id,
        "sha256": file["sha256"],
        "kind": "drawing",
        "source": "SharePoint",
        "reference": "DW-15",
        "source_version": "004.20",
    }


def answers(values):
    return [{"key": key, "value": value} for key, value in values.items()]


def test_systems_are_independent_and_recheck_grants_even_on_replay(crew, operations):  # noqa: F811
    request, switch, save = crew
    for system in ("documents", "forms"):
        with pytest.raises(Forbidden):
            request("/" + system + "/list")
    save()
    switch("forms", members=[OPERATOR.sid, OTHER], supervisors=[OTHER])
    with pytest.raises(Forbidden):
        request("/documents/list", OTHER)
    with pytest.raises(Forbidden):
        request("/forms/approve", OPERATOR.sid, **TEMPLATE)
    key = str(uuid4())
    status, receipt = request("/forms/approve", OTHER, key, **TEMPLATE)
    assert status == 200 and receipt["revision"] == "1"
    assert request("/forms/approve", OTHER, key, **TEMPLATE) == (status, receipt)
    changed = TEMPLATE | {"instructions": "Different"}
    assert request("/forms/approve", OTHER, key, **changed) == (409, {"error": "changed_command"})
    with pytest.raises(ContextChanged):
        request("/forms/list", OTHER, expected_context=context(operations))
    with pytest.raises(Forbidden):
        request("/forms/issue", OTHER, code="WELD", revision="1", scope=LEFT)
    switch("forms", members=[OPERATOR.sid, OTHER])
    with pytest.raises(Forbidden):
        request("/forms/approve", OTHER, key, **TEMPLATE)
    switch("forms", mode="off", members=[])
    with pytest.raises(Forbidden):
        request("/forms/detail", OTHER, code="WELD")
    switch("forms")
    assert request("/forms/list", OPERATOR.sid)[1]["items"][0]["publication"]["approved"]["sid"] == OTHER
    assert request("/forms/list", OPERATOR.sid, scope={"part": "OTHER"})[1]["items"] == []
    assert len(request("/forms/list", OPERATOR.sid, search="bracket", scope={"part": "BRACKET"})[1]["items"]) == 1
    with pytest.raises(Forbidden):
        request("/forms/list", OTHER)


def test_managed_files_remain_pinned_by_occurrence_after_replacement_and_withdrawal(crew, policies, operations):  # noqa: F811
    request, switch, save = crew
    save()
    switch("documents")
    original = sample_pdf()
    approval = upload(request, original)
    for missing in ("reference", "source_version"):
        with pytest.raises(Rejected):
            request("/documents/approve", **{field: value for field, value in approval.items() if field != missing})
    key = str(uuid4())
    first = request("/documents/approve", key=key, **approval)
    assert first[0] == 200 and first[1]["revision"] == "1"
    assert request("/documents/approve", key=key, **approval) == first
    assert policies[3].execute("SELECT count(*) FROM companion_service.controlled_chunks").fetchone()[0] == 0
    pin = {"code": "WELD", "revision": "1", "scope": LEFT}
    assert request("/documents/pin", **(pin | {"scope": LEFT | {"part": "OTHER"}}))[0] == 409
    link = request("/documents/pin", **pin, note="Check the left tab.")[1]["link_id"]
    assert request("/documents/pin", **pin) == (409, {"error": "already_issued"})
    assert not request("/documents/list", view="links", scope=RIGHT)[1]["items"]
    right = request("/documents/pin", **(pin | {"scope": RIGHT}), note="Check the right tab.")[1]["link_id"]
    assert link != right
    assert len(request("/documents/list", view="links", scope=LEFT)[1]["items"]) == 1
    assert not request("/documents/list", view="links", status="review")[1]["items"]
    attachment = sample_image()
    replacement = upload(request, attachment, "image/png") | {
        "label": "B",
        "expected_revision": "1",
        "source": "Vault",
        "reference": "Item 0147",
        "source_version": "005.10",
    }
    assert request("/documents/approve", **replacement)[0] == 200
    latest = request("/documents/detail", code="WELD")[1]["definition"]
    assert latest["source"] == "Vault" and latest["reference"] == "Item 0147" and latest["source_version"] == "005.10"
    assert len(request("/documents/list", search="005.10")[1]["items"]) == 1
    assert not request("/documents/list", search="004.20")[1]["items"]
    assert request("/documents/pin", **pin) == (409, {"error": "stale_publication"})
    review = request("/documents/list", view="links", status="review")[1]["items"]
    assert {item["link"]["link_id"] for item in review} == {link, right}
    for link_id, scope, note in ((link, LEFT, "Check the left tab."), (right, RIGHT, "Check the right tab.")):
        selected = request("/documents/detail", OPERATOR.sid, link_id=link_id)[1]
        assert selected["publication"]["revision"] == "1"
        assert selected["definition"]["reference"] == "DW-15" and selected["definition"]["source_version"] == "004.20"
        assert selected["link"]["note"] == note
        assert all(selected["link"]["scope"][key] == value for key, value in scope.items())
    assert request("/documents/detail", OPERATOR.sid, link_id=link)[1]["definition"]["pages"] == 2
    assert request("/documents/detail", OPERATOR.sid, code="WELD")[1]["definition"]["file"]["media_type"] == "image/png"
    fetch = {"code": "WELD", "revision": "1", "sha256": approval["sha256"]}
    prior = request("/documents/content", OPERATOR.sid, **fetch)[1]
    assert base64.b64decode(prior["data_base64"]) == original
    with pytest.raises(DocumentNotFound):
        request("/documents/content", **(fetch | {"revision": "2"}))
    with pytest.raises(Forbidden):
        request("/documents/content", OTHER, **fetch)
    with pytest.raises(Forbidden):
        request("/documents/pin", OPERATOR.sid, **pin)
    assert request("/documents/withdraw", code="WELD", revision="2", reason="Replace artwork")[0] == 200
    assert request("/documents/pin", **(pin | {"revision": "2"}))[0] == 409
    history = request("/documents/list", view="history", code="WELD")[1]["items"]
    assert [r["publication"]["status"] for r in history] == ["withdrawn", "superseded"]
    restoration = {k: v for k, v in approval.items() if k != "upload_id"}
    restoration.update(reuse_revision="1", expected_revision="2", label="C")
    bypass = restoration | {"source": "Engineering", "reference": None, "source_version": None}
    assert request("/documents/approve", **bypass) == (409, {"error": "source_mismatch"})
    for relabel in ({"reference": "Other drawing"}, {"source_version": "005.10"}):
        assert request("/documents/approve", **(restoration | relabel)) == (409, {"error": "source_mismatch"})
    assert request("/documents/approve", **restoration)[1]["revision"] == "3"
    retained = request("/documents/detail", code="WELD")[1]["definition"]
    assert retained["source"] == "SharePoint" and retained["source_version"] == "004.20"
    assert request("/documents/content", **(fetch | {"revision": "3"}))[1]["data_base64"] == prior["data_base64"]
    with operations.users.store.transaction(write=True) as connection:
        verify_controlled_extension(connection)
    with (
        pytest.raises(psycopg.errors.InsufficientPrivilege),
        operations.users.store.transaction(write=True) as connection,
    ):
        connection.execute("UPDATE companion_service.controlled_files SET content=NULL")


def test_staged_content_is_private_contiguous_digest_bound_and_never_a_path(crew, policies):  # noqa: F811
    request, switch, save = crew
    save()
    switch("documents", members=[OPERATOR.sid, OTHER], supervisors=[OTHER])
    invalid = b"%PDF pretending to be a file"
    assert request(
        "/documents/upload",
        upload_id=str(uuid4()),
        offset=0,
        file=file_for(invalid).model_dump(),
        data_base64=base64.b64encode(invalid).decode(),
    ) == (409, {"error": "invalid_original"})
    first = sample_image("JPEG")
    # A real JPEG with extra comment segments to cross the request limit.
    comment = b"\xff\xfe" + (50002).to_bytes(2, "big") + b"x" * 50000
    data = first[:2] + comment * 4 + first[2:]
    change = upload(request, data, "image/jpeg")
    assert request("/documents/approve", OTHER, **change) == (409, {"error": "upload_changed"})
    assert request("/documents/approve", **(change | {"sha256": "0" * 64}))[0] == 409
    with pytest.raises(Rejected):
        request("/documents/approve", **change, path="unsafe.pdf")
    assert request("/documents/approve", **change)[0] == 200
    assert policies[3].execute("SELECT sha256 FROM companion_service.controlled_files").fetchall() == [
        (sha256(data).hexdigest(),)
    ]
    late = {
        "file": file_for(data, "image/jpeg").model_dump(),
        "offset": CHUNK_BYTES,
        "upload_id": str(uuid4()),
        "data_base64": base64.b64encode(data[CHUNK_BYTES:]).decode(),
    }
    assert request("/documents/upload", **late) == (409, {"error": "upload_changed"})
    with pytest.raises(Forbidden):
        request("/documents/upload", OPERATOR.sid, **late)


def test_form_pin_draft_complete_correct_and_reopen_original_after_revision_change(crew, policies):  # noqa: F811
    request, switch, _ = crew
    switch("forms")
    assert request("/forms/approve", **TEMPLATE)[0] == 200
    issue = {"code": "WELD", "revision": "1", "scope": LEFT, "note": "Left bracket only"}
    assert request("/forms/issue", **(issue | {"scope": {"job": "WO-15"}}))[0] == 409
    link = request("/forms/issue", **issue)[1]["link_id"]
    assert request("/forms/issue", **issue)[0] == 409
    with pytest.raises(Forbidden):
        request("/forms/issue", OPERATOR.sid, **issue)
    submit = {
        "link_id": link,
        "expected_version": "0",
        "stage": "draft",
        "answers": answers({"side": "Left"}),
        "signed": False,
    }
    draft = request("/forms/respond", OPERATOR.sid, **submit)
    assert draft[0] == 200 and draft[1]["version"] == "1"
    assert request("/forms/respond", OPERATOR.sid, **submit) == (409, {"error": "stale_response"})
    later = TEMPLATE | {"fields": [FIELDS[-1]], "expected_revision": "1", "label": "B", "instructions": "Revised"}
    assert request("/forms/approve", **later)[0] == 200
    assert request("/forms/approve", **later) == (409, {"error": "stale_publication"})
    assert request("/forms/approve", **(later | {"expected_revision": "2"})) == (409, {"error": "duplicate_label"})
    assert request("/forms/issue", **issue)[0] == 409
    assert request("/forms/list", view="links", scope=LEFT, status="review")[1]["items"][0]["link"]["stage"] == "draft"
    complete = submit | {"expected_version": "1", "stage": "complete", "signed": True}
    assert request("/forms/respond", OPERATOR.sid, **complete) == (409, {"error": "invalid_response"})
    complete.update(answers=answers(VALID | {"surface": "Fail"}), note="Rework needed")
    key = str(uuid4())
    result = request("/forms/respond", OPERATOR.sid, key, **complete)
    assert result[1]["version"] == "2" and request("/forms/respond", OPERATOR.sid, key, **complete) == result
    assert request("/forms/respond", OPERATOR.sid, **(complete | {"expected_version": "2"}))[0] == 409
    assert request("/forms/list", view="links", status="exception")[1]["items"][0]["link"]["exceptions"] == ["surface"]
    correction = complete | {
        "expected_version": "2",
        "stage": "correct",
        "reason": "Wrong outcome was selected",
        "answers": answers(VALID),
        "note": "",
    }
    with pytest.raises(Forbidden):
        request("/forms/respond", OPERATOR.sid, **correction)
    assert request("/forms/respond", **correction)[1]["version"] == "3"
    old = request("/forms/detail", OPERATOR.sid, link_id=link, version="2")[1]
    assert old["publication"]["label"] == "A" and old["publication"]["latest_label"] == "B"
    assert old["definition"]["instructions"] == TEMPLATE["instructions"]
    assert old["entry"]["recorded"]["sid"] == OPERATOR.sid and old["entry"]["recorded"]["at"]
    assert old["entry"]["answers"] == complete["answers"] and old["entry"]["note"] == "Rework needed"
    latest = request("/forms/detail", OPERATOR.sid, link_id=link)[1]
    assert latest["entry"]["recorded"]["sid"] == ADMIN.sid and latest["entry"]["reason"] == correction["reason"]
    assert latest["entry"]["answers"] == answers(VALID) and latest["entry"]["version"] == "3"
    assert policies[3].execute("SELECT count(*) FROM companion_service.controlled_entries").fetchone()[0] == 3
    assert not request("/forms/list", view="links", status="open")[1]["items"]
    assert request("/forms/issue", **(issue | {"revision": "2"}))[1]["link_id"] != link


def test_my_work_matches_minimal_forms_and_rejects_duplicate_open_attempts(crew):
    request, switch, _ = crew
    switch("forms")
    assert request("/forms/approve", **(TEMPLATE | {"scope": {}}))[0] == 200
    issue = {"code": "WELD", "revision": "1"}

    def assigned(scope):
        records = request("/forms/list", OPERATOR.sid, view="links", status="open", scope=scope)[1]["items"]
        return [row["link"]["link_id"] for row in records]

    first = request("/forms/issue", **issue, scope=FINISH)[1]["link_id"]
    assert assigned(MY_WORK) == [first]
    for change in ({"job": "WO-16"}, {"serial": "24"}, {"operation": "2 · Finish"}, {"operation": "Finish"}):
        assert not assigned(MY_WORK | change)
    assert not assigned({"part": "BRACKET"})
    assert not assigned(MY_WORK | {"occurrence": "ROOT/010/020"})
    for scope in (MY_WORK, FINISH | {"part": "BRACKET"}, FINISH | {"order_number": "SO-43"}):
        assert request("/forms/issue", **issue, scope=scope) == (409, {"error": "already_issued"})
    completion = {
        "link_id": first,
        "stage": "complete",
        "answers": answers(VALID),
        "expected_version": "0",
        "signed": True,
    }
    assert request("/forms/respond", OPERATOR.sid, **completion)[0] == 200
    second = request("/forms/issue", **issue, scope=MY_WORK)[1]["link_id"]
    assert second != first and assigned(MY_WORK) == [second]
    assert request("/forms/issue", **issue, scope=FINISH) == (409, {"error": "already_issued"})
    for field in ("part", "order_number", "bom_revision"):
        wrong = MY_WORK | {field: "different"}
        assert not assigned(wrong)
        assert request("/forms/issue", **issue, scope=wrong) == (409, {"error": "scope_mismatch"})
    assert request("/forms/detail", OPERATOR.sid, link_id=first)[1]["entry"]["answers"] == completion["answers"]


def test_my_work_requires_exact_document_constraints_and_distinct_occurrences(crew):
    request, switch, _ = crew
    switch("documents")
    approval = upload(request, sample_pdf()) | {"scope": {}}
    assert request("/documents/approve", **approval)[0] == 200
    pin = {"code": "WELD", "revision": "1"}

    def assigned(scope):
        records = request("/documents/list", OPERATOR.sid, view="links", scope=scope)[1]["items"]
        return [row["link"]["link_id"] for row in records]

    part_only = {"part": MY_WORK["part"]}
    standalone = request("/documents/pin", **pin, scope=part_only)[1]["link_id"]
    assert assigned(part_only) == [standalone] and assigned(MY_WORK) == []
    constrained = MY_WORK | {"model": "ALPHA"}
    exact = request("/documents/pin", **pin, scope=constrained)[1]["link_id"]
    assert assigned(constrained) == [exact]
    assert assigned(MY_WORK) == [] and assigned(FINISH) == []
    for key in constrained:
        assert not assigned(constrained | {key: "different"})
    assert request("/documents/pin", **pin, scope=MY_WORK) == (409, {"error": "already_issued"})
    assert request("/documents/pin", **pin, scope=MY_WORK | {"model": "OTHER"}) == (409, {"error": "scope_mismatch"})
    for occurrence in ("ROOT/010/020", "ROOT/010/030"):
        target = MY_WORK | {"occurrence": occurrence}
        placement = request("/documents/pin", **pin, scope=target)[1]["link_id"]
        assert assigned(target) == [placement]
        assert not assigned(target | {"bom_revision": "E"})
    assert assigned(MY_WORK) == []


def test_history_distinguishes_a_signed_pass_from_a_later_correction_to_fail(crew):
    request, switch, _ = crew
    switch("forms")
    assert request("/forms/approve", **TEMPLATE)[0] == 200
    link_id = request("/forms/issue", code="WELD", revision="1", scope=SCOPE)[1]["link_id"]
    passed = {
        "link_id": link_id,
        "stage": "complete",
        "answers": answers(VALID),
        "expected_version": "0",
        "signed": True,
    }
    assert request("/forms/respond", OPERATOR.sid, **passed)[0] == 200
    failed = passed | {
        "stage": "correct",
        "answers": answers(VALID | {"surface": "Fail"}),
        "expected_version": "1",
        "reason": "Surface crack confirmed.",
        "note": "Reinspect before assembly.",
    }
    assert request("/forms/respond", **failed)[0] == 200
    old = request("/forms/detail", OPERATOR.sid, link_id=link_id, version="1")[1]
    new = request("/forms/detail", OPERATOR.sid, link_id=link_id)[1]
    assert old["entry"]["stage"] == "complete" and old["entry"]["version"] == "1"
    assert old["entry"]["answers"] == passed["answers"] and old["entry"]["exceptions"] == []
    assert old["publication"]["status"] == "current"
    assert old["link"] == new["link"] and old["link"]["version"] == "2"
    assert old["link"]["stage"] == "correct" and old["link"]["exceptions"] == ["surface"]
    assert new["entry"]["answers"] == failed["answers"] and new["entry"]["reason"] == failed["reason"]


def test_withdrawing_a_superseded_approval_stops_its_draft_but_keeps_the_replacement_usable(crew):
    request, switch, _ = crew
    switch("forms")
    assert request("/forms/approve", **TEMPLATE)[0] == 200
    issue = {"code": "WELD", "revision": "1", "scope": LEFT}
    first = request("/forms/issue", **issue)[1]["link_id"]
    draft = {
        "link_id": first,
        "expected_version": "0",
        "stage": "draft",
        "answers": answers({"side": "Left"}),
        "signed": False,
    }
    assert request("/forms/respond", OPERATOR.sid, **draft)[0] == 200
    assert request("/forms/approve", **(TEMPLATE | {"label": "B", "expected_revision": "1"}))[0] == 200
    replacement = issue | {"revision": "2"}
    second = request("/forms/issue", **replacement)[1]["link_id"]
    withdrawal = {"code": "WELD", "revision": "1", "reason": "Unsafe earlier instructions"}
    with pytest.raises(Forbidden):
        request("/forms/withdraw", OPERATOR.sid, **withdrawal)
    key = str(uuid4())
    result = request("/forms/withdraw", key=key, **withdrawal)
    assert result[0] == 200 and result[1]["revision"] == "1"
    assert request("/forms/withdraw", key=key, **withdrawal) == result
    for revision in ("1", "3"):
        assert request("/forms/withdraw", **(withdrawal | {"revision": revision})) == (
            409,
            {"error": "stale_publication"},
        )
    completion = draft | {"expected_version": "1", "stage": "complete", "answers": answers(VALID), "signed": True}
    assert request("/forms/respond", OPERATOR.sid, **completion) == (409, {"error": "withdrawn_form"})
    old = request("/forms/detail", OPERATOR.sid, link_id=first)[1]
    assert old["publication"]["withdrawal_reason"] == withdrawal["reason"]
    assert old["entry"]["stage"] == "draft" and old["entry"]["answers"] == draft["answers"]
    assert old["entry"]["version"] == "1" and old["publication"]["latest_label"] == "B"
    new = request("/forms/detail", OPERATOR.sid, link_id=second)[1]
    assert new["publication"]["status"] == "current" and new["publication"]["withdrawn"] is None
    completion.update(link_id=second, expected_version="0")
    assert request("/forms/respond", OPERATOR.sid, **completion)[0] == 200
    assert request("/forms/issue", **(replacement | {"scope": RIGHT}))[0] == 200
    history = request("/forms/list", view="history", code="WELD")[1]["items"]
    assert [item["publication"]["status"] for item in history] == ["current", "withdrawn"]


def test_racing_publications_and_responses_have_one_winner_and_withdrawal_blocks_new_work(crew):
    request, switch, _ = crew
    switch("forms")
    with ThreadPoolExecutor(2) as pool:
        attempts = [pool.submit(request, "/forms/approve", **(TEMPLATE | {"label": label})) for label in ("A", "B")]
        assert sorted(item.result()[0] for item in attempts) == [200, 409]
        link = request("/forms/issue", code="WELD", revision="1", scope=SCOPE)[1]["link_id"]
        draft = {"link_id": link, "expected_version": "0", "stage": "draft", "signed": False}
        attempts = [
            pool.submit(request, "/forms/respond", sid, **draft, answers=[]) for sid in (ADMIN.sid, OPERATOR.sid)
        ]
        assert sorted(item.result()[0] for item in attempts) == [200, 409]
    assert request("/forms/withdraw", code="WELD", revision="1", reason="Units under review")[0] == 200
    stopped = draft | {"expected_version": "1", "answers": []}
    assert request("/forms/respond", OPERATOR.sid, **stopped) == (409, {"error": "withdrawn_form"})
    assert request("/forms/detail", link_id=link)[1]["publication"]["withdrawal_reason"] == "Units under review"
