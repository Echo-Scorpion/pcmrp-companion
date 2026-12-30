"""Verify named service admission and client-visible schedule contracts without starting PostgreSQL."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.api import openapi
from book_builder.service.api_contract import parse_body
from book_builder.service.schedule_api import ScheduleCommand, SchedulePreview

CONTEXT = {"instance_id": str(uuid4()), "actor_sid": "S-1-5-21-1-2-3-1001"}


def test_schedule_paths_enforce_command_identity_and_pin_preview_context():
    schema = openapi()
    assert set(schema["components"]["schemas"]["RestrictedBooking"]["properties"]) == {"scenario_id", "revision"}
    for path in ("sources", "preview", "list", "open", "command"):
        route = "/schedule/" + path
        is_write = path == "command"
        key = str(uuid4())

        def request(command, route=route):
            return ServiceRequest("POST", route, b"{}", "application/json", CONTRACT, "", command)

        request(key if is_write else "").validate()
        with pytest.raises(Rejected):
            request("" if is_write else key).validate()
        operation = schema["paths"][route]["post"]
        assert [p["name"] for p in operation["parameters"]] == (
            ["X-PCMRP-Contract", "X-PCMRP-Command-Id"] if is_write else ["X-PCMRP-Contract"]
        )
        assert operation["responses"]["409"]["content"]["application/json"]["schema"]["$ref"].endswith(
            "/ScheduleProblem"
        )
    assert set(schema["components"]["schemas"]["SchedulePreview"]["required"]) >= {
        "expected_context",
        "generation_id",
        "policy_revision",
        "draft",
    }


def test_commands_cannot_supply_results_change_an_approval_or_omit_a_reason():
    import json

    review = {
        "expected_context": CONTEXT,
        "scenario_id": str(uuid4()),
        "expected_revision": "1",
        "action": "review",
        "reason": "Confirmed shift calendar",
    }
    assert parse_body(json.dumps(review).encode(), ScheduleCommand).action == "review"
    for changes in (
        {"reason": "  "},
        {"run": {}},
        {"draft": {"demand_ids": ["sales:1"]}},
        {"action": "save"},
        {"expected_revision": "0"},
        {"scenario_id": None},
    ):
        with pytest.raises(Rejected):
            parse_body(json.dumps(review | changes).encode(), ScheduleCommand)
    preview = {
        "expected_context": CONTEXT,
        "generation_id": "a" * 64,
        "policy_revision": "1",
        "draft": {"demand_ids": ["sales:1"]},
    }
    for extra in (
        {"links": {}},
        {"reserved": {}},
        {"draft": {"demand_ids": ["one", "one"]}},
        {"draft": {"demand_ids": ["one"], "rules": [{"part_number": "COMP", "supplier_id": "unused"}]}},
        {"draft": {"demand_ids": ["one"], "start_on": "2027-02-29"}},
    ):
        with pytest.raises(Rejected):
            parse_body(json.dumps(preview | extra).encode(), SchedulePreview)
