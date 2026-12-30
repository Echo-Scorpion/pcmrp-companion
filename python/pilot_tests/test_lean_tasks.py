"""Signed task requests on the owned synthetic PostgreSQL fixture."""

import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from io import BytesIO
from uuid import uuid4

import pytest
from PIL import Image

from book_builder.bridge_assertions import Rejected
from book_builder.service import lean_task_delivery, lean_task_store, lean_tasks
from book_builder.service.api_contract import ContextChanged
from book_builder.service.lean_values import scan_grid
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, lean_release, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_rules import picture
from pilot_tests.test_sop_service import stage
from pilot_tests.test_source_publication import store  # noqa: F401


@pytest.fixture
def shift(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    day = datetime.now(UTC).date()
    time = [datetime.combine(day, datetime.min.time(), UTC).replace(hour=8, minute=35)]
    monkeypatch.setattr(lean_task_store, "clock", lambda db: time[0])
    monkeypatch.setattr(lean_tasks, "clock", lambda db: time[0])

    def advance(days):
        time[0] += timedelta(days=days)

    enable("procedures")
    publish(call, operation="Inspect")
    plan = {
        "procedure_id": "INS-10",
        "revision": "1",
        "worker_sid": OPERATOR.sid,
        "station": "Bay 4",
        "schedule": {"first_on": day.isoformat(), "due_time": "09:00", "zone": "UTC"},
        "instruction": "Check the first clip before packing.",
    }
    return call, enable, day, plan, advance


def link(call, plan):
    status, receipt = call("task-assign", **plan)
    assert status == 200
    return {"task_id": receipt["reference"], "due_on": plan["schedule"]["first_on"]}


def begin(key, version="0", current="1"):
    return key | {"expected_event": version, "revision": "1", "expected_current": current}


def submit(key, version="1", value="12.50", **changes):
    return (
        begin(key, version)
        | {"language": "en", "performed": True, "answers": [{"step": 1, "value": "pass"}, {"step": 2, "value": value}]}
        | changes
    )


def test_private_task_alerts_default_off_coalesce_station_days_and_recheck_team_access(shift, operations):  # noqa: F811
    call, enable, day, plan, advance = shift
    service = operations.users.store
    inbox = []

    def fake(notice):
        inbox.append(notice)
        return notice.delivery_id

    relay = lean_task_delivery.PrivateRelay(service.database.instance_id, fake)
    yesterday = (day - timedelta(days=1)).isoformat()
    for station in ("A", "B"):
        link(
            call,
            plan | dict(station=station, schedule=dict(first_on=yesterday, zone="Pacific/Honolulu", due_time="22:00")),
        )
    report = call("task-alerts", OPERATOR.sid)[1]
    assert report["scope"] == "off" and not report["relay_bound"]
    assert report["missed"] == 2 and report["first_on"] == report["last_on"] == yesterday
    assert lean_task_delivery.dispatch_once(service, relay) == 0 and not inbox
    with pytest.raises(Forbidden):
        call("task-alerts", OPERATOR.sid, preview="team")
    with pytest.raises(Forbidden):
        call("task-set-alerts", OPERATOR.sid, expected_revision="0", scope="team")
    change = dict(command=str(uuid4()), expected_revision="0", scope="mine")
    receipt = call("task-set-alerts", OPERATOR.sid, **change)
    assert receipt[0] == 200 and receipt[1]["reference"] == "Task alerts"
    assert call("task-set-alerts", OPERATOR.sid, **change) == receipt
    assert call("task-set-alerts", OPERATOR.sid, expected_revision="0", scope="off")[0] == 409
    assert lean_task_delivery.dispatch_once(service, relay) == 1
    (notice,) = inbox
    assert notice.recipient_sid == OPERATOR.sid and notice.message == report["message"]
    assert not any(text in notice.message for text in (OPERATOR.sid, "INS-10", plan["instruction"], "Jules", yesterday))
    assert call("task-alerts", OPERATOR.sid)[1]["last_accepted_at"]
    advance(1)
    assert lean_task_delivery.dispatch_once(service, relay) == 0
    enable("procedures", supervisors=[OTHER])
    team = dict(command=str(uuid4()), expected_revision="0", scope="team")
    assert call("task-set-alerts", OTHER, **team)[0] == 200
    assert call("task-alerts", OTHER)[1]["missed"] == 2
    enable("procedures", members=[OTHER])
    with pytest.raises(Forbidden):
        call("task-set-alerts", OTHER, **team)
    assert call("task-alerts", OTHER)[1]["preview"] == "mine"
    assert lean_task_delivery.dispatch_once(service, relay) == 0 and len(inbox) == 1
    assert call("task-set-alerts", OTHER, expected_revision="1", scope="off")[0] == 200


def test_private_task_alerts_retry_same_key_and_drop_a_closed_check(shift, operations):  # noqa: F811
    call, _, _, plan, advance = shift
    service = operations.users.store
    attempts = []

    def fake(notice):
        attempts.append(notice.delivery_id)
        raise TimeoutError("simulated lost reply")

    relay = lean_task_delivery.PrivateRelay(service.database.instance_id, fake)
    key = link(call, plan)
    assert call("task-set-alerts", OPERATOR.sid, expected_revision="0", scope="mine")[0] == 200
    assert lean_task_delivery.dispatch_once(service, relay) == 0 and not attempts
    advance(1)
    assert lean_task_delivery.dispatch_once(service, relay) == 0
    assert lean_task_delivery.dispatch_once(service, relay) == 0 and len(attempts) == 1
    advance(1)
    assert lean_task_delivery.dispatch_once(service, relay) == 0 and attempts == [attempts[0], attempts[0]]
    assert call("task-start", OPERATOR.sid, **begin(key))[0] == 200
    assert call("task-submit", OPERATOR.sid, **submit(key))[1]["outcome"] == "recorded"
    advance(1)
    assert lean_task_delivery.dispatch_once(service, relay) == 0 and len(attempts) == 2
    assert not call("task-alerts", OPERATOR.sid)[1]["missed"]


def test_approved_picker_assign_once_lookup_and_explicit_run(shift, operations):  # noqa: F811
    call, enable, day, plan, _ = shift
    options = call("task-options", search="left")[1]
    assert {person["sid"]: person["name"] for person in options["employees"]} == {
        ADMIN.sid: "River",
        OPERATOR.sid: "Jules",
    }
    assert [item["revision"] for item in options["procedures"]] == ["1"]
    draft = procedure(title="Not approved").model_dump(mode="json")
    assert call("save-procedure", expected_revision="1", expected_status="approved", content=draft)[0] == 200
    assert call("task-options")[1]["procedures"][0]["title"] == "Check left hole"
    assert call("task-assign", **(plan | {"revision": "2"})) == (409, {"error": "task_revision"})
    assert call("task-assign", **(plan | {"worker_sid": OTHER})) == (409, {"error": "task_employee"})
    with pytest.raises(Forbidden):
        call("task-options", OPERATOR.sid)
    with pytest.raises(Forbidden):
        call("task-assign", OPERATOR.sid, **plan)
    with pytest.raises(ContextChanged):
        call("task-board", expected_context=context(operations, sid=OPERATOR.sid))
    cmd = str(uuid4())
    assigned = call("task-assign", command=cmd, **plan)
    assert assigned[0] == 200 and call("task-assign", command=cmd, **plan) == assigned
    assert call("task-assign", command=cmd, **(plan | {"station": "Elsewhere"}))[1]["error"] == "changed_command"
    assert call("task-assign", **(plan | {"station": " BAY 4 "})) == (409, {"error": "task_duplicate"})
    key = {"task_id": assigned[1]["reference"], "due_on": day.isoformat()}
    enable("procedures", members=[OTHER])
    assert not call("task-board", OTHER, view="all", task_id=key["task_id"])[1]["items"]
    assert call("task-detail", OTHER, **key) == (409, {"error": "lean_missing"})
    assert call("task-start", ADMIN.sid, **begin(key)) == (409, {"error": "lean_missing"})
    assert call("task-board", mine=True)[1]["counts"]["all"] == 0
    assert call("task-board", station="4", worker_sid=OPERATOR.sid)[1]["counts"]["all"] == 1
    response = call("task-detail", OPERATOR.sid, **key)[1]
    assert response["grid"] == list(scan_grid("TASK/" + key["task_id"] + "/" + day.isoformat()))
    assert response["series_grid"] == list(scan_grid("TASK/" + key["task_id"]))
    item = response["item"]
    assert item["worker"]["name"] == "Jules" and item["assigned_by"]["name"] == "River"
    assert item["status"] == "due" and item["reminder"] and not item["history"]
    assert item["job"] == "AUDIT-" + key["task_id"]
    assert (
        call(
            "record-procedure",
            OPERATOR.sid,
            procedure_id="INS-10",
            revision="1",
            expected_current="1",
            language="en",
            action="read",
            job=item["job"],
            operation="Inspect",
        )[0]
        == 200
    )
    assert call("task-detail", OPERATOR.sid, **key)[1]["item"] == item
    assert call("task-submit", OPERATOR.sid, **submit(key, "0")) == (409, {"error": "task_changed"})
    assert call("task-start", OPERATOR.sid, **begin(key))[0] == 200
    assert call("task-start", OPERATOR.sid, **begin(key)) == (409, {"error": "task_changed"})
    with pytest.raises(Rejected):
        call("task-submit", OPERATOR.sid, **submit(key, job="Another"))
    with pytest.raises(Rejected):
        call("task-submit", OPERATOR.sid, **submit(key, performed=False))
    assert call("task-submit", OPERATOR.sid, **submit(key, answers=[{"step": 1, "value": "pass"}]))[0] == 409
    receipt = call("task-submit", OPERATOR.sid, **submit(key, serial="000101"))
    assert receipt[1]["outcome"] == "recorded"
    result = call("task-detail", OPERATOR.sid, **key)[1]["item"]
    assert result["status"] == "done"
    assert result["history"][0]["record_id"] == receipt[1]["reference"]
    assert result["history"][0]["serial"] == "000101"
    assert result["history"][0]["answers"][1] == {"step": 2, "title": "Measure", "value": "12.50", "unit": "mm"}
    assert call("procedure-log", procedure_id="INS-10")[1]["entries"][0]["record_id"] == receipt[1]["reference"]
    enable("procedures", off=True)
    for route, body in (("task-detail", key), ("task-board", {}), ("task-assign", plan)):
        with pytest.raises(Forbidden):
            call(route, **body)


def test_misses_survive_closed_days_and_stop_preserves_history(shift):
    call, _, day, plan, advance = shift
    schedule = plan["schedule"] | {"repeat": "daily", "through": (day + timedelta(days=34)).isoformat()}
    key = link(call, plan | {"schedule": schedule})
    assert call(
        "task-assign", **(plan | {"schedule": plan["schedule"] | {"first_on": (day + timedelta(days=11)).isoformat()}})
    ) == (409, {"error": "task_duplicate"})
    future = key | {"due_on": (day + timedelta(days=27)).isoformat()}
    assert call("task-start", OPERATOR.sid, **begin(future)) == (409, {"error": "task_early"})
    advance(24)
    page = call("task-board", OPERATOR.sid)[1]
    assert page["counts"] == {
        "work": 25,
        "today": 1,
        "planned": 10,
        "missed": 24,
        "failed": 0,
        "done": 0,
        "cancelled": 0,
        "all": 35,
    }
    assert page["items"][0]["today"] and page["next_offset"] == 20
    rest = call("task-board", OPERATOR.sid, offset=20)[1]
    assert len({item["due_on"] for item in page["items"] + rest["items"]}) == 25
    assert (
        len(
            call("task-board", view="missed", from_on=day.isoformat(), to_on=(day + timedelta(days=3)).isoformat())[1][
                "items"
            ]
        )
        == 4
    )
    assert call("task-change", **key, action="cancel", expected_event="0", reason="Hide miss")[0] == 409
    assert call("task-change", **future, action="stop", expected_event="0", reason="Station moving")[0] == 200
    assert call("task-board", view="planned")[1]["counts"]["planned"] == 2
    assert call("task-board", view="cancelled")[1]["counts"]["cancelled"] == 8
    cancelled = call("task-detail", OPERATOR.sid, **future)[1]["item"]
    assert cancelled["status"] == "cancelled" and cancelled["history"][0]["note"] == "Station moving"
    assert call("task-start", OPERATOR.sid, **begin(future, "1"))[0] == 409
    assert call("task-board", view="missed")[1]["counts"]["missed"] == 24


def test_reminders_put_unfinished_misses_first_and_keep_late_history_separate(shift):
    call, enable, day, plan, advance = shift
    # Completion timestamps belong to PostgreSQL. Put the simulated shift before
    # real time so even a run before 09:00 UTC records a genuine late pass.
    advance(-30)
    day -= timedelta(days=30)
    plan["schedule"]["first_on"] = day.isoformat()
    schedule = plan["schedule"] | {"repeat": "daily", "through": (day + timedelta(days=24)).isoformat()}
    first = link(call, plan | {"schedule": schedule})
    link(call, plan | {"station": "Bay 5", "worker_sid": ADMIN.sid})
    advance(23)
    assert call("task-board", OPERATOR.sid)[1]["items"][0]["today"]

    def reminders(**paging):
        return call("task-board", OPERATOR.sid, view="work", prioritize_missed=True, **paging)[1]

    page = reminders()
    assert page["counts"]["work"] == 24 and page["counts"]["missed"] == 23
    assert page["items"][0]["due_on"] == first["due_on"]
    assert all(item["missed"] and not item["was_started"] and not item["history"] for item in page["items"])
    assert reminders(offset=page["next_offset"])["items"][-1]["today"]
    assert call("task-board", prioritize_missed=True, mine=True)[1]["counts"]["work"] == 1
    assert call("task-board", prioritize_missed=True)[1]["counts"]["work"] == 25
    assert call("task-start", OPERATOR.sid, **begin(first))[0] == 200
    assert call("task-submit", OPERATOR.sid, **submit(first))[1]["outcome"] == "recorded"
    page = reminders()
    assert page["counts"]["missed"] == 23 and page["counts"]["work"] == 23
    assert page["items"][0]["due_on"] == (day + timedelta(days=1)).isoformat()
    enable("procedures", off=True)
    with pytest.raises(Forbidden):
        reminders()


def test_stop_at_a_failed_inspection_requires_its_step_photo_and_keeps_comments(shift):
    call, _, _, plan, _ = shift
    steps = procedure().model_dump(mode="json")["steps"]
    steps[0].update(require_photo=True, critical=True)
    publish(call, "1", operation="Inspect", steps=steps)
    key = link(call, plan | {"revision": "2"})
    version = {"revision": "2", "expected_current": "2"}
    assert call("task-start", OPERATOR.sid, **(begin(key) | version))[0] == 200
    first = {"step": 1, "value": "fail", "comment": "Bent on the left"}
    body = submit(key, stopped=True, note="Isolate bin 4", answers=[first]) | version
    assert call("task-submit", OPERATOR.sid, **body) == (409, {"error": "lean_check"})
    photo, raw = picture("green", role="show", alt="Failed left edge")
    stage(call, photo, raw, OPERATOR.sid, "evidence")
    answer = first | {"evidence": photo}
    passing = body | {"answers": [answer | {"value": "pass"}]}
    assert call("task-submit", OPERATOR.sid, **passing) == (409, {"error": "lean_check"})
    command = str(uuid4())
    failure = body | {"answers": [answer], "command": command}
    result = call("task-submit", OPERATOR.sid, **failure)
    assert result[1]["outcome"] == "held"
    assert call("task-submit", OPERATOR.sid, **failure) == result
    task = call("task-detail", **key)[1]["item"]
    assert task["status"] == "held"
    event = task["history"][0]
    assert event["stopped"] and event["failed"] == [1]
    assert len(event["answers"]) == 1 and event["answers"][0]["comment"] == first["comment"]
    assert event["answers"][0]["evidence"] == photo | {"duration_ms": None}
    record = {"procedure_id": "INS-10", "revision": "2", "record_id": event["record_id"]}
    assert call("sop-media", **record, sha256=photo["sha256"])[0] == 200


def test_hold_requires_resolution_and_a_distinct_recheck_preserving_original_evidence(shift):
    call, _, day, plan, _ = shift
    plan |= {
        "serial": "00054",
        "job": "J-55",
        "schedule": plan["schedule"] | {"repeat": "daily", "through": (day + timedelta(days=1)).isoformat()},
    }
    key = link(call, plan)
    assert call("task-start", OPERATOR.sid, **begin(key))[0] == 200
    bad = submit(key, value="14.000001", serial="00054")
    assert call("task-submit", OPERATOR.sid, **bad) == (409, {"error": "lean_check"})
    assert call("task-submit", OPERATOR.sid, **(bad | {"serial": "edited", "note": "Shifted"}))[0] == 409
    raw = BytesIO()
    Image.new("RGB", (4, 4), (10, 30, 10)).save(raw, format="PNG")
    photo = {"mime": "image/png", "alt": "Left edge", "data": base64.b64encode(raw.getvalue()).decode()}
    with pytest.raises(Rejected):
        call("task-submit", OPERATOR.sid, **bad, note="Shifted", photo=photo | {"data": "abcd"})
    cmd = str(uuid4())
    failed = call("task-submit", OPERATOR.sid, command=cmd, **bad, note="Shifted", photo=photo)
    assert failed[1]["outcome"] == "held"
    assert call("task-start", OPERATOR.sid, **begin(key, "2")) == (409, {"error": "lean_hold"})
    assert (
        call("task-change", **key, action="move", expected_event="2", worker_sid=ADMIN.sid, reason="Handoff")[0] == 409
    )
    task = call("task-detail", OPERATOR.sid, **key)[1]["item"]
    assert task["operation_held"] and task["status"] == "held"
    assert call("task-alerts", OPERATOR.sid)[1]["held"] == 0
    assert call("task-alerts", preview="team")[1]["held"] == 1
    assert call("task-board", prioritize_missed=True)[1]["items"][0]["status"] == "held"
    assert task["history"][0]["photo"] == photo and task["history"][0]["failed"] == [2]
    assert call("task-detail", OPERATOR.sid, include_photos=False, **key)[1]["item"]["history"][0]["photo"] is None
    assert call("task-board", view="planned")[1]["items"][0]["operation_held"]
    resolve = dict(procedure_id="INS-10", revision="1", record_id=failed[1]["reference"], resolution="Replaced fixture")
    with pytest.raises(Forbidden):
        call("resolve-record", OPERATOR.sid, **resolve)
    assert call("resolve-record", **resolve)[0] == 200
    task = call("task-detail", OPERATOR.sid, **key)[1]["item"]
    assert not task["operation_held"] and task["status"] == "recheck"
    assert call("task-alerts", preview="team")[1]["held"] == 0
    assert call("task-board", prioritize_missed=True)[1]["items"][0]["status"] == "recheck"
    assert task["history"][0]["resolution"] == "Replaced fixture"
    assert call("task-start", OPERATOR.sid, **begin(key, "2"))[0] == 200
    assert call("task-submit", OPERATOR.sid, **submit(key, "3", serial="00054"))[1]["outcome"] == "recorded"
    assert call("task-submit", OPERATOR.sid, command=cmd, **bad, note="Shifted", photo=photo) == failed
    assert call("task-board", view="failed")[1]["items"][0]["status"] == "done"
    task = call("task-detail", **key)[1]["item"]
    assert [e["action"] for e in task["history"]] == ["done", "started", "failed", "started"]
    assert task["history"][2]["photo"] == photo and task["history"][2]["resolved_by"]["sid"] == ADMIN.sid
    assert len(call("procedure-log", procedure_id="INS-10")[1]["entries"]) == 2


def test_concurrent_assignment_and_completion_one_receipt_survives_new_approval(shift):
    call, _, day, plan, _ = shift
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: call("task-assign", **plan), range(2)))
    assert sorted(status for status, _ in results) == [200, 409]
    key = {"task_id": next(r["reference"] for status, r in results if status == 200), "due_on": day.isoformat()}
    assert call("task-start", OPERATOR.sid, **begin(key))[0] == 200
    assert publish(call, "1", title="Use a new gauge", operation="Inspect") == "2"
    assert call("task-submit", OPERATOR.sid, **submit(key)) == (409, {"error": "task_revision"})
    pinned = call("task-detail", OPERATOR.sid, **key)[1]["item"]
    assert pinned["revision"] == "1" and pinned["current"] == "2" and pinned["title"] == "Check left hole"
    assert call("task-submit", OPERATOR.sid, **submit(key, revision="2", expected_current="2"))[0] == 409
    body = submit(key, expected_current="2")
    commands = [str(uuid4()), str(uuid4())]
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda command: call("task-submit", OPERATOR.sid, command=command, **body), commands))
    assert sorted(status for status, _ in results) == [200, 409]
    winner = next(i for i, r in enumerate(results) if r[0] == 200)
    assert publish(call, "2", operation="Inspect") == "3"
    assert call("task-submit", OPERATOR.sid, command=commands[winner], **body) == results[winner]
    assert call("task-submit", OPERATOR.sid, command=commands[winner], **(body | {"note": "Different"})) == (
        409,
        {"error": "changed_command"},
    )
    assert len(call("procedure-log", procedure_id="INS-10")[1]["entries"]) == 1


def test_one_day_handoff_requires_new_start_and_revokes_the_previous_window(shift, users):  # noqa: F811
    call, enable, day, plan, _ = shift
    enable("procedures", supervisors=[OTHER])
    plan |= {"schedule": plan["schedule"] | {"repeat": "daily", "through": (day + timedelta(days=1)).isoformat()}}
    key = link(call, plan)
    cmd = str(uuid4())
    assert call("task-start", OPERATOR.sid, command=cmd, **begin(key))[0] == 200
    move = key | {"action": "move", "expected_event": "1", "worker_sid": OTHER, "reason": "Jules left early"}
    with pytest.raises(Forbidden):
        call("task-change", OPERATOR.sid, **move)
    assert call("task-change", OTHER, **move)[0] == 200
    assert call("task-start", OPERATOR.sid, command=cmd, **begin(key))[0] == 409
    assert call("task-submit", OPERATOR.sid, **submit(key))[0] == 409
    assert call("task-detail", OPERATOR.sid, **key)[0] == 409
    assert call("task-submit", OTHER, **submit(key, "2"))[0] == 409
    assert call("task-start", OTHER, **begin(key, "2"))[0] == 200
    assert call("task-submit", OTHER, **submit(key, "3"))[0] == 200
    assert call("task-board", OPERATOR.sid, view="all")[1]["counts"]["planned"] == 1
    _, save, _ = users
    assert save(expected=OTHER, revision="1", enabled=False)[0] == 200
    with pytest.raises(Forbidden):
        call("task-detail", OTHER, **key)
    item = call("task-detail", **key)[1]["item"]
    assert item["worker"]["sid"] == OTHER and not item["worker_enabled"]
    assert item["history"][-1]["actor"]["sid"] == OPERATOR.sid


def test_released_job_requires_access_and_numbered_operation_through_submission(shift, lean_release):  # noqa: F811
    call, enable, _, plan, _ = shift
    enable("procedures", members=[OTHER])
    job = lean_release("Twice at Inspect", "Inspect", "Inspect")
    plan |= {"job": job, "operation": "Inspect"}
    assert call("task-assign", **plan)[0] == 409
    assert call("task-assign", **plan, operation_id=3)[0] == 409
    assert call("task-assign", **(plan | {"worker_sid": OTHER}), operation_id=1)[0] == 409
    first = link(call, plan | {"operation_id": 1})
    second = link(call, plan | {"operation_id": 2})
    assert call("task-start", OPERATOR.sid, **begin(first))[0] == 200
    assert call("task-submit", OPERATOR.sid, **submit(first, value="15", note="Stop"))[1]["outcome"] == "held"
    assert call("task-start", OPERATOR.sid, **begin(second))[0] == 200
    assert call("task-detail", OPERATOR.sid, **second)[1]["item"]["operation_id"] == 2
    assert call("task-detail", **second)[1]["item"]["worker_enabled"]
    enable("dispatch", off=True)
    assert call("task-board", OPERATOR.sid, view="all")[1]["counts"]["all"] == 0
    assert call("task-detail", OPERATOR.sid, **second)[0] == 409
    assert call("task-submit", OPERATOR.sid, **submit(second))[0] == 409
    enable("dispatch")
    assert call("task-submit", OPERATOR.sid, **submit(second))[0] == 200
    entries = call("procedure-log", procedure_id="INS-10")[1]["entries"]
    assert [entry["operation_id"] for entry in entries] == [2, 1]
    assert all(entry["job"] == job for entry in entries)


def test_task_without_structured_checks_requires_evidence_and_preserves_original_serial(shift):
    call, _, _, plan, _ = shift
    steps = procedure().model_dump(mode="json")["steps"]
    for step in steps:
        step["check"] = None
    revision = publish(call, "1", operation="Inspect", steps=steps)
    key = link(call, plan | {"revision": revision, "serial": "000042"})
    start = begin(key, current=revision) | {"revision": revision}
    assert call("task-start", OPERATOR.sid, **start)[0] == 200
    run = start | {"language": "en", "expected_event": "1", "performed": True, "serial": "000042"}
    assert call("task-submit", OPERATOR.sid, **run) == (409, {"error": "task_evidence"})
    run["note"] = "Both guards in place."
    assert call("task-submit", OPERATOR.sid, **(run | {"serial": "42"})) == (409, {"error": "task_changed"})
    assert call("task-submit", OPERATOR.sid, **run)[1]["outcome"] == "recorded"
    history = call("task-detail", OPERATOR.sid, **key)[1]["item"]["history"]
    assert history[0]["note"] == run["note"] and history[0]["serial"] == "000042"


def test_dates_follow_station_midnight_not_employee_or_service_locale(shift):
    call, _, day, plan, advance = shift
    # 08:35 UTC is still the previous day at this station.
    plan["schedule"] |= {"zone": "Pacific/Honolulu", "due_time": "00:15"}
    key = link(call, plan)
    assert call("task-board", OPERATOR.sid, view="today")[1]["items"] == []
    assert call("task-start", OPERATOR.sid, **begin(key)) == (409, {"error": "task_early"})
    assert not call("task-board", OPERATOR.sid)[1]["items"]
    advance(70 / 1440)
    early = call("task-board", OPERATOR.sid)[1]["items"][0]
    assert early["reminder"] and not early["today"] and early["status"] == "planned"
    assert call("task-start", OPERATOR.sid, **begin(key)) == (409, {"error": "task_early"})
    advance(20 / 1440)
    item = call("task-board", OPERATOR.sid, view="today")[1]["items"][0]
    assert item["due_on"] == day.isoformat() and item["reminder"] and not item["missed"]
    advance(0.25 / 24)
    assert call("task-board", OPERATOR.sid, view="missed")[1]["items"][0]["missed"]
    assert call("task-start", OPERATOR.sid, **begin(key))[0] == 200


def test_previous_procedures_install_adds_tasks_once_and_keeps_runtime_history_immutable(service_cluster, monkeypatch):  # noqa: F811
    import psycopg

    from book_builder.service import enrollment, user_schema
    from book_builder.service.lean_task_alert_schema import has_task_alerts, verify_task_alerts
    from book_builder.service.lean_task_schema import verify_task_extension
    from pilot_tests.test_service_enrollment import INSTANCE, UUID, Baseline, baseline

    with monkeypatch.context() as prior:
        prior.setattr(user_schema, "create_task_extension", lambda *_: None)
        runtime = enrollment.create_service_database(
            service_cluster.conninfo,
            bootstrap_token=service_cluster.bootstrap_token,
            instance_id=uuid4(),
            source_instance=UUID(INSTANCE),
            administrator_sid=ADMIN.sid,
            runtime_password="fixture-password" * 4,
            baseline=Baseline(source_id="prior", capture_sha256="b" * 64, values=baseline()),
        )
    with runtime.connect() as db:
        assert not db.execute("SELECT to_regclass('companion_service.lean_task_schema') AS name").fetchone()["name"]
        assert not has_task_alerts(db)
        before = db.execute("SELECT * FROM companion_service.lean_schema").fetchone()
    for first in (True, False):
        report = user_schema.install_users_schema(
            service_cluster.conninfo, bootstrap_token=service_cluster.bootstrap_token, runtime=runtime
        )
        assert report["installed"] is first
    with runtime.connect() as db:
        assert db.execute("SELECT * FROM companion_service.lean_schema").fetchone() == before
        verify_task_extension(db)
        assert has_task_alerts(db)
        verify_task_alerts(db)
        assert not db.execute("SELECT 1 FROM companion_service.task_alert_choices").fetchone()
    for sql in (
        "UPDATE companion_service.lean_task_plans SET revision=2",
        "DELETE FROM companion_service.lean_task_dates",
        "TRUNCATE companion_service.lean_task_events",
        "DELETE FROM companion_service.task_alert_choices",
        "TRUNCATE companion_service.task_alert_items",
    ):
        with runtime.connect() as db, pytest.raises(psycopg.errors.InsufficientPrivilege):
            db.execute(sql)


def test_dispatch_step_visibility_is_the_same_in_assignment_lookup_and_employee_warning(shift, users, operations):  # noqa: F811
    from pilot_tests.test_dispatch import release_body
    from pilot_tests.test_optional_systems import configure

    call, enable, _, plan, _ = shift
    send, _, _ = users
    enable("procedures", supervisors=[OTHER])
    enable("dispatch", members=[OTHER])
    release = release_body(send, operations, reference="Numbered task access", steps=2)
    first, second = release["route"]["operations"]
    first.update(name="Inspect", worker_sids=[OTHER])
    second.update(name="Inspect", worker_sids=[OPERATOR.sid])
    status, result = send("/dispatch/release", body=release, command_id=str(uuid4()))
    assert status == 200
    plan |= {"job": result["job_id"], "operation": "Inspect", "operation_id": 2}
    assert call("task-assign", OTHER, **plan) == (409, {"error": "lean_operation"})
    key = link(call, plan)
    assert call("task-detail", OTHER, **key) == (409, {"error": "lean_missing"})
    assert call("task-detail", **key)[1]["item"]["worker_enabled"]
    revision = send("/users/systems")[1]["revision"]
    assert configure(send, operations, members=[OTHER], expected_revision=revision)[0] == 200
    assert not call("task-detail", **key)[1]["item"]["worker_enabled"]
    assert call("task-board", OPERATOR.sid, view="all")[1]["items"] == []
    assert call("task-start", OPERATOR.sid, **begin(key)) == (409, {"error": "lean_missing"})
