"""Snapshot bounds, supervisor admission and exact occurrence evidence."""

import json
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service import lean_task_store, sop_insights
from book_builder.service.api_contract import ContextChanged
from book_builder.service.lean_values import LeanConflict
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, lean_release, publish  # noqa: F401
from pilot_tests.test_lean_tasks import begin, link, shift, submit  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_sop_rules import visual_content
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_source_publication import store  # noqa: F401


def query(**fields):
    identity = {"expected_context": {"instance_id": str(uuid4()), "actor_sid": ADMIN.sid}}
    return sop_insights.SopInsightsQuery.model_validate_json(json.dumps(identity | fields))


@pytest.mark.parametrize(
    "fields",
    [
        {"start_date": "2026-01-02"},
        {"end_date": "2026-01-02"},
        {"start_date": "2026-01-02", "end_date": "2026-01-01"},
        {"start_date": "2026-02-30", "end_date": "2026-03-01"},
        {"station": " "},
        {"procedure_id": "*"},
        {"offset": 1},
        {"supervise": True},
        {"page": {"source": "notes", "offset": 0}},
        {"page": {"source": "dates", "offset": -1}},
        {"page": {"source": "dates", "offset": 0}, "audit_ids": ["R12"]},
        {"audit_ids": ["R12", "R12"]},
        {"audit_ids": []},
        {"audit_ids": [f"R{n}" for n in range(101)]},
        {"full_history": True, "start_date": "2026-03-01", "end_date": "2026-03-03"},
    ],
)
def test_invalid_report_filters_fail_closed(fields):
    with pytest.raises(ValidationError):
        query(**fields)


def test_default_day_comes_from_service_and_overflow_never_returns_partial_rows(monkeypatch):
    db, result = Mock(), Mock()
    now = datetime(2027, 1, 1, 0, 1, tzinfo=UTC)
    monkeypatch.setattr(lean_task_store, "clock", lambda _: now)
    monkeypatch.setattr(lean_task_store, "_scope", lambda *_: {"now": now})
    monkeypatch.setattr(sop_insights, "LIMIT", 1)
    db.execute.return_value = result
    result.fetchall.side_effect = [[], [], [{}, {}], [{}], [{}]]
    report = sop_insights.insights(db, ADMIN, query(), "Administrator")
    assert report["end_date"] == now.date()
    assert report["start_date"] == now.date() - timedelta(days=29)
    assert report["records"] == report["dates"] == ()
    for _ in range(2):
        with pytest.raises(LeanConflict, match="sop_insights_narrow"):
            sop_insights.insights(db, ADMIN, query(), "Administrator")
    assert db.execute.call_args.args[1]["limit"] == 1


def test_explicit_history_pages_and_bounded_selection_are_available_only_on_the_requested_read(monkeypatch):
    db, result = Mock(), Mock()
    now = datetime(2027, 1, 1, 0, 1, tzinfo=UTC)
    monkeypatch.setattr(lean_task_store, "clock", lambda _: now)
    monkeypatch.setattr(lean_task_store, "_scope", lambda *_: {"now": now})
    db.execute.return_value = result
    result.fetchall.return_value = []
    request = query(full_history=True, page={"source": "records", "offset": 0})
    data = sop_insights.insights(db, ADMIN, request, "Administrator")
    assert data["start_date"].isoformat() == "2000-01-01"
    assert data["end_date"] == now.date() and data["audit_ready"]
    assert not data.get("next_page")
    db.execute.reset_mock()
    assert not sop_insights.insights(db, ADMIN, query(audit_ids=["R1"]), "Administrator")["dates"]
    assert db.execute.call_count == 1
    assert db.execute.call_args.args[1]["audit_ids"] == ["R1"]


def test_signed_timing_uses_unit_count_and_exact_revision_after_a_replacement(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    content = procedure(
        steps=[visual_content(media=[]), visual_content(media=[], planned_seconds=10, seconds_per_part=3)],
        translations=[],
    ).model_dump(mode="json")
    assert save(call, content)[0] == 200
    assert review(call)[1]["outcome"] == "approved"
    identifiers = []
    for quantity in (1, 4):
        work = dict(
            procedure_id="INS-10",
            revision="1",
            expected_current="1",
            job="T-55",
            operation="Test",
            serial=f"B{quantity}",
            operator_name="Lee",
            language="en",
            quantity=quantity,
        )
        start = call("sop-start", OPERATOR.sid, **work)[1]
        receipt = call(
            "record-procedure",
            OPERATOR.sid,
            **work,
            action="run",
            start_id=start["reference"],
            answers=[{"step": i, "value": "pass"} for i in (1, 2)],
            note=f"Counted {quantity}",
        )
        assert receipt[0] == 200
        identifiers.append(receipt[1]["reference"])
    # A later revision must not move the target on completed runs.
    content["steps"][0]["planned_seconds"] = 999
    assert save(call, content, "1")[0] == 200
    assert review(call, revision="2")[1]["outcome"] == "approved"
    report = call("sop-insights", full_history=True, audit_ids=identifiers)[1]
    records = {row["record_id"]: row for row in report["records"]}
    assert set(records) == set(identifiers)
    for key, qty, planned in zip(identifiers, (1, 4), (37, 58), strict=True):
        row = records[key]
        assert row["serial"] == f"B{qty}" and row["revision"] == "1"
        assert row["audit"]["started_at"] and row["audit"]["passed"] == [1, 2]
        assert row["audit"]["comment"] == f"Counted {qty}"
        assert row["audit"]["quantity"] == qty and row["audit"]["planned_seconds"] == planned


def test_signed_snapshot_keeps_failures_and_misses_separate_after_resolution(shift, operations, monkeypatch):  # noqa: F811
    call, enable, day, plan, advance = shift
    tomorrow = (day + timedelta(days=1)).isoformat()
    scope = {"start_date": day.isoformat(), "end_date": tomorrow}
    with pytest.raises(Forbidden):
        call("sop-insights", OPERATOR.sid)
    with pytest.raises(ContextChanged):
        call("sop-insights", expected_context=context(operations, sid=OPERATOR.sid))
    schedule = plan["schedule"] | {"repeat": "daily", "through": tomorrow}
    key = link(call, plan | {"schedule": schedule, "job": "J-55"})
    assert call("task-start", OPERATOR.sid, **begin(key))[0] == 200
    command = str(uuid4())
    failing = submit(key, value="15", note="Replace the fixture")
    receipt = call("task-submit", OPERATOR.sid, command=command, **failing)
    assert receipt[1]["outcome"] == "held"
    assert call("task-submit", OPERATOR.sid, command=command, **failing) == receipt
    report = call("sop-insights", **scope)[1]
    (record,) = report["records"]
    assert record["failed"] == [2] and record["resolved_at"] is None
    assert record["actor"] == {"sid": OPERATOR.sid, "name": "Jules"}
    assert record["station"] == "Bay 4" and record["due_on"] == key["due_on"]
    assert record["record_id"] == receipt[1]["reference"] and record["task_id"] == key["task_id"]
    assert not {"answers", "photo", "note"} & record.keys()
    assert report["audit_ready"] and "audit" not in record
    # Ordinary screens contain no private notes. The audit draws just the rows selected.
    entered = call("sop-insights", **scope, audit_ids=[record["record_id"]])[1]
    assert not entered["dates"]
    [row] = entered["records"]
    evidence = row.pop("audit")
    assert row == record
    assert evidence["comment"] == "Replace the fixture"
    assert evidence["passed"] == [1] and "answers" not in evidence
    assert evidence["started_at"] is not None
    assert call("sop-insights", **scope, audit_ids=[record["record_id"]], station="Elsewhere")[1]["records"] == []
    with pytest.raises(Forbidden):
        call("sop-insights", OPERATOR.sid, **scope, audit_ids=[record["record_id"]])
    ref = {"procedure_id": "INS-10", "revision": "1", "record_id": record["record_id"]}
    assert call("resolve-record", **ref, resolution="Replaced fixture")[0] == 200
    assert call("sop-insights", **scope)[1]["dates"][1]["resolved"]
    assert call("task-start", OPERATOR.sid, **begin(key, "2"))[0] == 200
    assert call("task-submit", OPERATOR.sid, **submit(key, "3"))[1]["outcome"] == "recorded"
    work = dict(
        procedure_id="INS-10", revision="1", expected_current="1", language="en", job="J-55", operation="Inspect"
    )
    assert call("record-procedure", OPERATOR.sid, **work, action="read")[0] == 200
    assert call("record-procedure", OPERATOR.sid, **work, action="run", answers=submit(key)["answers"])[0] == 200
    publish(call, previous="1", title="New title", station="New station", operation="Inspect")
    advance(2)
    full = call("sop-insights", **scope)[1]
    assert len(full["records"]) == 4
    assert all(row["title"] == "Check left hole" and row["revision"] == "1" for row in full["records"])
    second, first = full["dates"]
    assert first["action"] == "done" and first["failed_count"] == 1
    assert second["missed"] and second["action"] is None and not second["was_started"]
    matching = call("sop-insights", **scope, station="bay 4", procedure_id="INS-10")[1]
    passed, failed = matching["records"]
    assert not passed["failed"] and failed["failed"] == [2] and failed["resolved_at"]
    assert matching["dates"] == full["dates"]
    external = call("sop-insights", **scope, station="Inspection")[1]
    assert not external["dates"] and [row["action"] for row in external["records"]] == ["run", "read"]
    assert all(row["task_id"] is None and row["due_on"] is None for row in external["records"])
    assert call("sop-insights", start_date=tomorrow, end_date=tomorrow)[1]["dates"] == [second]
    monkeypatch.setattr(sop_insights, "LIMIT", 2)
    marker = {"source": "records", "offset": 0}
    entries, dates = [], []
    for _ in range(5):
        part = call("sop-insights", **scope, page=marker)[1]
        assert len(part["records"]) + len(part["dates"]) <= 2
        entries += part["records"]
        dates += part["dates"]
        marker = part.get("next_page")
        if not marker:
            break
    assert not marker and entries == full["records"] and dates == full["dates"]
    audit = call("sop-insights", **scope, audit_ids=[passed["record_id"], failed["record_id"]])[1]
    success, rejected = audit["records"]
    assert success["audit"]["passed"] == [1, 2]
    assert rejected["audit"]["passed"] == [1] and rejected["failed"] == [2]
    # Every scheduled attempt has its own server-recorded start, including retry.
    assert success["audit"]["started_at"] != rejected["audit"]["started_at"]
    assert rejected["audit"]["resolution"] == "Replaced fixture"
    assert success["audit"]["comment"] is None
    monkeypatch.setattr(sop_insights, "LIMIT", 3000)
    all_rows = call("sop-insights", full_history=True)[1]
    assert {r["record_id"] for r in entries}.issubset({r["record_id"] for r in all_rows["records"]})
    monkeypatch.setattr(sop_insights, "LIMIT", 5)
    assert call("sop-insights", **scope) == (409, {"error": "sop_insights_narrow"})
    enable("procedures", off=True)
    with pytest.raises(Forbidden):
        call("sop-insights", **scope)


def test_signed_snapshot_uses_current_dispatch_access_for_numbered_checks(shift, lean_release):  # noqa: F811
    call, enable, _, plan, _ = shift
    job = lean_release("Numbered step", "Inspect", "Inspect")
    key = link(call, plan | {"job": job, "operation": "Inspect", "operation_id": 1})
    assert call("task-start", OPERATOR.sid, **begin(key))[0] == 200
    assert call("task-submit", OPERATOR.sid, **submit(key))[0] == 200
    report = call("sop-insights")[1]
    assert report["records"][0]["operation_id"] == report["dates"][0]["operation_id"] == 1
    enable("dispatch", off=True)
    hidden = call("sop-insights")[1]
    assert hidden["records"] == hidden["dates"] == []
    ids = [report["records"][0]["record_id"]]
    assert call("sop-insights", audit_ids=ids)[1]["records"] == []
    enable("dispatch")
    assert call("sop-insights")[1]["records"] == report["records"]
