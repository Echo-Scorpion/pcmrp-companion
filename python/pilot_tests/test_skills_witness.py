"""Two distinct pens on one short-lived phone link. No current employees or devices involved."""

from datetime import timedelta
from hashlib import sha256
from uuid import uuid4

import pytest

from book_builder.service import skills_witness
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_domain import sample_image, sample_pdf
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_evidence import FILE, HIDDEN, KEY, LABEL, RECORD, TARGET, _parts, _prepare
from pilot_tests.test_skills_groups import GROUP, _observation
from pilot_tests.test_skills_training import TODAY, TRAINEE
from pilot_tests.test_sop_capture_values import DEST, HASH, PAIR, TICKET
from pilot_tests.test_source_publication import store  # noqa: F401

CLOSED = (409, {"error": "sop_pair"})
REVIEW = dict(
    **KEY,
    assessment=RECORD
    | dict(
        trainer="Private trainer note",
        evidence="Private notes",
        notes="Private follow-up",
        activity_details="Private activity",
    ),
)
OPEN = dict(pair_id=PAIR, ticket_sha256=HASH, action="open")
PHONE = "skills-witness-phone"
DESK = "skills-witness-desk"
ALT = sha256(b"B" * 32).hexdigest()
OTHER_REQUEST = dict(action="open", pair_id="C" + ALT[:24].upper(), ticket_sha256=ALT)


@pytest.fixture
def witness(lean, monkeypatch):  # noqa: F811
    call, enable = _prepare(lean)
    enable("skills", supervisors=[OTHER])
    enable("procedures", supervisors=[OTHER])
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", "https://staff.test")
    monkeypatch.setattr(skills_witness, "token_hex", lambda _: TICKET)
    return call, enable


def open_pair(call, record, sid=ADMIN.sid):
    status, offer = call(DESK, sid, record=record)
    assert status == 200 and offer["state"] == "offer" and offer["qr"]
    assert offer["ticket_sha256"] == HASH and offer["pair_id"] == PAIR
    assert call(PHONE, sid, ticket=TICKET) == CLOSED
    request = dict(command=str(uuid4()), record=record, **OPEN)
    first = call("skills-pair", sid, **request)
    assert first[0] == 200 and first[1]["reference"] == PAIR and first[1]["revision"] == "1", first
    assert call("skills-pair", sid, **request) == first
    assert call("skills-pair", sid, record=record, **OPEN) == CLOSED
    status, only = call(PHONE, sid, ticket=TICKET)
    assert status == 200 and only["employee"] == "Jules Vale" and only["employee_id"] == "E-18", only
    assert only["skill_id"] == "GAUGE" and only["level"] == record["assessment"]["level"]
    assert only["state"] == "waiting" and only["code"] == PAIR[-4:]
    assert all(k not in str(only) for k in ("Private", "E-19", "signatures", "evidence", "qr", "ticket", "original"))
    return dict(
        command=str(uuid4()),
        ticket=TICKET,
        confirmed=True,
        signatures=dict(
            trainer=dict(name=only["trainer"], ink=[[[1, 2], [3, 4]]]),
            operator=dict(name=only["employee"], ink=[[[10, 2], [21, 3]]]),
        ),
    )


def test_one_observation_survives_missed_replies_with_both_marks(witness, operations, policies):  # noqa: F811
    call, _ = witness
    record = REVIEW | dict(expected_context=context(operations))
    command = open_pair(call, record)
    staged = (
        policies[3]
        .execute(
            "SELECT destination->'skills_witness' FROM companion_service.sop_capture_inbox WHERE pair_id=%s",
            (PAIR,),
        )
        .fetchone()
    )
    assert staged and "Private" not in str(staged)
    pending = call(DESK, record=record, pair_id=PAIR)[1]
    assert pending["state"] == "waiting" and "qr" not in pending
    assert call("sop-phone", ticket=TICKET) == CLOSED
    assert call("sop-pair", scope=DEST, **OTHER_REQUEST) == CLOSED
    assert call(PHONE, OTHER, ticket=TICKET) == CLOSED
    with pytest.raises(Forbidden):
        call(PHONE, TRAINEE, ticket=TICKET)
    assert call("assess", **REVIEW, witness_pair_id=PAIR) == CLOSED
    wrong = command["signatures"] | dict(operator=dict(name="Someone else", ink=[[[1, 3], [20, 20]]]))
    assert call("skills-sign", **(command | dict(command=str(uuid4()), signatures=wrong))) == (
        409,
        {"error": "skills_evidence"},
    )
    result = call("skills-sign", **command)
    assert result[0] == 200 and result[1]["reference"] == PAIR, result
    assert call("skills-sign", **command) == result
    assert call("skills-sign", **(command | dict(command=str(uuid4())))) == CLOSED
    assert call(PHONE, ticket=TICKET)[1]["state"] == "ready"
    ready = call(DESK, record=record, pair_id=PAIR)[1]
    assert ready["state"] == "ready" and ready["operator"] == "Jules Vale" and "ink" not in str(ready)
    for change in (
        dict(level=4),
        dict(evidence="Replacement"),
        dict(notes="Another follow-up"),
        dict(activity_details="Another activity"),
        dict(assessed_on="2020-01-01"),
    ):
        revised = REVIEW | dict(assessment=REVIEW["assessment"] | change)
        assert call("assess", **revised, witness_pair_id=PAIR) == CLOSED
    assert len(call("skill-history", **LABEL)[1]["events"]) == 1
    request = REVIEW | dict(witness_pair_id=PAIR, command=str(uuid4()))
    saved = call("assess", **request)
    assert saved[0] == 200 and saved[1]["revision"] == "2", saved
    assert call("assess", **request) == saved
    events = call("skill-history", **LABEL)[1]["events"]
    assert len(events) == 2 and events[0]["assessment"]["signatures"] == command["signatures"]
    assert events[0]["assessment"]["evidence"] == "Private notes" and events[0]["has_signatures"]
    assert events[0]["assessment"]["notes"] == "Private follow-up"
    assert events[0]["assessment"]["activity_details"] == "Private activity"
    assert call(PHONE, ticket=TICKET) == CLOSED
    assert call("skills-sign", **command) == CLOSED
    assert not policies[3].execute("SELECT 1 FROM companion_service.sop_capture_parts").fetchone()


@pytest.mark.parametrize("level", [0, 4])
@pytest.mark.parametrize("mime", ["application/pdf", "image/png"])
def test_failed_certificate_attachment_rolls_back_both_marks_and_preserves_the_review(witness, operations, level, mime):  # noqa: F811
    call, _ = witness
    (part,) = _parts(sample_pdf() if mime == "application/pdf" else sample_image(), mime)
    expiry = (TODAY + timedelta(days=30)).isoformat()
    evidence = REVIEW["assessment"] | dict(level=level, certificate=part["file"], expires_on=expiry)
    draft = KEY | dict(assessment=evidence, upload_id=part["upload_id"])
    record = draft | dict(expected_context=context(operations))
    marks = open_pair(call, record)
    mobile = call(PHONE, ticket=TICKET)[1]
    assert mobile["level"] == level and mobile["expires_on"] == expiry
    assert all(secret not in str(mobile) for secret in (part["upload_id"], part["file"]["sha256"], mime, "certificate"))
    assert call("skills-sign", **marks)[0] == 200

    # The phone sends before the desktop attaches bytes. No other original,
    # grade, private note or expiry can consume those drawings in the meantime.
    for changed in (
        dict(level=4 - level),
        dict(expires_on=None),
        dict(trainer="New provider"),
        dict(evidence="New notes"),
        dict(certificate=part["file"] | dict(sha256="0" * 64)),
        dict(certificate=part["file"] | dict(byte_length=part["file"]["byte_length"] + 1)),
    ):
        altered = draft | dict(assessment=evidence | changed)
        assert call("assess", **altered, witness_pair_id=PAIR) == CLOSED
    assert call("assess", **(draft | dict(upload_id=str(uuid4()))), witness_pair_id=PAIR) == CLOSED
    assert call("assess", **KEY, assessment=evidence | dict(certificate=None), witness_pair_id=PAIR) == CLOSED
    request = draft | dict(witness_pair_id=PAIR, command=str(uuid4()))
    assert call("assess", **request) == FILE
    assert call(DESK, record=record, pair_id=PAIR)[1]["state"] == "ready"
    assert call("skills-file", **LABEL, version="2") == HIDDEN
    assert len(call("skill-history", **LABEL)[1]["events"]) == 1

    assert call("skills-upload", **part)[0] == 200
    saved = call("assess", **request)
    assert saved[0] == 200 and saved[1]["revision"] == "2", saved
    assert call("assess", **request) == saved
    events = call("skill-history", **LABEL)[1]["events"]
    assert len(events) == 2 and events[0]["assessment"]["signatures"] == marks["signatures"]
    assert all(events[0]["assessment"][key] == value for key, value in evidence.items())
    assert call("skills-file", **LABEL, version="2")[1]["data_base64"] == part["data_base64"]
    assert call(PHONE, ticket=TICKET) == CLOSED


@pytest.mark.parametrize("stop", ["cancel", "expire", "revoke", "stale"])
def test_cancel_expiry_permission_and_newer_grade_prevent_delivery_and_commit(witness, operations, policies, stop):  # noqa: F811
    call, enable = witness
    record = REVIEW | dict(expected_context=context(operations, sid=OTHER))
    request = open_pair(call, record, OTHER)
    assert call("skills-sign", OTHER, **request)[0] == 200
    if stop == "cancel":
        assert call("skills-pair", OTHER, action="close", pair_id=PAIR)[0] == 200
    elif stop == "expire":
        policies[3].execute(
            "UPDATE companion_service.sop_capture_inbox SET expires_at=clock_timestamp()-interval '1 minute'"
        )
    elif stop == "stale":
        assert call("save-target", target=TARGET | dict(level=4), expected_version="1")[0] == 200
    else:
        enable("skills", members=[OTHER])
    for path, args in (
        (PHONE, dict(ticket=TICKET)),
        (DESK, dict(record=record, pair_id=PAIR)),
        ("skills-sign", request),
        ("assess", REVIEW | dict(witness_pair_id=PAIR)),
    ):
        if stop == "revoke":
            with pytest.raises(Forbidden):
                call(path, OTHER, **args)
        else:
            assert call(path, OTHER, **args)[0] == 409
    assert all(not event.get("has_signatures") for event in call("skill-history", **LABEL)[1]["events"])


@pytest.mark.parametrize("committed", [False, True])
def test_final_signature_retry_must_recheck_trainer_access_before_showing_the_receipt(
    witness, operations, committed  # noqa: F811
):
    call, enable = witness
    record = REVIEW | dict(expected_context=context(operations, sid=OTHER))
    signature = open_pair(call, record, OTHER)
    assert call("skills-sign", OTHER, **signature)[0] == 200
    assert call(DESK, OTHER, record=record, pair_id=PAIR)[1]["state"] == "ready"
    before = call("skill-history", **LABEL)[1]["events"]
    assert len(before) == 1 and not before[0].get("has_signatures")
    request = REVIEW | dict(witness_pair_id=PAIR, command=str(uuid4()))
    # Either the request never made it across the link or only the reply was lost.
    saved = call("assess", OTHER, **request) if committed else None
    if committed:
        assert saved[0] == 200 and saved[1]["revision"] == "2"
    enable("skills", members=[OTHER])
    for path, args in [
        ("assess", request),
        (DESK, dict(record=record, pair_id=PAIR)),
        (PHONE, dict(ticket=TICKET)),
    ]:
        with pytest.raises(Forbidden):
            call(path, OTHER, **args)
    current = call("skill-history", **LABEL)[1]["events"]
    assert len(current) == len(before) + int(committed)
    assert sum(bool(row.get("has_signatures")) for row in current) == int(committed)
    if not committed:
        assert current == before
        return

    enable("skills", supervisors=[OTHER])
    assert call("assess", OTHER, **request) == saved
    assert call("skill-history", **LABEL)[1]["events"] == current
    assert current[0]["assessment"]["signatures"] == signature["signatures"]
    assert call(PHONE, OTHER, ticket=TICKET) == CLOSED


def test_existing_procedure_recording_stays_private_and_can_be_finished(witness, operations):  # noqa: F811
    call, _ = witness
    record = REVIEW | dict(expected_context=context(operations))
    assert call("sop-pair", scope=DEST, **OPEN)[0] == 200
    assert call(PHONE, ticket=TICKET) == CLOSED
    assert call("skills-pair", record=record, **OTHER_REQUEST) == CLOSED
    assert call("skills-pair", action="close", pair_id=PAIR)[0] == 200
    assert call("sop-phone", ticket=TICKET)[0] == 200


def test_observation_pair_cannot_be_detached_from_group_and_session(witness, operations):  # noqa: F811
    call, _ = witness
    assert call("skills-group", **GROUP)[0] == 200
    draft = _observation("E-18", "Checked tool")
    command = open_pair(call, draft | dict(expected_context=context(operations)))
    assert call("skills-sign", **command)[0] == 200
    assert call("assess", **KEY, assessment=draft["assessment"], witness_pair_id=PAIR) == CLOSED
    saved = call("skills-observation", **draft, witness_pair_id=PAIR)
    assert saved[0] == 200, saved
    events = call("skill-history", **LABEL)[1]["events"]
    assert events[0]["assessment"]["signatures"] == command["signatures"]
