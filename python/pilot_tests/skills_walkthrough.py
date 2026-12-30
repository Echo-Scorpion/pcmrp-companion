"""Opt-in Playwright adapter for the signed, disposable Skills fixture.

Run only through the Skills walkthrough. No network listener, application DSN,
service installation, seed file or local user lookup. EOF tears down the fixture.
"""

import json
import sys

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.admission import WRITE_ROUTES
from book_builder.service.store import Forbidden
from pilot_tests.conftest import _owned_postgres
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


@pytest.fixture(scope="session")
def local_postgres(tmp_path_factory):
    # Full synthetic desktop fixtures can start concurrently with other local suites.
    with _owned_postgres(tmp_path_factory, initialization_seconds=180) as cluster:
        yield cluster


def _reply(data):
    print("SKILLS_FIXTURE " + json.dumps(data, ensure_ascii=True), flush=True)


@pytest.mark.timeout(0)
def test_walkthrough(lean, operations, users):  # noqa: F811
    call, enable = lean
    send, _, _ = users
    enable("skills", members=[OTHER])
    enable("procedures", members=[OTHER])
    publish(call)
    people = {"supervisor": ADMIN.sid, "operator": OPERATOR.sid, "peer": OTHER}
    _reply({key: context(operations, sid=sid) for key, sid in people.items()})
    for line in sys.stdin:
        request = json.loads(line)
        if request.get("revoke"):
            enable("skills", off=True)
            _reply({"disabled": True})
            continue
        sid = people[request["actor"]]
        path = request["path"]
        assert path.startswith("/lean/")
        command_id = request.get("command") or ""
        assert bool(command_id) == (path in WRITE_ROUTES)
        body = request["body"]
        assert json.loads(body)["expected_context"] == context(operations, sid=sid)
        try:
            status, data = send(path, sid, command_id=command_id, body=body.encode())
        except Forbidden:
            status, data = 403, {"error": "forbidden"}
        except Rejected:
            status, data = 400, {"error": "request_json"}
        _reply({"status": status, "data": data})
