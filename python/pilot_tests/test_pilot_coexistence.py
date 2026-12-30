"""A pilot, a coworker on the existing workflow and their administrator on one signed service."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from typing import get_args
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from book_builder.service.systems import SystemId
from pilot_tests.test_dispatch import release_body
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_optional_systems import access, configure
from pilot_tests.test_sales_domain import document
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_sales import change
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

# A department page must be gated even if its deep link or a former request survives.
PAGES = {
    "dispatch": "/dispatch/queue",
    "picking": "/picking/jobs",
    "sales": "/sales/list",
    "planning": "/schedule/sources",
    "lead-times": "/lead-times/query",
    "documents": "/documents/list",
    "forms": "/forms/list",
    "kanban": "/lean/cards",
    "procedures": "/lean/procedures",
    "skills": "/lean/skills",
    "agent-api": "/agent-tools/connections",
}


def _read(send, app, system, sid):
    body = {} if system in ("dispatch", "sales") else {"expected_context": context(app, sid=sid)}
    if system == "lead-times":
        body["kind"] = "buy"
    status, view = send(PAGES[system], sid, body=body)
    assert status == 200, (system, status, view)
    return view


def _legacy(send, sid):
    status, roles = send("/users/access", sid)
    assert status == 200 and "systems" not in roles
    stock = send("/inventory/query", sid, body={"search": "COMP"})
    orders = send("/sales-orders/search", sid)
    assert stock[0] == orders[0] == 200
    assert stock[1]["result"]["items"][0]["partno"] == "COMP"
    assert orders[1]["result"]["items"][0]["sales_order"] == "SO1"
    return stock[1]["result"], orders[1]["result"]


def _switch(send, app, enabled):
    revision = int(send("/users/systems")[1]["revision"])
    for i, system in enumerate(PAGES, start=revision):
        status, receipt = configure(
            send,
            app,
            expected_revision=str(i),
            system=system,
            mode="pilot" if enabled else "off",
            members=[OPERATOR.sid] if enabled else [],
            supervisors=[OPERATOR.sid] if enabled and system == "skills" else [],
        )
        assert status == 200, (system, receipt)


def _during_shift(send, app, legacy, job, draft):
    # Ten simultaneous views share a single pool. These are interface and isolation
    # assertions, not a throughput claim or ten independent employees.
    group = ("dispatch", "picking", "sales", "planning", "lead-times", "documents", "forms", "kanban")
    ready = Barrier(len(group) + 2, timeout=60)

    def view(system):
        ready.wait()
        if system == "current":
            return _legacy(send, OTHER)
        if system == "office":
            return _read(send, app, "dispatch", ADMIN.sid)
        return _read(send, app, system, OPERATOR.sid)

    tasks = (*group, "current", "office")
    with ThreadPoolExecutor(max_workers=len(tasks)) as pool:
        observed = dict(zip(tasks, pool.map(view, tasks), strict=True))
    assert observed["current"] == legacy
    assert observed["dispatch"]["items"][0]["job_id"] == job
    assert observed["picking"]["jobs"][0]["job_id"] == job
    assert observed["sales"]["items"][0]["order_id"] == draft
    for name in ("skills", "procedures", "agent-api"):
        _read(send, app, name, OPERATOR.sid)
    for name in PAGES:
        with pytest.raises(Forbidden):
            _read(send, app, name, OTHER)
    with pytest.raises(Forbidden):
        _read(send, app, "agent-api", ADMIN.sid)


def test_all_pilots_can_pause_and_resume_while_the_previous_workflow_stays_available(users, operations):  # noqa: F811
    assert set(PAGES) == set(get_args(SystemId))
    send, save, _ = users
    assert save()[0] == 200
    legacy = _legacy(send, OTHER)
    original = _legacy(send, OPERATOR.sid)
    assert not access(send)["enabled"]
    _switch(send, operations, True)
    assert set(access(send)["enabled"]) == set(PAGES)
    assert access(send)["supervised"] == ["skills"]
    assert not access(send, OTHER)["enabled"]
    assert set(access(send, ADMIN.sid)["enabled"]) == set(PAGES) - {"agent-api"}

    body = release_body(send, operations)
    issued = send("/dispatch/release", body=body, command_id=str(uuid4()))
    assert issued[0] == 200, issued
    job = issued[1]["job_id"]
    pending = {"document": document(), "sid": OPERATOR.sid, "key": str(uuid4())}
    saved = change(operations, send, "save", **pending)
    assert saved[0] == 200, saved
    draft = saved[1]["order_id"]
    _during_shift(send, operations, legacy, job, draft)

    _switch(send, operations, False)
    for sid in (OPERATOR.sid, ADMIN.sid, OTHER):
        assert not access(send, sid)["enabled"]
    for area in PAGES:
        with pytest.raises(Forbidden):
            _read(send, operations, area, OPERATOR.sid)
    with pytest.raises(Forbidden):
        change(operations, send, "save", **pending)
    with pytest.raises(Forbidden):
        send("/dispatch/job", OPERATOR.sid, body={"job_id": job})
    assert _legacy(send, OPERATOR.sid) == original
    assert _legacy(send, OTHER) == legacy

    _switch(send, operations, True)
    assert change(operations, send, "save", **pending) == saved
    assert _read(send, operations, "sales", OPERATOR.sid)["total"] == 1
    _during_shift(send, operations, legacy, job, draft)
