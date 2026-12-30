"""Signed, synthetic queries against the disposable service fixtures."""

import json
from uuid import uuid4

import pytest
from psycopg.errors import QueryCanceled

from book_builder.bridge_assertions import Rejected
from book_builder.service import agent_shop
from book_builder.service.agent_access_schema import install_agent_shop
from book_builder.service.database import EnrollmentMismatch
from book_builder.service.store import Forbidden
from pilot_tests.test_agent_access import Desktop
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_shared_tag_service import apply, card, rules
from pilot_tests.test_skills_training import assign, enroll, submit
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_source_publication import store  # noqa: F401

FIND = {"tool": "find_procedures", "query": "left hole"}
STEPS = {"tool": "procedure_steps", "procedure_id": "INS-10", "revision": "1"}
SKILL = {"tool": "skills_coverage", "skill_id": "CARD"}
CARD = {"tool": "kanban_card", "card_id": "K"}
MISSING = (404, {"error": "not_found"})


@pytest.fixture
def agents(lean, users, operations):  # noqa: F811
    _, enable = lean
    enable("agent-api", members=[OTHER])
    return Desktop(operations, users[0]), Desktop(operations, users[0], OTHER)


def records(desktop, identifier, query, **options):
    status, response = desktop.read(identifier, query, **options)
    assert status == 200, response
    answer = response["answer"]
    assert set(answer) == {"source", "records"}
    assert set(answer["source"]) == {"observed_at"}
    assert answer["records"]["tool"] == query["tool"]
    return answer["records"]


def test_approved_text_paginates_complete_steps_and_omits_private_drafts(lean, agents):  # noqa: F811
    call, enable = lean
    employee, other = agents
    with pytest.raises(Forbidden):
        employee.allow("find_procedures")
    enable("procedures")
    sample = procedure().model_dump(mode="json")
    sample["translations"][0]["steps"] *= 6
    publish(call, steps=sample["steps"] * 6, translations=sample["translations"])
    draft = procedure(title="Secret draft").model_dump(mode="json")
    assert call("save-procedure", expected_revision="1", expected_status="approved", content=draft)[0] == 200
    identifier = employee.allow("find_procedures")
    assert records(employee, identifier, FIND)["items"] == [
        {"procedure_id": "INS-10", "title": "Check left hole", "station": "Inspection", "revision": "1"}
    ]
    assert not records(employee, identifier, FIND | {"query": "Secret draft"})["items"]
    with pytest.raises(Forbidden):
        employee.read(identifier, STEPS)
    identifier = employee.allow("procedure_steps")
    with pytest.raises(Forbidden):
        other.read(identifier, STEPS)
    with pytest.raises(Rejected):
        employee.read(identifier, STEPS | {"decision": "approve"})
    request = str(uuid4())
    first = records(employee, identifier, STEPS, request_id=request)
    assert first["steps"][0]["warning"] == "Check the fixture."
    assert first["steps"][0]["has_check"] and "check" not in first["steps"][0]
    assert first["total"] == 12 and first["next_step"] == 11
    assert employee.read(identifier, STEPS, request_id=request) == (409, {"error": "agent_replay"})
    last = records(employee, identifier, STEPS | {"start_step": first["next_step"]})
    assert last["next_step"] is None and [step["number"] for step in last["steps"]] == [11, 12]
    assert employee.read(identifier, STEPS | {"revision": "2"}) == MISSING
    assert employee.read(identifier, STEPS | {"start_step": 13}) == MISSING
    assert employee.revoke(identifier)[0] == 200
    with pytest.raises(Forbidden):
        employee.read(identifier, STEPS)
    history = employee.review()["recent"]
    assert "left hole" not in json.dumps(history) and "fixture" not in json.dumps(history)
    assert {"released", "not_found", "replayed"} <= {
        row["outcome"] for row in history if row["operation"] == "procedure_steps"
    }


def test_open_from_assistant_checks_an_exact_approval_for_readers_without_disclosing_private_holds(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    link = dict(procedure_id="INS-10", revision="1", require_current_approval=True)
    for invalid in (dict(revision=None), dict(job="J56", operation="Test"), dict(check_library_holds=True)):
        with pytest.raises(Rejected):
            call("procedure", OPERATOR.sid, **(link | invalid))
    status, result = call("procedure", OPERATOR.sid, **link)
    assert status == 200 and result["selected"] == result["current"]
    assert result["held"] is False and result.get("reader_print", True) is True
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10", revision="1", check_library_holds=True)[0] == 409
    publish(call, "1", title="Revised")
    for actor in [OPERATOR.sid, ADMIN.sid]:
        assert call("procedure", actor, **link) == (409, {"error": "lean_not_approved"})
        assert call("procedure", actor, **(link | {"revision": "2"}))[1]["content"]["title"] == "Revised"
    # An unrelated job/history link to a specific old revision is still valid.
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10", revision="1")[1]["selected"]["revision"] == "1"
    assert call("sop-set-access", **proposal(call, {"reader_print": False, "groups": []}))[0] == 200
    assert call("procedure", OPERATOR.sid, **(link | {"revision": "2"})) == (409, {"error": "sop_print"})


def test_procedure_text_requires_current_revision_and_output_permission(lean, agents):  # noqa: F811
    call, enable = lean
    employee, _ = agents
    enable("procedures")
    publish(call)
    identifier = employee.allow("find_procedures", "procedure_steps")
    publish(call, "1", title="Revised")
    assert employee.read(identifier, STEPS) == MISSING
    assert records(employee, identifier, STEPS | {"revision": "2"})["title"] == "Revised"
    assert call("sop-set-access", **proposal(call, {"reader_print": False, "groups": []}))[0] == 200
    with pytest.raises(Forbidden):
        employee.read(identifier, FIND)
    with pytest.raises(Forbidden):
        employee.allow("procedure_steps")


def test_shared_visibility_applies_to_catalog_text_and_exact_card_without_supplier_data(lean, agents):  # noqa: F811
    call, enable = lean
    employee, _ = agents
    enable("procedures")
    enable("kanban", members=[OTHER])
    publish(call, tags=["Metrology"])
    assert call("save-cards", rows=[card("K", "Metrology")])[0] == 200
    identifier = employee.allow("find_procedures", "procedure_steps", "kanban_card")
    row = records(employee, identifier, CARD)
    assert row == dict(
        **CARD,
        screen="Kanban",
        version="1",
        part_number="CLIP",
        area="Stores",
        bin="L",
        stock_unit="EA",
        trigger="20",
        refill="40",
        needs_label=True,
    )
    apply(call, rules(OTHER))
    assert not records(employee, identifier, FIND)["items"]
    assert employee.read(identifier, STEPS) == MISSING
    assert employee.read(identifier, CARD) == employee.read(identifier, CARD | {"card_id": "UNKNOWN"}) == MISSING


def test_coverage_returns_counts_only_and_role_restoration_requires_new_consent(lean, agents):  # noqa: F811
    call, enable = lean
    employee, supervisor = agents
    enroll(call, enable)
    codes = assign(call)
    enable("skills", supervisors=[OTHER])
    with pytest.raises(Forbidden):
        employee.allow("skills_coverage")
    identifier = supervisor.allow("skills_coverage")
    assert records(supervisor, identifier, SKILL) == dict(**SKILL, screen="Skills", targets=2, current=0, gaps=2)
    assert submit(call, codes["E-18"], 1)[0] == 200
    assert records(supervisor, identifier, SKILL) == dict(**SKILL, screen="Skills", targets=2, current=1, gaps=1)
    enable("skills", members=[OTHER])
    enable("skills", supervisors=[OTHER])
    assert not supervisor.review()["connections"]
    with pytest.raises(Forbidden):
        supervisor.read(identifier, SKILL)
    assert supervisor.allow("skills_coverage") != identifier


def test_cancelled_read_cannot_leak_partial_data_or_reuse_the_request(lean, agents, monkeypatch):  # noqa: F811
    call, enable = lean
    employee, _ = agents
    enable("procedures")
    publish(call)
    identifier = employee.allow("procedure_steps")
    request = str(uuid4())

    def interrupted(*_):
        raise QueryCanceled("Private record details")

    with monkeypatch.context() as patch:
        patch.setattr(agent_shop, "read", interrupted)
        assert employee.read(identifier, STEPS, request_id=request) == (503, {"error": "unavailable"})
    assert employee.read(identifier, STEPS, request_id=request) == (409, {"error": "agent_replay"})
    history = employee.review()["recent"]
    assert "Private record details" not in json.dumps(history)
    assert {e["outcome"] for e in history if e["operation"] == "procedure_steps"} == {"unavailable", "replayed"}
    assert records(employee, identifier, STEPS)["revision"] == "1"


def test_scope_upgrade_preserves_old_grants_and_refuses_partial_schema(agents, policies):  # noqa: F811
    employee, _ = agents
    identifier = employee.allow("find_inventory")
    owner = policies[3]
    assert not install_agent_shop(owner)
    owner.execute("""
        ALTER TABLE companion_service.agent_connections
            DROP CONSTRAINT agent_named_read_scopes,
            ADD CONSTRAINT agent_connections_scopes_check CHECK (
                scopes <@ ARRAY['find_inventory','part_details','explain_demand','work_order_components']);
        ALTER TABLE companion_service.agent_access_audit
            DROP CONSTRAINT agent_named_read_audit,
            ADD CONSTRAINT agent_access_audit_operation_check CHECK (operation IN (
                'find_inventory','part_details','explain_demand','work_order_components',
                'connect','revoke','review','invalid'));
    """)
    assert install_agent_shop(owner) and not install_agent_shop(owner)
    (entry,) = employee.review()["connections"]
    assert entry["connection_id"] == identifier and entry["scopes"] == ["find_inventory"]
    with pytest.raises(Forbidden):
        employee.read(identifier, FIND)
    with owner.transaction(force_rollback=True):
        owner.execute("ALTER TABLE companion_service.agent_access_audit DROP CONSTRAINT agent_named_read_audit")
        with pytest.raises(EnrollmentMismatch):
            install_agent_shop(owner)
