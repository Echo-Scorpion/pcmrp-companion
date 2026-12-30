"""Signed reminders order authorized work by live holds before taking a page."""

from datetime import timedelta

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, lean_release  # noqa: F401
from pilot_tests.test_lean_tasks import link, shift  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def hold(call, job, operation_id=None):
    status, receipt = call(
        "record-procedure",
        OPERATOR.sid,
        procedure_id="INS-10",
        revision="1",
        expected_current="1",
        language="en",
        action="run",
        job=job,
        operation="INSPECT",
        operation_id=operation_id,
        answers=[{"step": 1, "value": "pass"}, {"step": 2, "value": "15"}],
        note="Isolate this lot",
    )
    assert status == 200 and receipt["outcome"] == "held"
    return dict(procedure_id="INS-10", revision="1", record_id=receipt["reference"], resolution="Fixture replaced")


def reminders(call, **fields):
    status, page = call("task-board", OPERATOR.sid, view="work", mine=True, prioritize_missed=True, **fields)
    assert status == 200
    return page


def test_other_runs_move_held_checks_ahead_within_each_group_before_paging(shift):  # noqa: F811
    call, _, day, plan, advance = shift
    today = (day + timedelta(days=20)).isoformat()
    yesterday = (day + timedelta(days=19)).isoformat()
    daily = plan["schedule"] | {"repeat": "daily", "through": today}
    regular = link(call, plan | {"schedule": daily, "job": "Line A"})
    earlier = plan["schedule"] | {"first_on": yesterday, "due_time": "10:00"}
    upcoming = plan["schedule"] | {"first_on": today, "due_time": "09:05"}
    missed = link(call, plan | {"schedule": earlier, "job": "Straße 4"})
    soon = link(call, plan | {"schedule": upcoming, "job": "Line C"})
    link(call, plan | {"worker_sid": ADMIN.sid, "job": "Other shift"})
    advance(20)
    release = hold(call, "STRASSE 4")
    hold(call, "line c")

    ordinary = call("task-board", OPERATOR.sid)[1]
    assert [row["task_id"] for row in ordinary["items"][:2]] == [regular["task_id"], soon["task_id"]]
    first = reminders(call)
    assert (
        first["counts"]
        == ordinary["counts"]
        == {
            "work": 23,
            "today": 2,
            "planned": 0,
            "missed": 21,
            "failed": 0,
            "done": 0,
            "cancelled": 0,
            "all": 23,
        }
    )
    assert first["next_offset"] == 20
    assert first["items"][0]["task_id"] == missed["task_id"]
    assert first["items"][0]["operation_held"] and first["items"][0]["status"] == "due"
    second = reminders(call, offset=first["next_offset"])
    assert second["counts"] == first["counts"] and second["next_offset"] is None
    rows = first["items"] + second["items"]
    assert len({(row["task_id"], row["due_on"]) for row in rows}) == len(rows) == 23
    assert [row["missed"] for row in rows] == [True] * 21 + [False] * 2
    assert [row["task_id"] for row in rows if row["operation_held"]] == [missed["task_id"], soon["task_id"]]
    assert [row["task_id"] for row in second["items"]] == [regular["task_id"], soon["task_id"], regular["task_id"]]
    assert call("task-board", prioritize_missed=True)[1]["counts"]["work"] == 24

    assert call("resolve-record", **release)[0] == 200
    assert all(row["task_id"] == regular["task_id"] for row in reminders(call)["items"])
    resolved = reminders(call, offset=20)["items"][0]
    assert resolved["task_id"] == missed["task_id"] and not resolved["operation_held"]


def test_numbered_reminders_match_the_exact_step_and_keep_dispatch_visibility(shift, lean_release):  # noqa: F811
    call, enable, _, plan, _ = shift
    job = lean_release("Repeated operation", "Inspect", "Inspect")
    plan |= {"job": job, "operation": "Inspect"}
    link(call, plan | {"operation_id": 1})
    link(call, plan | {"operation_id": 2, "schedule": plan["schedule"] | {"due_time": "10:00"}})
    release = hold(call, job, 2)
    rows = reminders(call)["items"]
    assert [(row["operation_id"], row["operation_held"]) for row in rows] == [(2, True), (1, False)]
    assert call("resolve-record", **release)[0] == 200
    hold(call, job)  # Earlier records without a number apply to every step with the same name.
    rows = reminders(call)["items"]
    assert [(row["operation_id"], row["operation_held"]) for row in rows] == [(1, True), (2, True)]
    enable("dispatch", off=True)
    hidden = reminders(call)
    assert hidden["items"] == [] and hidden["counts"]["work"] == 0


def test_each_live_hold_subset_preserves_the_filtered_calendar_across_the_page_boundary(shift):  # noqa: F811
    call, _, day, plan, advance = shift
    today = (day + timedelta(days=20)).isoformat()
    prior = (day + timedelta(days=19)).isoformat()
    daily = plan["schedule"] | {"repeat": "daily", "through": today}
    regular = link(call, plan | {"schedule": daily, "job": "Main line"})
    # The 21st missed check must cross the first page when it becomes held.
    late = link(
        call, plan | {"job": "Straße 4", "schedule": plan["schedule"] | {"first_on": prior, "due_time": "10:00"}}
    )
    soon = link(call, plan | {"job": "Pack", "schedule": plan["schedule"] | {"first_on": today, "due_time": "09:15"}})
    link(call, plan | {"station": "Other bay", "job": "Hidden by filter"})
    link(call, plan | {"worker_sid": ADMIN.sid, "job": "Another employee"})
    advance(20)
    dates = [(regular["task_id"], (day + timedelta(days=n)).isoformat()) for n in range(21)]
    all_keys = [*dates[:20], (late["task_id"], prior), dates[-1], (soon["task_id"], today)]
    # all_keys is the time-ordered published calendar. Within each missed/
    # upcoming group, a hold moves only its own dated check to the front.
    live = {}
    for job, task, placing in (
        ("", None, False),
        ("STRASSE 4", late, True),
        ("pack", soon, True),
        ("STRASSE 4", late, False),
        ("pack", soon, False),
    ):
        if placing:
            live[task["task_id"]] = hold(call, job)
        elif task:
            assert call("resolve-record", **live.pop(task["task_id"]))[0] == 200
        first = reminders(call, station="Bay 4")
        assert first["next_offset"] == 20
        second = reminders(call, station="Bay 4", offset=first["next_offset"])
        assert second["next_offset"] is None
        assert first["counts"] == second["counts"]
        assert first["counts"]["work"] == 23 and first["counts"]["missed"] == 21
        rows = first["items"] + second["items"]
        expected = [
            key
            for group in (all_keys[:21], all_keys[21:])
            for held in (True, False)
            for key in group
            if (key[0] in live) == held
        ]
        assert [(row["task_id"], row["due_on"]) for row in rows] == expected
        assert [row["operation_held"] for row in rows] == [key[0] in live for key in expected]
        assert [row["missed"] for row in rows] == [True] * 21 + [False] * 2
        assert all(row["worker"]["sid"] == OPERATOR.sid and row["station"] == "Bay 4" for row in rows)
