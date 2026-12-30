"""A supervisor approves a schedule and all its assignments in one transaction."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from pilot_tests.test_integration_procedures import content
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_source_publication import store  # noqa: F401


def proposal(*workers):
    tomorrow = datetime.now(UTC).date() + timedelta(days=1)
    return {
        "worker_sids": list(workers),
        "schedule": {
            "first_on": tomorrow.isoformat(),
            "due_time": "14:00",
            "repeat": "daily",
            "through": (tomorrow + timedelta(days=1)).isoformat(),
            "zone": "UTC",
            "remind_minutes": 45,
        },
        "instruction": "Use the practice gauge",
    }


def test_all_signers_must_confirm_the_exact_proposal_and_only_the_last_creates_tasks(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    key = "DEMO-PLAN"
    tracking = proposal(OPERATOR.sid, OTHER)
    draft = content(key, signoffs=2)
    assert save(call, draft, approvers=[ADMIN.sid, OTHER], tracking=tracking)[0] == 200
    query = {"procedure_id": key, "revision": "1"}
    plan = call("procedure", **query)[1]["tracking"]
    assert [person["sid"] for person in plan["workers"]] == [OPERATOR.sid, OTHER]
    assert plan["checks_per_worker"] == 2 and plan["schedule"]["remind_minutes"] == 45
    assert "tracking" not in call("procedures", show="pending")[1]["items"][0]
    assert review(call, **query)[0] == 409
    assert review(call, **query, reviewed_tracking="0" * 64)[0] == 409
    approved = query | {"reviewed_tracking": plan["confirmation"]}
    assert review(call, **approved)[1]["outcome"] == "reviewing"
    assert not call("task-board", view="all")[1]["items"]
    assert review(call, OTHER, **query)[0] == 409
    command = str(uuid4())
    released = review(call, OTHER, command=command, **approved)
    assert released[1]["outcome"] == "approved"
    assert review(call, OTHER, command=command, **approved) == released
    items = call("task-board", view="all")[1]["items"]
    assert len(items) == 4
    assert {item["worker"]["sid"] for item in items} == {OPERATOR.sid, OTHER}
    assert all(item["revision"] == "1" and item["schedule"]["remind_minutes"] == 45 for item in items)
    assert "tracking" not in call("procedure", OPERATOR.sid, **query)[1]
    assert save(call, draft, "1", approvers=[ADMIN.sid, OTHER])[0] == 200
    assert "tracking" not in call("procedure", procedure_id=key, revision="2")[1]
    assert len(call("task-board", view="all")[1]["items"]) == 4


def test_pending_work_retains_the_plan_and_revoked_worker_stops_all_assignments(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    key = "DEMO-EDIT"
    draft = content(key)
    assert save(call, draft, tracking=proposal(OPERATOR.sid, OTHER))[0] == 200
    old = call("procedure", procedure_id=key, revision="1")[1]["tracking"]
    assert (
        call("save-procedure", content=draft | {"title": "Revised"}, expected_revision="1", expected_status="draft")[0]
        == 200
    )
    query = {"procedure_id": key, "revision": "2"}
    latest = call("procedure", **query)[1]["tracking"]
    assert latest["schedule"] == old["schedule"] and latest["confirmation"] != old["confirmation"]
    assert review(call, **query, reviewed_tracking=old["confirmation"])[0] == 409
    enable("procedures")
    assert review(call, **query, reviewed_tracking=latest["confirmation"])[0] == 409
    assert not call("task-board", view="all")[1]["items"]
    assert not call("procedures", OPERATOR.sid, show="approved")[1]["items"]
    assert (
        call("save-procedure", content=draft, expected_revision="2", expected_status="draft", clear_tracking=True)[0]
        == 200
    )
    assert review(call, procedure_id=key, revision="3")[1]["outcome"] == "approved"
    assert not call("task-board", view="all")[1]["items"]


def test_a_duplicate_for_the_last_worker_rolls_back_the_release_and_first_assignment(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    key = "DEMO-OVERLAP"
    draft = content(key)
    plan = proposal(OPERATOR.sid, OTHER)
    assert save(call, draft)[0] == 200
    assert review(call, procedure_id=key)[1]["outcome"] == "approved"
    assert call(
        "task-assign",
        procedure_id=key,
        revision="1",
        station=draft["station"],
        worker_sid=OTHER,
        schedule=plan["schedule"],
    )[0] == 200
    assert save(call, draft, "1", tracking=plan)[0] == 200
    query = {"procedure_id": key, "revision": "2"}
    confirmation = call("procedure", **query)[1]["tracking"]["confirmation"]
    assert review(call, **query, reviewed_tracking=confirmation) == (409, {"error": "task_duplicate"})
    items = call("task-board", view="all")[1]["items"]
    assert len(items) == 2 and all(item["worker"]["sid"] == OTHER and item["revision"] == "1" for item in items)
    current = call("procedure", **query)[1]
    assert current["current"]["revision"] == "1"
    assert current["selected"]["status"] == "draft" and not current["reviews"]
