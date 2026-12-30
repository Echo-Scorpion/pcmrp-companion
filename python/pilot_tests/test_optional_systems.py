"""A company can try a workflow with a crew without changing everyone else's work."""

from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def configure(send, operations, *, sid=ADMIN.sid, key=None, **changes):  # noqa: F811
    body = {
        "expected_context": context(operations, sid=sid),
        "expected_revision": "0",
        "system": "dispatch",
        "mode": "pilot",
        "members": [OPERATOR.sid],
        "supervisors": [],
    } | changes
    return send("/users/configure-systems", sid, command_id=key or str(uuid4()), body=body)


def access(send, sid=OPERATOR.sid):
    return send("/users/access", sid, body={"include_systems": True})[1]["systems"]


def test_admin_can_pilot_and_retire_employee_work_without_removing_print_or_leaking_the_roster(users, operations):  # noqa: F811
    send, save, _ = users
    save()
    assert "systems" not in send("/users/access")[1]
    assert "systems" not in send("/users/access", body={"include_purchasing": True})[1]
    assert access(send) == {"revision": "0", "enabled": [], "supervised": []}
    assert send("/users/systems")[1]["settings"] == []
    with pytest.raises(Forbidden):
        send("/users/systems", OPERATOR.sid)
    with pytest.raises(Forbidden):
        configure(send, operations, sid=OPERATOR.sid)
    assert configure(send, operations)[0] == 200
    assert access(send) == {"revision": "1", "enabled": ["dispatch"], "supervised": []}
    assert access(send, OTHER)["enabled"] == []
    assert access(send, ADMIN.sid)["supervised"] == ["dispatch"]
    assert send("/users/systems")[1]["settings"][0]["members"] == [OPERATOR.sid]

    assert configure(send, operations, expected_revision="1", mode="off", members=[])[0] == 200
    assert not access(send)["enabled"]
    assert not access(send, ADMIN.sid)["enabled"]


def test_same_command_replays_but_stale_edit_or_mutated_retry_never_overwrites_another_switch(users, operations):  # noqa: F811
    send, _, _ = users
    key = str(uuid4())
    first = configure(send, operations, key=key)
    assert first == configure(send, operations, key=key)
    assert configure(send, operations, key=key, system="planning")[0] == 409
    assert configure(send, operations, system="planning")[0] == 409
    assert (
        configure(
            send,
            operations,
            expected_revision="1",
            system="planning",
            mode="everyone",
            members=[],
            supervisors=[OPERATOR.sid],
        )[0]
        == 200
    )
    assert configure(send, operations, key=key) == first
    assert access(send) == {"revision": "2", "enabled": ["dispatch", "planning"], "supervised": ["planning"]}
    with pytest.raises(ContextChanged):
        configure(send, operations, expected_context=context(operations, sid=OPERATOR.sid))


def test_bad_system_or_roster_is_refused_and_service_operations_enforce_the_current_scope(users, operations):  # noqa: F811
    from book_builder.service.systems import require_system

    send, _, _ = users
    for invalid in (
        {"system": "administrator"},
        {"mode": "off"},
        {"supervisors": [OTHER]},
        {"members": [OPERATOR.sid, OPERATOR.sid]},
        {"members": [], "mode": "everyone", "system": "agent-api"},
    ):
        with pytest.raises(Rejected):
            configure(send, operations, **invalid)
    assert configure(send, operations, members=[OTHER])[0] == 409
    assert access(send)["revision"] == "0"
    assert configure(send, operations)[0] == 200
    with operations.users.store.transaction() as connection:
        assert require_system(connection, OPERATOR, "dispatch") == "Operator"
        with pytest.raises(Forbidden):
            require_system(connection, OPERATOR, "dispatch", supervise=True)
        with pytest.raises(Forbidden):
            require_system(connection, ADMIN, "planning")
    assert configure(send, operations, mode="off", expected_revision="1", members=[])[0] == 200
    with operations.users.store.transaction() as connection:
        with pytest.raises(Forbidden):
            require_system(connection, OPERATOR, "dispatch")


def test_two_administrators_see_one_winner_for_the_same_rollout_version(users, operations):  # noqa: F811
    send, _, _ = users
    with ThreadPoolExecutor(2) as executor:
        attempts = [executor.submit(configure, send, operations, system=name) for name in ("sales", "dispatch")]
    assert sorted(item.result()[0] for item in attempts) == [200, 409]
    latest = access(send)
    assert latest["revision"] == "1"
    assert latest["enabled"] in (["sales"], ["dispatch"])


def test_agent_tools_remain_opt_in_for_admins_too_and_do_not_promote_operators(users, operations):  # noqa: F811
    send, _, _ = users
    assert configure(send, operations, system="agent-api")[0] == 200
    assert access(send, ADMIN.sid)["enabled"] == []
    assert access(send) == {"revision": "1", "enabled": ["agent-api"], "supervised": []}
