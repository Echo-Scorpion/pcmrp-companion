"""Closed contracts for proposed task assignments. No database required."""

import json

import pytest
from pydantic import ValidationError

from book_builder.service.lean_procedures import ProcedureReview, SaveProcedure
from book_builder.service.sop_mobile import SopMobileSave
from pilot_tests.test_lean_rules import CONTEXT, procedure
from pilot_tests.test_service_policy import OPERATOR


def test_proposals_reuse_the_task_calendar_and_preserve_old_command_bytes():
    def parse(**fields):
        body = {
            "expected_context": CONTEXT,
            "expected_revision": "0",
            "expected_status": None,
            "content": procedure().model_dump(mode="json"),
        }
        return SaveProcedure.model_validate_json(json.dumps(body | fields)).model_dump(mode="json")

    assert "tracking" not in parse()
    calendar = {"first_on": "2030-04-01", "due_time": "08:30", "zone": "UTC", "remind_minutes": 0}
    tracking = {"worker_sids": [OPERATOR.sid], "schedule": calendar}
    assert parse(tracking=tracking)["tracking"]["schedule"]["remind_minutes"] == 0
    with pytest.raises(ValidationError):
        parse(tracking=tracking, clear_tracking=True)
    assert parse(clear_tracking=True)["clear_tracking"] is True
    for override in (
        {"worker_sids": []},
        {"worker_sids": [OPERATOR.sid, OPERATOR.sid]},
        {"worker_sids": ["Name"]},
        {"schedule": calendar | {"repeat": "weekly"}},
        {"schedule": calendar | {"remind_minutes": -1}},
        {"schedule": calendar | {"due_time": "13:60"}},
        {"schedule": calendar | {"zone": "local"}},
        {"assign_now": True},
        {"job": "ORDER-1234"},
    ):
        with pytest.raises(ValidationError):
            parse(tracking=tracking | override)


def test_only_a_human_approval_may_confirm_a_specific_schedule():
    body = dict(
        expected_context=CONTEXT,
        procedure_id="INS-10",
        revision="1",
        decision="approve",
        reviewed_languages=["en"],
        note="Checked both workers",
    )
    assert "reviewed_tracking" not in ProcedureReview.model_validate_json(json.dumps(body)).model_dump()
    confirmation = body | {"reviewed_tracking": "a" * 64}
    assert ProcedureReview.model_validate_json(json.dumps(confirmation)).reviewed_tracking == "a" * 64
    for invalid in ({"decision": "return"}, {"decision": "withdraw"}, {"reviewed_tracking": True}):
        with pytest.raises(ValidationError):
            ProcedureReview.model_validate_json(json.dumps(confirmation | invalid))


def test_mobile_authoring_cannot_inject_or_cancel_a_supervisor_schedule():
    body = dict(
        expected_context=CONTEXT,
        expected_revision="0",
        expected_status=None,
        content=procedure(part_number=None, translations=[]).model_dump(mode="json"),
    )
    assert SopMobileSave.model_validate_json(json.dumps(body)).expected_revision == "0"
    plan = {"worker_sids": [OPERATOR.sid], "schedule": {"first_on": "2030-04-01", "due_time": "10:00"}}
    for override in ({"tracking": plan}, {"clear_tracking": True}):
        with pytest.raises(ValidationError):
            SopMobileSave.model_validate_json(json.dumps(body | override))
