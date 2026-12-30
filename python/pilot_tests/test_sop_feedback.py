"""Feedback stays with its author and the approved paper it refers to."""

import json
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.lean_values import scan_grid
from book_builder.service.sop_feedback import SopMyFeedbackQuery, feedback_code
from book_builder.service.store import Forbidden
from pilot_tests.test_dispatch import change, release_body
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, lean_release, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_sop_rules import visual_content
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_source_publication import store  # noqa: F401

SHEET = dict(procedure_id="INS-10", revision="1")
FEEDBACK = dict(**SHEET, expected_current="1", action="feedback", language="en", step=1, note="Mark the edge.")


@pytest.mark.parametrize(
    "fields",
    [
        {"revision": "1"},
        {"actor_sid": ADMIN.sid},
        {"all": True},
        {"offset": -1},
        {"procedure_id": "INS-10", "revision": "01"},
    ],
)
def test_personal_queries_have_no_actor_or_team_override(fields):
    expected = {"instance_id": str(uuid4()), "actor_sid": ADMIN.sid}
    with pytest.raises(ValidationError):
        SopMyFeedbackQuery.model_validate_json(json.dumps({"expected_context": expected, **fields}))


def test_longest_feedback_code_uses_only_the_instruction_and_exact_revision():
    key, revision = "A" * 31, "9223372036854775807"
    code = feedback_code(key, revision)
    assert code == f"FEEDBACK/{key}/{revision}" and len(code) <= 70
    assert len(scan_grid(code)) <= 57


def test_supervisor_closes_every_revision_without_losing_receipts_history_or_requests(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    assert publish(call) == "1"
    key = str(uuid4())
    recorded = call("record-procedure", OPERATOR.sid, command=key, **FEEDBACK)
    assert recorded[0] == 200
    settings = dict(scope="procedure", procedure_id="INS-10", expected_revision="0", enabled=False, note="Review")
    with pytest.raises(Forbidden):
        call("sop-feedback-policy", OPERATOR.sid)
    with pytest.raises(Forbidden):
        call("sop-set-feedback", OPERATOR.sid, **settings)
    change_id = str(uuid4())
    changed = call("sop-set-feedback", OTHER, command=change_id, **settings)
    assert changed[0] == 200 and changed[1]["outcome"] == "sop_configured"
    assert changed[1]["reference"] == "INS-10" and changed[1]["revision"] == "1"
    assert call("sop-set-feedback", OTHER, command=change_id, **settings) == changed
    assert call("sop-set-feedback", **settings) == (409, {"error": "stale_lean"})
    assert call("record-procedure", OPERATOR.sid, command=key, **FEEDBACK) == recorded
    assert call("record-procedure", OPERATOR.sid, **FEEDBACK) == (409, {"error": "sop_feedback_disabled"})
    assert call("record-procedure", OPERATOR.sid, **SHEET, expected_current="1", action="read", language="en")[0] == 200
    assert publish(call, "1", title="New title") == "2"
    for revision in ("1", "2"):
        sheet = call("procedure", OPERATOR.sid, procedure_id="INS-10", revision=revision)[1]
        assert sheet["feedback_enabled"] is False and not sheet.get("feedback_grid")
        assert sheet["grid"] == list(scan_grid("SOP/INS-10"))
        report = FEEDBACK | dict(revision=revision, expected_current="2")
        assert call("record-procedure", OPERATOR.sid, **report) == (409, {"error": "sop_feedback_disabled"})
    assert call("resolve-record", **SHEET, record_id=recorded[1]["reference"], resolution="Checked")[0] == 200
    (item,) = call("sop-my-feedback", OPERATOR.sid, **SHEET)[1]["items"]
    assert item["resolution"] == "Checked"
    assert (
        call("sop-request", OPERATOR.sid, title="Read the gauge", station="Bench 6", reason="Show the edge")[0] == 200
    )
    assert call("sop-set-feedback", **(settings | dict(enabled=True, expected_revision="1")))[0] == 200
    assert call("procedure", OPERATOR.sid, **SHEET)[1]["feedback_grid"] == list(scan_grid("FEEDBACK/INS-10/1"))
    assert call("record-procedure", OPERATOR.sid, **(FEEDBACK | dict(expected_current="2")))[0] == 200


def test_changing_the_future_default_preserves_drafts_and_batch_rechecks_its_total(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")

    def draft(key):
        assert save(call, procedure(procedure_id=key, translations=[]).model_dump(mode="json"))[0] == 200

    def policy(key=None):
        return call("sop-feedback-policy", procedure_id=key)[1]

    draft("FIRST")
    assert policy("FIRST")["enabled"] is True
    future = dict(expected_revision="0", scope="future", enabled=False, note="Pause new procedures")
    assert call("sop-set-feedback", **future)[1]["reference"] == "Feedback"
    draft("SECOND")
    assert policy("FIRST")["enabled"] is True and policy("SECOND")["enabled"] is False
    state = policy()
    assert state["existing_total"] == 2 and state["existing_enabled"] == 1 and not state["future_enabled"]
    existing = dict(scope="existing", expected_revision="1", expected_total=2, enabled=True, note="Current set")
    draft("THIRD")
    assert call("sop-set-feedback", **existing) == (409, {"error": "stale_lean"})
    assert call("sop-set-feedback", **(existing | dict(expected_total=3)))[0] == 200
    draft("FOURTH")
    assert policy()["existing_enabled"] == 3 and not policy("FOURTH")["enabled"]
    assert call("sop-set-feedback", **(future | dict(expected_revision="2", enabled=True)))[0] == 200
    assert policy()["future_enabled"] and not policy("FOURTH")["enabled"]
    assert call("sop-set-feedback", **(future | dict(expected_revision="3", scope="all", expected_total=4)))[0] == 200
    draft("FIFTH")
    assert policy()["existing_enabled"] == 0 and not policy()["future_enabled"]
    assert policy()["existing_total"] == 5


def test_signed_old_paper_retains_its_revision_and_only_the_reporter_sees_the_answer(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    assert publish(call) == "1"
    assert publish(call, "1", title="New title") == "2"
    detail = call("procedure", OPERATOR.sid, **SHEET)[1]
    assert detail["current"]["revision"] == "2"
    assert detail["selected"]["revision"] == "1"
    assert detail["grid"] == list(scan_grid("SOP/INS-10"))
    assert detail["feedback_grid"] == list(scan_grid("FEEDBACK/INS-10/1"))
    assert call("record-procedure", OPERATOR.sid, **FEEDBACK) == (409, {"error": "stale_lean"})
    report = FEEDBACK | {"expected_current": "2"}
    key = str(uuid4())
    result = call("record-procedure", OPERATOR.sid, command=key, **report)
    assert result[0] == 200 and result[1]["outcome"] == "recorded"
    assert call("record-procedure", OPERATOR.sid, command=key, **report) == result
    assert call("record-procedure", OTHER, **(report | {"note": "Other employee"}))[0] == 200
    assert call("record-procedure", OPERATOR.sid, **SHEET, expected_current="2", language="en", action="read")[0] == 200
    with pytest.raises(Forbidden):
        call("procedure-log", OPERATOR.sid, procedure_id="INS-10")
    response = call("sop-my-feedback", OPERATOR.sid, open_only=True)[1]
    assert response["next_offset"] is None
    (item,) = response["items"]
    assert item["title"] == "Check left hole" and item["revision"] == "1"
    assert item["note"] == "Mark the edge." and item["step"] == 1
    assert item["record_id"] == result[1]["reference"]
    assert item["resolved_at"] is item["resolution"] is None
    assert call("resolve-record", **SHEET, record_id=item["record_id"], resolution="Photo updated.")[0] == 200
    (closed,) = call("sop-my-feedback", OPERATOR.sid, **SHEET)[1]["items"]
    assert closed["resolved_at"] and closed["resolution"] == "Photo updated."
    assert not {"actor", "actor_name", "resolved_by", "resolved_by_name", "assignee", "answers"} & closed.keys()
    assert not call("sop-my-feedback", OPERATOR.sid, open_only=True)[1]["items"]
    assert not call("sop-my-feedback", OPERATOR.sid, procedure_id="INS-10", revision="2")[1]["items"]
    assert not call("sop-my-feedback")[1]["items"]
    assert call("sop-my-feedback", OTHER)[1]["items"][0]["note"] == "Other employee"


def test_signed_feedback_history_honours_linked_reader_rules_and_separate_print_policy(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    assert publish(call, tags=["Metrology"]) == "1"
    parent = procedure(procedure_id="SETUP", steps=[visual_content(media=[], link=SHEET)], translations=[]).model_dump(
        mode="json"
    )
    assert save(call, parent)[0] == 200
    assert not call("procedure", procedure_id="SETUP")[1].get("feedback_grid")
    assert review(call, procedure_id="SETUP")[1]["outcome"] == "approved"
    policy = proposal(call, {"groups": [], "reader_print": False})
    assert call("sop-set-access", **policy)[0] == 200
    detail = call("procedure", OPERATOR.sid, **SHEET)[1]
    assert not detail["reader_print"] and not detail.get("feedback_grid")
    for key in ("INS-10", "SETUP"):
        assert call("record-procedure", OPERATOR.sid, **(FEEDBACK | {"procedure_id": key}))[0] == 200
    assert len(call("sop-my-feedback", OPERATOR.sid)[1]["items"]) == 2
    assert call("sop-set-access", **proposal(call))[0] == 200
    for key in ("INS-10", "SETUP"):
        assert call("procedure", OPERATOR.sid, procedure_id=key, revision="1")[0] == 409
        assert call("record-procedure", OPERATOR.sid, **(FEEDBACK | {"procedure_id": key}))[0] == 409
    hidden = call("sop-my-feedback", OPERATOR.sid)[1]
    assert hidden["items"] == [] and hidden["next_offset"] is None


def test_signed_personal_paging_filters_released_jobs_before_counting(lean, lean_release):  # noqa: F811
    call, enable = lean
    enable("procedures")
    assert publish(call, operation="Inspect") == "1"
    job = lean_release("Numbered step", "Inspect", "Inspect")
    for n in range(20):
        assert call("record-procedure", OPERATOR.sid, **(FEEDBACK | {"note": f"Report {n}"}))[0] == 200
    links = dict(job=job, operation="Inspect", operation_id=1)
    assert call("record-procedure", OPERATOR.sid, **FEEDBACK, **links)[0] == 200
    first = call("sop-my-feedback", OPERATOR.sid)[1]
    assert first["next_offset"] == 20 and len(first["items"]) == 20
    last = call("sop-my-feedback", OPERATOR.sid, offset=20)[1]
    assert last["next_offset"] is None and len(last["items"]) == 1
    assert len({row["record_id"] for row in first["items"] + last["items"]}) == 21
    enable("dispatch", off=True)
    visible = call("sop-my-feedback", OPERATOR.sid)[1]
    assert visible["next_offset"] is None and len(visible["items"]) == 20
    assert all(row["job"] is None for row in visible["items"])
    enable("procedures", off=True)
    with pytest.raises(Forbidden):
        call("sop-my-feedback", OPERATOR.sid)


def test_signed_job_reader_can_follow_own_note_on_another_step_until_reassigned(lean, users, operations):  # noqa: F811
    call, enable = lean
    send, _, _ = users
    enable("procedures", members=[OTHER])
    enable("dispatch", members=[OTHER])
    assert publish(call, operation="Inspect") == "1"
    release = release_body(send, operations, reference="Two stations", steps=2)
    release["route"]["operations"][1]["worker_sids"] = [OTHER]
    status, released = send("/dispatch/release", body=release, command_id=str(uuid4()))
    assert status == 200
    job = released["job_id"]
    second = dict(job=job, operation=" Inspect ", operation_id=2)
    assert call("procedure", OPERATOR.sid, **SHEET, **second)[0] == 200
    run = FEEDBACK | dict(action="run", step=None, answers=[{"step": 1, "value": "pass"}, {"step": 2, "value": "13"}])
    assert call("record-procedure", OPERATOR.sid, **run, **second) == (409, {"error": "lean_operation"})
    status, receipt = call("record-procedure", OPERATOR.sid, **FEEDBACK, **second)
    assert status == 200
    assert call("resolve-record", **SHEET, record_id=receipt["reference"], resolution="Label fixed.")[0] == 200
    assert not call("sop-my-feedback", OTHER)[1]["items"]
    (item,) = call("sop-my-feedback", OPERATOR.sid)[1]["items"]
    assert item["job"] == job and item["resolution"] == "Label fixed."
    assert (
        change(
            send,
            operations,
            job,
            1,
            "assign",
            sid=ADMIN.sid,
            operation_id=1,
            worker_sids=[OTHER],
            reason="Shift handover",
        )[0]
        == 200
    )
    assert call("procedure", OPERATOR.sid, **SHEET, **second) == (409, {"error": "lean_operation"})
    assert not call("sop-my-feedback", OPERATOR.sid)[1]["items"]
