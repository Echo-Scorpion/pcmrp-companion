"""Signed service boundary and persistence. Use the repository's private disposable PostgreSQL fixtures only."""

import json
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service import agent_access
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.agent_access_schema import verify_agent_extension
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from pilot_tests.test_employee_accounts import PERSONAL, TEMP, session
from pilot_tests.test_inventory_admission import admitted, sign, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401

FIND = {"tool": "find_inventory", "query": "COMP"}


class Desktop:
    def __init__(self, service, send, employee=OPERATOR.sid, *, subject=None):
        self.context = context(service, sid=employee)
        self.send = send
        self.subject = subject or employee

    def post(self, operation, body, key=None):
        header = {"command_id": key or str(uuid4())} if operation in ("connect", "revoke") else {}
        return self.send(
            "/agent-tools/" + operation, self.subject, body={"expected_context": self.context, **body}, **header
        )

    def review(self, team=False, *, after=None):
        body = {"team": team}
        if after is not None:
            body["after_connection_id"] = after
        status, data = self.post("connections", body)
        assert status == 200
        return data

    def approval(self, *scopes):
        panel = self.review()
        return {
            "expected_revision": panel["revision"],
            "expected_system_revision": panel["system_revision"],
            "expected_access_revision": panel["access_revision"],
            "scopes": list(scopes or ["find_inventory"]),
        }

    def allow(self, *scopes):
        status, result = self.post("connect", self.approval(*scopes))
        assert status == 200
        return result["connection_id"]

    def read(self, identifier, query=FIND, *, request_id=None):
        return self.post(
            "read", {"connection_id": identifier, "query": query, "request_id": request_id or str(uuid4())}
        )

    def revoke(self, identifier, key=None):
        return self.post("revoke", {"connection_id": identifier}, key)


@pytest.fixture
def desktops(users, operations):  # noqa: F811
    send, save, _ = users
    assert save()[0] == 200
    assert configure(send, operations, system="agent-api", members=[OPERATOR.sid, OTHER], supervisors=[OTHER])[0] == 200
    return Desktop(operations, send), Desktop(operations, send, OTHER)


def test_no_default_or_admin_access_and_no_forged_subject(users, operations, signing_key):  # noqa: F811
    send, _, _ = users
    employee = Desktop(operations, send)
    administrator = Desktop(operations, send, ADMIN.sid)
    for desktop in (employee, administrator):
        with pytest.raises(Forbidden):
            desktop.review()
        with pytest.raises(Forbidden):
            desktop.read(str(uuid4()))
    assert configure(send, operations, system="agent-api")[0] == 200
    with pytest.raises(Forbidden):
        administrator.review(True)
    with pytest.raises(ContextChanged):
        employee.post("connections", {"expected_context": administrator.context})
    with pytest.raises(Rejected):
        employee.post("connect", employee.approval() | {"employee_sid": ADMIN.sid})
    with pytest.raises(Rejected):
        employee.post("read", {"path": "hidden", "query": {"tool": "read_sql"}})
    request = ServiceRequest(
        "POST",
        "/agent-tools/connections",
        json.dumps({"expected_context": employee.context}).encode(),
        "application/json",
        CONTRACT,
        "",
        "",
    )
    token = sign(signing_key, operations.admission, request, changes={"sub": OPERATOR.sid})
    assert operations.execute(token, request)[0] == 200
    with pytest.raises(Rejected, match="assertion_replay"):
        operations.execute(token, request)


def test_personal_consent_limits_projection_and_survives_only_until_revocation(desktops, operations, policies):  # noqa: F811
    employee, supervisor = desktops
    before = employee.approval()
    key = str(uuid4())
    approved = employee.post("connect", before, key)
    assert approved[0] == 200
    assert employee.post("connect", before, key) == approved
    assert employee.post("connect", before | {"scopes": ["part_details"]}, key)[0] == 409
    assert employee.post("connect", before)[0] == 409
    identifier = approved[1]["connection_id"]
    assert employee.review()["connections"][0]["connection_id"] == identifier
    with pytest.raises(Forbidden):
        employee.read(identifier, {"tool": "explain_demand", "part_number": "COMP"})
    with pytest.raises(Forbidden):
        supervisor.read(identifier)
    assert not supervisor.review()["connections"]
    with pytest.raises(Forbidden):
        employee.review(True)
    assert supervisor.review(True)["connections"][0]["connection_id"] == identifier
    req = str(uuid4())
    status, response = employee.read(identifier, request_id=req)
    assert status == 200 and response["request_id"] == req
    assert response["answer"]["records"]["items"][0]["on_hand"] == -2
    assert response["answer"]["records"]["items"][0]["stock_unit"] == "EA"
    assert response["answer"]["source"]["generation_id"] == policies[1].current().generation.generation_id
    assert OPERATOR.sid not in json.dumps(response["answer"])
    assert employee.read(identifier, request_id=req) == (409, {"error": "agent_replay"})
    assert employee.read(identifier, FIND | {"query": "UTLN"}, request_id=req)[0] == 409
    revoke_key = str(uuid4())
    stopped = supervisor.revoke(identifier, revoke_key)
    assert stopped[0] == 200 and not employee.review()["connections"]
    assert supervisor.revoke(identifier, revoke_key) == stopped
    with pytest.raises(Forbidden):
        employee.read(identifier)
    with pytest.raises(Forbidden):
        employee.post("connect", before, key)
    assert (
        configure(employee.send, operations, system="agent-api", expected_revision="1", members=[OPERATOR.sid, OTHER])[
            0
        ]
        == 200
    )
    with pytest.raises(Forbidden):
        supervisor.revoke(identifier, revoke_key)
    with pytest.raises(Forbidden):
        supervisor.review(True)
    history = employee.review()["recent"]
    assert {"released", "denied", "changed", "replayed"} <= {entry["outcome"] for entry in history}
    assert any(entry["operation"] == "find_inventory" and entry["generation_id"] for entry in history)
    assert not any(field in json.dumps(history) for field in ("COMP", "UTLN", "token", "query", "on_hand"))


def test_recovering_a_lost_revocation_receipt_cannot_touch_a_replacement_or_another_employee(desktops):
    employee, supervisor = desktops
    original = employee.allow()
    key = str(uuid4())
    receipt = supervisor.revoke(original, key)
    assert receipt[0] == 200
    replacement = employee.allow("part_details")
    assert replacement != original
    assert supervisor.revoke(original, key) == receipt
    assert supervisor.revoke(replacement, key) == (409, {"error": "agent_changed"})
    assert employee.revoke(original, key) == (409, {"error": "agent_changed"})
    (live,) = employee.review()["connections"]
    assert live["connection_id"] == replacement and live["scopes"] == ["part_details"]


def test_two_simultaneous_approvals_have_one_winner_and_old_stop_cannot_target_new_grant(desktops):
    employee, supervisor = desktops
    consent = employee.approval()
    with ThreadPoolExecutor(2) as pool:
        attempts = [pool.submit(employee.post, "connect", consent) for _ in range(2)]
    assert sorted(item.result()[0] for item in attempts) == [200, 409]
    (first,) = employee.review()["connections"]
    latest = employee.allow()
    assert supervisor.revoke(first["connection_id"])[0] == 409
    with pytest.raises(Forbidden):
        employee.read(first["connection_id"])
    assert employee.read(latest)[0] == 200
    assert employee.revoke(latest)[0] == 200


def test_ordinary_operator_cannot_read_or_revoke_another_grant_or_bypass_scope(desktops):
    employee, supervisor = desktops
    theirs = supervisor.allow("find_inventory")
    with pytest.raises(Forbidden):
        employee.revoke(theirs)
    with pytest.raises(Forbidden):
        employee.read(theirs)
    own = employee.allow("part_details", "work_order_components", "explain_demand")
    with pytest.raises(Forbidden):
        employee.read(own)
    for tool, part in (("part_details", "COMP"), ("work_order_components", "UTLN-TEST"), ("explain_demand", "COMP")):
        status, result = employee.read(own, {"tool": tool, "part_number": part})
        assert status == 200 and result["answer"]["records"]["tool"] == tool
        records = result["answer"]["records"]
        if tool == "work_order_components":
            assert records["assembly_stock_unit"] == records["components"][0]["stock_unit"] == "EA"
        else:
            assert records["stock_unit"] == "EA"
            assert all(line["stock_unit"] == "EA" for line in records.get("demands", []))
    assert len(supervisor.review(True)["connections"]) == 2
    assert len(employee.review()["connections"]) == 1


def test_supervisor_can_find_and_revoke_number_21_without_lending_or_inheriting_access(users, operations, policies):  # noqa: F811
    send, _, _ = users
    owner = policies[3]
    employees = [f"S-1-5-21-1-2-3-{2000 + i}" for i in range(21)]
    with owner.cursor() as cursor:
        cursor.executemany(
            "INSERT INTO companion_service.principals(sid,role,enabled) VALUES (%s,'Operator',true)",
            [(sid,) for sid in employees],
        )
    pilot = {"system": "agent-api", "members": [OPERATOR.sid, *employees]}
    assert configure(send, operations, **pilot, supervisors=[OPERATOR.sid])[0] == 200
    supervisor = Desktop(operations, send)
    issued = {Desktop(operations, send, sid).allow(): sid for sid in employees}
    # Force a tie at the page boundary so ordering by timestamp alone cannot pass.
    owner.execute(
        "UPDATE companion_service.agent_connections SET expires_at="
        "(SELECT min(expires_at) FROM companion_service.agent_connections) WHERE action='connect'"
    )
    first = supervisor.review(True)
    assert first["more_connections"] and len(first["connections"]) == 20
    expected = sorted(issued, reverse=True)
    assert [row["connection_id"] for row in first["connections"]] == expected[:20]
    anchor = expected[19]
    personal = Desktop(operations, send, employees[0])
    assert len(personal.review()["connections"]) == 1
    with pytest.raises(Rejected):
        personal.review(after=anchor)
    with pytest.raises(Forbidden):
        personal.review(True, after=anchor)
    # Expiry or revocation of the boundary must never skip the next employee.
    assert supervisor.revoke(anchor)[0] == 200
    second = supervisor.review(True, after=anchor)
    assert not second["more_connections"]
    (last,) = second["connections"]
    assert last["connection_id"] == expected[20] and last["employee"] == issued[expected[20]]
    with pytest.raises(Forbidden):
        supervisor.read(last["connection_id"])
    assert supervisor.revoke(last["connection_id"])[0] == 200
    assert not supervisor.review(True, after=anchor)["connections"]
    assert not Desktop(operations, send, last["employee"]).review()["connections"]
    assert configure(send, operations, **pilot, expected_revision="1")[0] == 200
    with pytest.raises(Forbidden):
        supervisor.review(True, after=anchor)


def test_revocation_during_a_cached_inventory_read_stops_release(desktops, operations, monkeypatch):  # noqa: F811
    employee, supervisor = desktops
    identifier = employee.allow()
    assert employee.read(identifier)[0] == 200
    original = operations.inventory.query

    def revoke_before_returning(*args, **kwargs):
        page = original(*args, **kwargs)
        assert supervisor.revoke(identifier)[0] == 200
        return page

    monkeypatch.setattr(operations.inventory, "query", revoke_before_returning)
    with pytest.raises(Forbidden):
        employee.read(identifier)
    assert employee.review()["recent"][0]["outcome"] == "denied"


def test_agent_expiry_access_and_rollout_fences(desktops, operations, policies, monkeypatch):  # noqa: F811
    employee, _ = desktops
    owner = policies[3]
    first = employee.allow()
    assert employee.read(first)[0] == 200
    with monkeypatch.context() as cap:
        cap.setattr(agent_access, "PER_MINUTE", 1)
        assert employee.read(first) == (503, {"error": "capacity"})
        cap.setattr(agent_access, "PER_MINUTE", 10)
        cap.setattr(agent_access, "MAX_CALLS", 1)
        assert employee.read(first) == (503, {"error": "capacity"})
    owner.execute(
        "UPDATE companion_service.agent_connections SET expires_at=clock_timestamp()-interval '1 second' "
        "WHERE connection_id=%s",
        (first,),
    )
    with pytest.raises(Forbidden):
        employee.read(first)
    second = employee.allow()
    owner.execute(
        "UPDATE companion_service.principals SET access_revision=access_revision+1 WHERE sid=%s", (OPERATOR.sid,)
    )
    with pytest.raises(Forbidden):
        employee.read(second)
    third = employee.allow()
    assert (
        configure(employee.send, operations, system="agent-api", expected_revision="1", mode="off", members=[])[0]
        == 200
    )
    with pytest.raises(Forbidden):
        employee.read(third)
    assert configure(employee.send, operations, system="agent-api", expected_revision="2")[0] == 200
    with pytest.raises(Forbidden):
        employee.read(third)
    assert not employee.review()["connections"]


def test_generation_pin_mid_read_publication_and_deadline_fence_the_answer(desktops, policies, monkeypatch):  # noqa: F811
    employee, _ = desktops
    _, sources, root, _ = policies
    identifier = employee.allow("part_details")
    query = {"tool": "part_details", "part_number": "COMP"}
    original = agent_access.read_records
    before = sources.current().generation.generation_id

    def publish(*args):
        result = original(*args)
        sources.publish(generation(root, stock=40), expected_generation=before)
        return result

    with monkeypatch.context() as publishing:
        publishing.setattr(agent_access, "read_records", publish)
        assert employee.read(identifier, query) == (409, {"error": "agent_changed"})
    assert employee.read(identifier, query | {"generation_id": before})[0] == 409
    assert employee.read(identifier, query)[1]["answer"]["records"]["on_hand"] == 40
    monkeypatch.setattr(agent_access, "READ_SECONDS", 0)
    assert employee.read(identifier, query) == (503, {"error": "unavailable"})


def test_managed_signins_never_share_connections_even_for_one_employee(users, operations):  # noqa: F811
    send, _, _ = users
    created = send(
        "/users/create-managed",
        body={
            "expected_context": context(operations),
            "username": "connector",
            "display_name": "Test employee",
            "temporary_password": TEMP,
            "permissions": FLAGS,
        },
        command_id=str(uuid4()),
    )
    sid = created[1]["sid"]
    assert configure(send, operations, system="agent-api", members=[sid])[0] == 200
    first = session(
        send(
            "/auth/activate",
            BOOTSTRAP_SUBJECT,
            body={"username": "connector", "temporary_password": TEMP, "new_password": PERSONAL},
        )
    )
    second = session(
        send(
            "/auth/sign-in",
            BOOTSTRAP_SUBJECT,
            body={"username": "connector", "password": PERSONAL},
        )
    )
    one = Desktop(operations, send, sid, subject=first)
    two = Desktop(operations, send, sid, subject=second)
    identifier = one.allow()
    assert one.read(identifier)[0] == 200
    with pytest.raises(Forbidden):
        two.read(identifier)
    assert send("/auth/sign-out", first)[0] == 200
    with pytest.raises(Rejected):
        one.read(identifier)
    assert not two.review()["connections"]


def test_enrolled_agent_tables_are_append_only_and_empty(service_database):  # noqa: F811
    with service_database.connect() as connection:
        verify_agent_extension(connection)
        assert connection.execute("SELECT count(*) AS n FROM companion_service.agent_connections").fetchone()["n"] == 0
    for sql in (
        "UPDATE companion_service.agent_connections SET scopes='{}'",
        "DELETE FROM companion_service.agent_access_audit",
        "TRUNCATE companion_service.agent_connections",
        "INSERT INTO companion_service.agent_access_schema VALUES (true,'')",
    ):
        with service_database.connect() as connection, pytest.raises(psycopg.errors.InsufficientPrivilege):
            connection.execute(sql)
