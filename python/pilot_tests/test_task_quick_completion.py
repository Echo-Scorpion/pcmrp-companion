"""Quick completion through the same signed task commands as an ordinary check."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

import psycopg
import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service import enrollment, lean_task_schema, user_schema
from book_builder.service.lean_schedule import TaskSchedule
from book_builder.service.lean_values import stored
from book_builder.service.store import Forbidden
from pilot_tests.test_dispatch import change as dispatch_change
from pilot_tests.test_dispatch import release_body
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_lean_tasks import begin, link, shift  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_task_hold_priority import hold


def simple(session, *, tomorrow=False):
    call, _, _, plan, advance = session
    steps = procedure().model_dump(mode="json")["steps"]
    for step in steps:
        step["check"] = None
    publish(call, "1", operation="Inspect", steps=steps)
    # PostgreSQL timestamps the saved event. Keep its station day away from midnight,
    # even if the test runs just before or after midnight UTC.
    now = datetime.now(UTC)
    zone = "UTC" if 2 <= now.hour < 20 else "Pacific/Honolulu"
    station = now.astimezone(ZoneInfo(zone)) + timedelta(days=int(tomorrow))
    simulated = datetime.fromisoformat(call("task-options")[1]["now"])
    advance((station - simulated) / timedelta(days=1))
    plan["schedule"] = {
        "first_on": station.date().isoformat(),
        "zone": zone,
        "due_time": (station + timedelta(minutes=25)).strftime("%H:%M"),
    }
    return plan | {"revision": "2", "serial": "000042"}


def quick(key):
    return begin(key, current="2") | {
        "revision": "2",
        "language": "en",
        "quick_complete": True,
        "performed": True,
        "serial": "000042",
    }


def test_quick_completion_keeps_one_signed_run_and_date_after_a_lost_reply(shift):  # noqa: F811
    call, _, _, _, _ = shift
    plan = simple(shift)
    assert call("task-options")[1]["procedures"][0]["quick_allowed"] is True
    with pytest.raises(Forbidden):
        call("task-assign", OPERATOR.sid, **plan, quick_complete=True)
    assign = str(uuid4())
    status, saved = call("task-assign", command=assign, **plan, quick_complete=True)
    assert status == 200
    assert call("task-assign", command=assign, **plan) == (409, {"error": "changed_command"})
    key = {"task_id": saved["reference"], "due_on": plan["schedule"]["first_on"]}
    item = call("task-detail", OPERATOR.sid, **key)[1]["item"]
    assert item["quick_language"] == "en" and item["status"] == "due"
    body = quick(key)
    assert call("task-submit", ADMIN.sid, **body) == (409, {"error": "lean_missing"})
    for invalid in (
        {"performed": False},
        {"stopped": True},
        {"note": "Damaged fixture"},
        {"answers": [{"step": 1, "value": "fail", "comment": "Broken guard"}]},
    ):
        with pytest.raises(Rejected):
            call("task-submit", OPERATOR.sid, **(body | invalid))
    for change in (
        {"serial": "42"},
        {"language": "es"},
        {"expected_event": "1"},
        {"revision": "1"},
        {"quick_complete": False},
    ):
        assert call("task-submit", OPERATOR.sid, **(body | change))[0] == 409
    cmd = str(uuid4())
    receipt = call("task-submit", OPERATOR.sid, command=cmd, **body)
    assert receipt[0] == 200 and receipt[1]["outcome"] == "recorded"
    assert call("task-submit", OPERATOR.sid, command=cmd, **body) == receipt
    assert call("task-submit", OPERATOR.sid, **body) == (409, {"error": "task_changed"})
    result = call("task-detail", **key)[1]["item"]
    assert result["status"] == "done" and not result["missed"] and not result.get("quick_language")
    (event,) = result["history"]
    assert event["action"] == "done" and event["quick_complete"] is True
    recorded = datetime.fromisoformat(event["at"]).astimezone(ZoneInfo(plan["schedule"]["zone"]))
    assert recorded.date().isoformat() == key["due_on"]
    assert event["actor"]["sid"] == event["worker"]["sid"] == OPERATOR.sid
    assert event["serial"] == "000042" and event["language"] == "en"
    assert event["answers"] == [] and event["note"] is None and event["photo"] is None
    (run,) = call("procedure-log", procedure_id="INS-10")[1]["entries"]
    assert run["record_id"] == event["record_id"] == receipt[1]["reference"]
    assert run["revision"] == "2" and run["job"] == item["job"] and run["operation"] == "Inspect"


def test_quick_completion_never_replaces_questions_evidence_or_an_open_run(shift):  # noqa: F811
    call, _, _, checked, _ = shift
    assert not call("task-options")[1]["procedures"][0].get("quick_allowed")
    assert call("task-assign", **checked, quick_complete=True)[0] == 409
    plan = simple(shift)
    for opted_in in (False, True):
        key = link(call, plan | {"station": f"Bay {int(opted_in)}", "quick_complete": opted_in})
        body = quick(key)
        if not opted_in:
            assert not call("task-detail", **key)[1]["item"].get("quick_language")
            assert call("task-submit", OPERATOR.sid, **body)[0] == 409
        assert call("task-start", OPERATOR.sid, **(begin(key, current="2") | {"revision": "2"}))[0] == 200
        body["expected_event"] = "1"
        assert call("task-submit", OPERATOR.sid, **body)[0] == 409
        del body["quick_complete"]
        assert call("task-submit", OPERATOR.sid, **body) == (409, {"error": "task_evidence"})
        assert call("task-submit", OPERATOR.sid, **body, note="Guard in place")[0] == 200
        event = call("task-detail", **key)[1]["item"]["history"][0]
        assert event["note"] == "Guard in place" and not event.get("quick_complete")


def test_quick_completion_rechecks_holds_deadlines_and_the_current_approval(shift):  # noqa: F811
    call, _, _, _, advance = shift
    hold(call, "Bay A")
    plan = simple(shift) | {"quick_complete": True}
    held = link(call, plan | {"job": "Bay A"})
    due = link(call, plan)
    assert call("task-submit", OPERATOR.sid, **quick(held)) == (409, {"error": "lean_hold"})
    assert not call("task-detail", OPERATOR.sid, **held)[1]["item"].get("quick_language")
    advance(26 / 1440)
    assert call("task-submit", OPERATOR.sid, **quick(due))[0] == 409
    late = call("task-detail", OPERATOR.sid, **due)[1]["item"]
    assert late["missed"] and not late.get("quick_language") and not late["history"]
    later = link(call, plan | {"schedule": plan["schedule"] | {"due_time": "23:59"}})
    publish(call, "2", operation="Inspect")
    assert not call("task-detail", OPERATOR.sid, **later)[1]["item"].get("quick_language")
    for current in ("2", "3"):
        assert call("task-submit", OPERATOR.sid, **(quick(later) | {"expected_current": current}))[0] == 409
    assert not call("task-detail", **later)[1]["item"]["history"]


def test_quick_completion_rejects_a_clock_rollback_before_the_station_day(shift):  # noqa: F811
    call, _, _, _, _ = shift
    # The check looked due at authorization, but the actual database event
    # timestamp is still on the preceding day at this station.
    key = link(call, simple(shift, tomorrow=True) | {"quick_complete": True})
    assert call("task-detail", OPERATOR.sid, **key)[1]["item"]["quick_language"] == "en"
    assert call("task-submit", OPERATOR.sid, **quick(key)) == (409, {"error": "task_changed"})
    assert not call("task-detail", OPERATOR.sid, **key)[1]["item"]["history"]
    assert not call("procedure-log", procedure_id="INS-10")[1]["entries"]


def test_quick_completion_rechecks_the_exact_blocked_dispatch_step(shift, users, operations):  # noqa: F811
    call, enable, _, _, _ = shift
    send, _, _ = users
    enable("dispatch")
    release = release_body(send, operations, reference="Two independent Inspect stations", steps=2)
    for step in release["route"]["operations"]:
        step.update(name="Inspect", depends_on=[])
    status, job = send("/dispatch/release", body=release, command_id=str(uuid4()))
    assert status == 200
    number = job["job_id"]
    plan = simple(shift) | {"job": number, "operation": "Inspect", "quick_complete": True}
    first = link(call, plan | {"operation_id": 1})
    second = link(call, plan | {"operation_id": 2})
    assert dispatch_change(send, operations, number, 1, "start", operation_id=1)[0] == 200
    assert call("task-detail", OPERATOR.sid, **first)[1]["item"]["quick_language"] == "en"
    assert dispatch_change(send, operations, number, 2, "block", operation_id=1, reason="Guard missing")[0] == 200
    blocked = call("task-detail", OPERATOR.sid, **first)[1]["item"]
    board = call("task-board", OPERATOR.sid, view="work", prioritize_missed=True)[1]["items"]
    assert blocked["worker_enabled"] and blocked["status"] == "due"
    attempt = call("task-submit", OPERATOR.sid, **quick(first))
    assert (blocked.get("quick_language"), attempt[0]) == (None, 409)
    assert {item["operation_id"]: item.get("quick_language") for item in board} == {1: None, 2: "en"}
    assert not call("task-detail", **first)[1]["item"]["history"]
    assert not call("procedure-log", procedure_id="INS-10")[1]["entries"]
    assert call("task-submit", OPERATOR.sid, **quick(second))[0] == 200
    assert call("task-start", OPERATOR.sid, **(begin(first, current="2") | {"revision": "2"}))[0] == 200
    inspection = quick(first) | {"quick_complete": False, "expected_event": "1", "note": "Guard still missing"}
    assert call("task-submit", OPERATOR.sid, **inspection)[0] == 200
    assert send("/dispatch/job", OPERATOR.sid, body={"job_id": number})[1]["status"] == "blocked"


def test_quick_completion_keeps_the_previous_calendar_reader_working(shift, policies):  # noqa: F811
    call, _, _, _, _ = shift
    plan = simple(shift)
    key = link(call, plan | {"quick_complete": True})
    # This is the existing persisted-calendar contract used by pre-upgrade
    # task boards and readers. They validate the whole JSON object strictly.
    calendar = (
        policies[3]
        .execute("SELECT schedule FROM companion_service.lean_task_plans WHERE task_id=%s", (key["task_id"],))
        .fetchone()[0]
    )
    assert stored(TaskSchedule, calendar) == stored(TaskSchedule, plan["schedule"])
    assert call("task-submit", OPERATOR.sid, **quick(key))[0] == 200


@pytest.fixture
def prior_assignment_session(request, monkeypatch):
    # Bring up the pre-upgrade database in fixture setup, like a normal shift.
    # The test timer measures the assignment and upgrade after database creation.
    with monkeypatch.context() as prior:
        prior.setattr(lean_task_schema, "install_quick", lambda *_: False, raising=False)
        session = request.getfixturevalue("shift")
    return session, request.getfixturevalue("policies")[3], request.getfixturevalue("policy_instance")


def test_upgrade_never_opts_in_an_existing_assignment(prior_assignment_session):
    session, owner, instance = prior_assignment_session
    call, _, _, _, _ = session
    plan = simple(session)
    assert "quick_allowed" not in call("task-options")[1]["procedures"][0]
    assert call("task-assign", **plan, quick_complete=True)[0] == 409
    ordinary = link(call, plan)
    assert call("task-submit", OPERATOR.sid, **quick(ordinary))[0] == 409
    assert lean_task_schema.install_quick(owner, f"pilot_runtime_{instance.instance_id.hex}")
    assert call("task-options")[1]["procedures"][0]["quick_allowed"] is True
    assert not call("task-detail", **ordinary)[1]["item"].get("quick_language")
    assert call("task-submit", OPERATOR.sid, **quick(ordinary))[0] == 409
    assert call("task-start", OPERATOR.sid, **(begin(ordinary, current="2") | {"revision": "2"}))[0] == 200


@pytest.fixture
def prior_calendar_database(service_cluster, monkeypatch):  # noqa: F811
    from pilot_tests.test_service_enrollment import INSTANCE, UUID, Baseline, baseline

    with monkeypatch.context() as prior:
        prior.setattr(lean_task_schema, "install_quick", lambda *_: False, raising=False)
        runtime = enrollment.create_service_database(
            service_cluster.conninfo,
            bootstrap_token=service_cluster.bootstrap_token,
            instance_id=uuid4(),
            source_instance=UUID(INSTANCE),
            administrator_sid=ADMIN.sid,
            runtime_password="fixture-password" * 4,
            baseline=Baseline(source_id="prior", capture_sha256="b" * 64, values=baseline()),
        )
    return service_cluster, runtime


def test_existing_task_schema_adds_quick_completion_once_without_mutable_history(
    prior_calendar_database,
):
    cluster, runtime = prior_calendar_database
    with runtime.connect() as db:
        before = db.execute("SELECT * FROM companion_service.lean_task_schema").fetchone()
        assert not db.execute("SELECT to_regclass('companion_service.lean_task_quick') AS name").fetchone()["name"]
        lean_task_schema.verify_task_extension(db)
    for first in (True, False):
        report = user_schema.install_users_schema(
            cluster.conninfo, bootstrap_token=cluster.bootstrap_token, runtime=runtime
        )
        assert report["installed"] is first
    with runtime.connect() as db:
        lean_task_schema.verify_task_extension(db)
        assert db.execute("SELECT * FROM companion_service.lean_task_schema").fetchone() == before
        assert not db.execute("SELECT 1 FROM companion_service.lean_task_quick").fetchone()
    for statement in (
        "UPDATE companion_service.lean_task_quick SET language='es'",
        "DELETE FROM companion_service.lean_task_quick",
        "TRUNCATE companion_service.lean_task_quick",
        "INSERT INTO companion_service.lean_task_quick_schema VALUES (true,1,repeat('a',64))",
    ):
        with runtime.connect() as db, pytest.raises(psycopg.errors.InsufficientPrivilege):
            db.execute(statement)
