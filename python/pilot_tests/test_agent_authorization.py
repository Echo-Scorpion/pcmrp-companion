"""Run the actual read and authorization path with scripted storage rows. No PostgreSQL process."""

import json
from contextlib import contextmanager
from datetime import UTC, datetime
from unittest.mock import Mock
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service import agent_access
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.api_contract import ServiceContext
from book_builder.service.store import Forbidden
from pilot_tests.test_agent_records import inventory  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR


class ScriptedStore:
    """Supply only the rows used by signed-in reads. Real SQL and commit behavior have separate database tests."""

    def __init__(self, generation):
        self.context = ServiceContext(instance_id=str(uuid4()), actor_sid=OPERATOR.sid)
        self.principal = {"enabled": True, "role": "Operator"}
        self.system = {"system_id": "agent-api", "mode": "pilot", "members": [OPERATOR.sid], "supervisors": []}
        self.versions = {"system_revision": 1, "access_revision": 1, "revision": 1}
        self.grant = self.versions | {
            "connection_id": uuid4(),
            "action": "connect",
            "live": True,
            "session_tag": None,
            "scopes": ["find_inventory", "explain_demand"],
        }
        self.selection = {"active_generation": generation, "policy_revision": 2}
        self.usage = {"total": 0, "recent": 0, "repeated": False}
        self.audit = []
        self.locks = 0
        self.locked = False

    @contextmanager
    def transaction(self, *, write):
        assert write and not self.locked
        try:
            yield self
        finally:
            self.locked = False

    def state(self, connection, *, lock):
        assert connection is self and lock
        self.locks += 1
        self.locked = True
        return self.selection

    def execute(self, sql, args=()):
        if sql.startswith("SET LOCAL"):
            return
        assert self.locked
        if sql.startswith("INSERT INTO companion_service.agent_access_audit"):
            self.audit.append(args)
            return
        choices = (
            ("SELECT p.role,p.enabled", self.principal),
            ("SELECT system_id,mode,members", self.system),
            ("SELECT a.*, a.expires_at", self.grant),
            ("SELECT p.access_revision", self.versions),
            ("SELECT EXISTS", self.usage),
        )
        for prefix, row in choices:
            if sql.startswith(prefix):
                cursor = Mock()
                cursor.fetchone.return_value = row
                return cursor
        raise AssertionError("Unexpected storage operation")

    def run(self, catalog, operation="read", *, body=None, command_id=""):
        request = ServiceRequest(
            "POST",
            "/agent-tools/" + operation,
            json.dumps({"expected_context": self.context.model_dump(), **(body or {})}).encode(),
            "application/json",
            CONTRACT,
            "",
            command_id,
        )
        request.validate()
        return agent_access.execute_agent(self, catalog, OPERATOR, self.context, request)

    def read(self, catalog, **change):
        return self.run(
            catalog,
            body={
                "connection_id": str(self.grant["connection_id"]),
                "request_id": str(uuid4()),
                "query": {"tool": "find_inventory", "query": "COMP"},
            }
            | change,
        )


@pytest.fixture
def gate(monkeypatch):
    monkeypatch.setattr(agent_access, "planning_as_of_date", lambda: "2026-10-08")
    return ScriptedStore("a" * 64)


def test_permitted_read_has_two_checked_commits_and_never_stores_input(gate, inventory):  # noqa: F811
    gate.selection["active_generation"] = inventory.generation_id
    status, result = gate.read(inventory)
    assert status == 200 and result["answer"]["records"]["items"][0]["part_number"] == "COMP"
    assert result["answer"]["records"]["items"][0]["stock_unit"] == "EA"
    assert gate.locks == 2
    assert [event[6] for event in gate.audit] == ["started", "released"]
    assert "COMP" not in str(gate.audit)
    assert gate.audit[0][4] == gate.audit[1][4] and gate.audit[1][7] == inventory.generation_id


@pytest.mark.parametrize(
    ("group", "change"),
    [
        ("principal", {"enabled": False}),
        ("system", {"mode": "off"}),
        ("system", {"members": []}),
        ("grant", {"action": "revoke"}),
        ("grant", {"live": False}),
        ("grant", {"session_tag": "another-sign-in"}),
        ("grant", {"scopes": ["part_details"]}),
        ("versions", {"access_revision": 2}),
        ("versions", {"system_revision": 2}),
    ],
)
def test_current_grant_and_signin_are_required_before_reading_any_records(gate, group, change):
    getattr(gate, group).update(change)
    catalog = Mock()
    with pytest.raises(Forbidden):
        gate.read(catalog)
    assert not catalog.mock_calls
    assert gate.audit[0][5:7] == ("find_inventory", "denied")


def test_invalid_inputs_and_team_history_are_blocked_and_audited(gate):
    with pytest.raises(Rejected):
        gate.read(None, file="hidden")
    with pytest.raises(Forbidden):
        gate.run(None, "connections", body={"team": True})
    assert [event[5:7] for event in gate.audit] == [("invalid", "invalid"), ("review", "denied")]
    assert "hidden" not in str(gate.audit)


def test_each_team_page_requires_current_supervision_and_uses_the_exact_previous_boundary(gate, monkeypatch):
    expiry = datetime(2026, 10, 8, 12, 5, tzinfo=UTC)
    items = [
        {"connection_id": uuid4(), "employee": f"Employee {n}", "scopes": ["find_inventory"], "expires_at": expiry}
        for n in range(21)
    ]
    anchor = items[19]["connection_id"]
    original = gate.execute
    looked_up = []

    def execute(sql, args=()):
        if sql.startswith("SELECT expires_at FROM"):
            looked_up.append(args)
            cursor = Mock()
            cursor.fetchone.return_value = {"expires_at": expiry} if args == (anchor, 1) else None
            return cursor
        if sql.startswith("SELECT a.connection_id"):
            assert args[:3] == (True, OPERATOR.sid, 1)
            assert args[3:] in ((None, None, None), (anchor, expiry, anchor))
            cursor = Mock()
            cursor.fetchall.return_value = items if args[3] is None else items[20:]
            return cursor
        if sql.startswith("SELECT a.event_id"):
            cursor = Mock()
            cursor.fetchall.return_value = []
            return cursor
        return original(sql, args)

    monkeypatch.setattr(gate, "execute", execute)
    team_page = {"team": True, "after_connection_id": str(anchor)}
    with pytest.raises(Rejected):
        gate.run(None, "connections", body=team_page | {"team": False})
    with pytest.raises(Forbidden):
        gate.run(None, "connections", body=team_page)
    assert not looked_up
    gate.system["supervisors"] = [OPERATOR.sid]
    status, first = gate.run(None, "connections", body={"team": True})
    assert status == 200 and first["more_connections"] and len(first["connections"]) == 20
    assert first["connections"][-1]["connection_id"] == str(anchor)
    status, second = gate.run(None, "connections", body=team_page)
    assert status == 200 and not second["more_connections"]
    assert [row["employee"] for row in second["connections"]] == ["Employee 20"]
    gate.versions["system_revision"] += 1
    assert gate.run(None, "connections", body=team_page) == (409, {"error": "agent_changed"})
    gate.system["supervisors"] = []
    with pytest.raises(Forbidden):
        gate.run(None, "connections", body=team_page)
    assert looked_up == [(anchor, 1), (anchor, 2)]
    assert gate.audit[-1][5:7] == ("review", "denied")


def test_verify_earlier_stop_rechecks_supervision_and_cannot_change_the_target(gate, monkeypatch):
    employee = "S-1-5-21-1-2-3-1003"
    old, replacement, key = uuid4(), uuid4(), uuid4()
    gate.system["supervisors"] = [OPERATOR.sid]
    original = gate.execute
    receipts = []

    def execute(sql, args=()):
        cursor = Mock()
        if sql.startswith("SELECT * FROM companion_service.agent_connections WHERE connection_id="):
            cursor.fetchone.return_value = {"employee_sid": employee, "connection_id": args[0]}
            return cursor
        if sql.startswith("SELECT * FROM companion_service.agent_connections WHERE actor_sid="):
            receipts.append(args)
            cursor.fetchone.return_value = {"action": "revoke", "connection_id": old, "revision": 2, "expires_at": None}
            return cursor
        # Replaying a receipt must never issue another database write except the audit.
        return original(sql, args)

    monkeypatch.setattr(gate, "execute", execute)

    def retry(target):
        return gate.run(None, "revoke", body={"connection_id": str(target)}, command_id=str(key))

    first = retry(old)
    assert first[0] == 200 and first[1]["connection_id"] == str(old) and first[1]["expires_at"] is None
    assert retry(old) == first
    assert retry(replacement) == (409, {"error": "agent_changed"})
    gate.system["supervisors"] = []
    with pytest.raises(Forbidden):
        retry(old)
    assert receipts == [(OPERATOR.sid, key)] * 3
    assert [row[6] for row in gate.audit] == ["released", "released", "changed", "denied"]


@pytest.mark.parametrize(("change", "status"), [({"repeated": True}, 409), ({"recent": 10}, 503), ({"total": 30}, 503)])
def test_replay_and_caps_never_invoke_inventory(gate, change, status):
    gate.usage.update(change)
    catalog = Mock()
    assert gate.read(catalog)[0] == status
    assert not catalog.mock_calls and len(gate.audit) == 1


def test_revocation_in_flight_hides_even_a_complete_answer(gate, inventory, monkeypatch):  # noqa: F811
    gate.selection["active_generation"] = inventory.generation_id
    original = inventory.query

    def revoke(*args):
        assert not gate.locked
        page = original(*args)
        gate.grant["action"] = "revoke"
        return page

    monkeypatch.setattr(inventory, "query", revoke)
    with pytest.raises(Forbidden):
        gate.read(inventory)
    assert [event[6] for event in gate.audit] == ["started", "denied"]


def test_changed_generation_and_timeout_never_release_stale_answers(gate, inventory, monkeypatch):  # noqa: F811
    assert gate.read(inventory) == (409, {"error": "agent_changed"})
    gate.selection["active_generation"] = inventory.generation_id
    monkeypatch.setattr(agent_access, "READ_SECONDS", 0)
    assert gate.read(inventory) == (503, {"error": "unavailable"})
    assert all(event[6] != "released" for event in gate.audit)
