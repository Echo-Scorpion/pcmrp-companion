"""Signed workflow boundaries on synthetic Procedures, without workstation or company data."""

from base64 import b64decode
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_lean_tasks import begin, link, shift, submit  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_sop_finder import rows
from pilot_tests.test_sop_rules import picture
from pilot_tests.test_sop_service import review, save, stage
from pilot_tests.test_source_publication import store  # noqa: F401


def test_due_review_and_nested_move_change_readers_only_after_the_assigned_decision(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    old, new = "Shop / Entry", "Shop / Leads / Gauges"
    publish(call, review_on="2025-02-01", folder=old)
    # OTHER is already a supervisor. Grant no additional reader memberships in this subtree.
    policy = dict(reader_print=True, groups=[dict(name="Leads", folders=["SHOP / leads"], members=[])])
    assert call("sop-set-access", **proposal(call, policy))[0] == 200
    assert rows(call, show="due")[0]["folder"] == old
    content = procedure(folder=new, review_on="2035-01-30", revision_note="Store calibrated fixtures with leads.")
    assert save(call, content.model_dump(mode="json"), "1", approvers=[OTHER])[0] == 200
    assert rows(call, show="due")[0]["revision"] == "1"
    assert not rows(call, ADMIN.sid, show="mine")
    pending = call("procedures", OTHER, show="mine")[1]
    assert pending["awaiting_me"] == 1 and pending["items"][0]["revision"] == "2"
    assert rows(call, OPERATOR.sid, folder=old, folder_scope="exact")[0]["revision"] == "1"
    assert not rows(call, OPERATOR.sid, folder="Shop / Leads", folder_scope="tree")
    assert review(call, OTHER, "2", reviewed_languages=["en", "es"])[1]["outcome"] == "approved"
    assert not rows(call, OTHER, show="mine")
    assert not rows(call, show="due")
    [current] = rows(call, show="approved", folder="Shop / Leads", folder_scope="tree")
    assert current["folder"] == new and current["review_on"] == "2035-01-30"
    assert current["revision_note"] == content.revision_note
    assert not rows(call, OPERATOR.sid, folder="Shop", folder_scope="tree", thumbnails=True)
    for revision in ("1", "2"):
        assert call("procedure", OPERATOR.sid, procedure_id="INS-10", revision=revision)[0] == 409


def test_mixed_inspection_requires_every_answer_and_preserves_the_exact_step_photo(shift):  # noqa: F811
    call, _, _, plan, _ = shift
    checks = [
        dict(kind="pass"),
        dict(kind="measure", unit="mm", minimum="12", maximum="14"),
        dict(kind="choice", options=["Left", "Right"]),
        dict(kind="text"),
        dict(kind="confirm"),
    ]
    steps = [
        dict(
            title=f"Point {n}",
            instruction="Check mark.",
            expected="Flush.",
            check=check,
            require_photo=n == 5,
            critical=n <= 2,
        )
        for n, check in enumerate(checks, 1)
    ]
    content = procedure(operation="Inspect", steps=steps, translations=[])
    assert save(call, content.model_dump(mode="json"), "1")[0] == 200
    assert review(call, revision="2")[1]["outcome"] == "approved"
    key = link(call, plan | {"revision": "2"})
    version = dict(revision="2", expected_current="2")
    assert call("task-start", OPERATOR.sid, **(begin(key) | version))[0] == 200
    photo, raw = picture("orange", role="show", alt="Final mark and lot")
    stage(call, photo, raw, OPERATOR.sid, "evidence")
    answers = [
        dict(step=1, value="pass"),
        dict(step=2, value="14.000", comment="Right on the limit"),
        dict(step=3, value="Right"),
        dict(step=4, value="Lot 00170"),
        dict(step=5, value="confirmed", evidence=photo),
    ]
    body = submit(key, answers=answers, note="Confirmed against the drawing.") | version
    for change in (
        answers[:2] + answers[3:],
        answers[:2] + [dict(step=3, value="Top")] + answers[3:],
        answers[:4] + [dict(step=5, value="confirmed")],
        answers[:4] + [answers[4] | {"value": "no"}],
        [answers[0] | {"evidence": photo}, *answers[1:4], dict(step=5, value="confirmed")],
    ):
        assert call("task-submit", OPERATOR.sid, **(body | {"answers": change})) == (409, {"error": "lean_check"})
    command = str(uuid4())
    result = call("task-submit", OPERATOR.sid, **body, command=command)
    assert result[1]["outcome"] == "recorded"
    assert call("task-submit", OPERATOR.sid, **body, command=command) == result
    event = call("task-detail", **key)[1]["item"]["history"][0]
    assert event["record_id"] == result[1]["reference"] and not event["failed"]
    assert event["action"] == "done" and "stopped" not in event
    assert [(item["step"], item["value"]) for item in event["answers"]] == [(a["step"], a["value"]) for a in answers]
    assert event["answers"][1]["comment"] == answers[1]["comment"]
    assert event["answers"][4]["evidence"] == photo | {"duration_ms": None}
    record = dict(procedure_id="INS-10", revision="2", record_id=event["record_id"], sha256=photo["sha256"])
    assert b64decode(call("sop-media", **record)[1]["data"], validate=True) == raw
    assert call("sop-media", **(record | {"revision": "1"}))[0] == 409


def test_audit_dates_include_both_edges_and_separate_station_day_from_utc_run(shift):  # noqa: F811
    call, _, day, plan, advance = shift
    advance(-3)
    first = (day - timedelta(days=2)).isoformat()
    last = (day - timedelta(days=1)).isoformat()
    # The last station check is due on the following UTC date. A later run is recorded
    # at PostgreSQL's actual current time, not the simulated schedule clock.
    plan["schedule"] |= dict(zone="Pacific/Honolulu", first_on=first, through=last, due_time="23:45", repeat="daily")
    key = link(call, plan)
    advance(4)
    assert call("task-start", OPERATOR.sid, **begin(key))[0] == 200
    receipt = call("task-submit", OPERATOR.sid, **submit(key))[1]
    assert receipt["outcome"] == "recorded"

    def report(start, end):
        status, result = call("sop-insights", station=plan["station"], start_date=start, end_date=end)
        assert status == 200
        return result["dates"], result["records"]

    dates, records = report(first, last)
    assert not records and [row["due_on"] for row in dates] == [last, first]
    assert datetime.fromisoformat(dates[0]["due_at"]).astimezone(UTC).date() == day
    assert report(first, first) == ([dates[1]], [])
    assert report(last, last) == ([dates[0]], [])
    window = (day + timedelta(days=1)).isoformat()
    _, [run] = report(day.isoformat(), window)
    utc = datetime.fromisoformat(run["recorded_at"]).astimezone(UTC).date().isoformat()
    assert run["record_id"] == receipt["reference"] and run["due_on"] == first
    assert report(utc, utc) == ([], [run])
    assert report(first, utc) == (dates, [run])
