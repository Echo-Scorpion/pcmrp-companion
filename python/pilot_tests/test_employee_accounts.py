"""Exercise managed employees with a fresh private database and signed gateway requests."""

from hashlib import sha256
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

TEMP = "temporary synthetic password"
PERSONAL = "my synthetic personal password"
CHANGED = "a different personal password"


def session(result):
    assert result[0] == 200 and len(result[1]["session_token"]) == 43
    return "session:" + sha256(result[1]["session_token"].encode("ascii")).hexdigest()


def test_lifecycle_permissions_replay_and_disable(users, operations):  # noqa: F811
    send, save, _ = users
    command = {
        "expected_context": context(operations),
        "username": "New.Employee",
        "display_name": "New Employee",
        "temporary_password": TEMP,
        "permissions": FLAGS,
    }
    create_id = str(uuid4())

    def create(body, key=create_id, sid=ADMIN.sid):
        return send("/users/create-managed", sid, body=body, command_id=key)

    with pytest.raises(Forbidden):
        create(command | {"expected_context": context(operations, sid=OPERATOR.sid)}, str(uuid4()), OPERATOR.sid)
    assert create(command | {"temporary_password": "short"}, str(uuid4()))[0] == 422
    assert create(command | {"username": "Owner"}, str(uuid4()))[1]["status"] == "duplicate_username"
    added = create(command)
    assert added[0] == 200 and added[1]["revision"] == "1"
    sid = added[1]["sid"]
    assert create(command) == added
    assert create(command | {"temporary_password": CHANGED})[1]["status"] == "changed_command"
    assert create(command, str(uuid4()))[1]["status"] == "duplicate_username"
    assert "account_kind" not in send("/users/list")[1]["users"][0]
    listing = send("/users/list", body={"include_managed_details": True})[1]["users"]
    assert next(row for row in listing if row["sid"] == sid)["display_name"] == "New Employee"

    def login(password):
        return send("/auth/sign-in", BOOTSTRAP_SUBJECT, body={"username": "NEW.employee", "password": password})

    def activate(temporary, new):
        return send(
            "/auth/activate",
            BOOTSTRAP_SUBJECT,
            body={"username": "new.employee", "temporary_password": temporary, "new_password": new},
        )

    assert login(CHANGED)[0] == 401
    assert login(TEMP)[1] == {
        "contract": "companion-v1",
        "status": "password_change_required",
        "context": None,
        "session_token": None,
    }
    assert activate(TEMP, TEMP)[0] == 422
    enrolled = activate(TEMP, PERSONAL)
    assert enrolled[1]["context"] == context(operations, sid=sid)
    first = session(enrolled)
    assert login(TEMP)[0] == 401 and activate(TEMP, CHANGED)[0] == 401
    assert send("/users/access", first)[1]["permissions"] == FLAGS
    assert send("/inventory/query", first, body={"search": "COMP"})[0] == 200
    with pytest.raises(Forbidden):
        send("/users/list", first)
    with pytest.raises(Rejected):
        send("/users/access", BOOTSTRAP_SUBJECT)
    with pytest.raises(Rejected):
        send("/users/access", sid)
    second = session(login(PERSONAL))
    changed = session(
        send("/auth/change-password", first, body={"current_password": PERSONAL, "new_password": CHANGED})
    )
    with pytest.raises(Rejected):
        send("/users/access", second)
    with pytest.raises(Rejected):
        send("/users/access", first)
    assert login(PERSONAL)[0] == 401
    assert send("/auth/sign-out", changed)[0] == 200
    with pytest.raises(Rejected):
        send("/users/access", changed)
    signed = session(login(CHANGED))
    reset_body = {
        "expected_context": context(operations),
        "expected_sid": sid,
        "expected_revision": "1",
        "temporary_password": TEMP,
    }
    reset = send("/users/reset-password", body=reset_body, command_id=str(uuid4()))
    assert reset[0] == 200 and reset[1]["revision"] == "2"
    assert send("/users/reset-password", body=reset_body, command_id=str(uuid4()))[1]["status"] == "stale_user"
    with pytest.raises(Rejected):
        send("/users/access", signed)
    last = session(activate(TEMP, PERSONAL))
    assert save(r"Companion\new.employee", sid, "2", enabled=False)[0] == 200
    with pytest.raises(Rejected):
        send("/users/access", last)
    assert login(PERSONAL)[0] == 403
    assert save(r"Companion\new.employee", sid, "3", enabled=True)[0] == 200
    with pytest.raises(Rejected):
        send("/users/access", last)
    assert session(login(PERSONAL)) != last


def test_attempt_limits_expiry_and_audit_redaction(users, operations, policies):  # noqa: F811
    send, _, _ = users
    created = send(
        "/users/create-managed",
        body={
            "expected_context": context(operations),
            "username": "shift2",
            "display_name": "Second shift",
            "temporary_password": TEMP,
            "permissions": FLAGS,
        },
        command_id=str(uuid4()),
    )
    sid = created[1]["sid"]
    database = policies[3]

    def login(password):
        return send("/auth/sign-in", BOOTSTRAP_SUBJECT, body={"username": "shift2", "password": password})

    for _ in range(5):
        assert login(CHANGED)[0] == 401
    assert login(TEMP)[0] == 401
    database.execute(
        "UPDATE companion_service.employee_credentials SET locked_until=clock_timestamp()-interval '1s' WHERE sid=%s",
        (sid,),
    )
    assert login(TEMP)[1]["status"] == "password_change_required"
    database.execute(
        "UPDATE companion_service.employee_credentials SET temporary_until=clock_timestamp()-interval '1s' WHERE sid=%s",
        (sid,),
    )
    assert login(TEMP)[0] == 401
    assert (
        send(
            "/auth/activate",
            BOOTSTRAP_SUBJECT,
            body={"username": "shift2", "temporary_password": TEMP, "new_password": PERSONAL},
        )[0]
        == 401
    )
    assert (
        send(
            "/users/reset-password",
            body={
                "expected_context": context(operations),
                "expected_sid": sid,
                "expected_revision": "1",
                "temporary_password": CHANGED,
            },
            command_id=str(uuid4()),
        )[0]
        == 200
    )
    actor = session(
        send(
            "/auth/activate",
            BOOTSTRAP_SUBJECT,
            body={"username": "shift2", "temporary_password": CHANGED, "new_password": PERSONAL},
        )
    )
    database.execute(
        "UPDATE companion_service.employee_sessions SET expires_at=clock_timestamp()-interval '1s' WHERE sid=%s", (sid,)
    )
    with pytest.raises(Rejected):
        send("/users/access", actor)
    retained = database.execute(
        "SELECT details::text FROM companion_service.employee_commands WHERE sid=%s", (sid,)
    ).fetchall()
    assert len(retained) == 2
    assert all("password" not in row[0].replace("/users/reset-password", "") for row in retained)
    assert all(TEMP not in row[0] and CHANGED not in row[0] for row in retained)
