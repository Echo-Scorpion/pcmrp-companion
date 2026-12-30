"""A signed handoff through five optional systems on one private database and synthetic generation."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from book_builder.service import dispatch_repository
from book_builder.service.store import Forbidden
from pilot_tests.test_dispatch import change, release_body
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_observed_leads import leads as leads
from pilot_tests.test_observed_leads import review
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_sales_domain import document, item
from pilot_tests.test_schedule_service import planning as planning
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_sales import change as sales_change
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401
from pilot_tests.test_work_order_systems_api import _synthetic_check


def _issue_components(send, app, job, component):
    worker = {"expected_context": context(app, sid=OPERATOR.sid)}

    def sheet():
        status, result = send("/picking/sheet", OPERATOR.sid, body=worker | {"job_ids": [job]})
        assert status == 200, result
        return result

    for move in (
        {"action": "gather", "line_id": component, "area": "STORES"},
        {"action": "stage", "reference": "1"},
        {"action": "issue", "reference": "2"},
    ):
        current = sheet()
        work = current["plan"]["jobs"][0]
        assert work["can_open_work"] and current["can_record"]
        key = str(uuid4())
        body = worker | {
            "job_id": job,
            "job_digest": work["job_digest"],
            "expected_generation": current["generation_id"],
            "expected_revision": current["revision"],
            "move": move | {"quantity": "10"},
        }
        status, result = send("/picking/command", OPERATOR.sid, body=body, command_id=key)
        assert status == 200, result
        assert send("/picking/command", OPERATOR.sid, body=body, command_id=key) == (status, result)
    recorded = sheet()["plan"]
    assert len(recorded["history"]) == 3
    assert recorded["rows"][0]["wip"] == "10"


def _next_sales_line(operations, send, planning):  # noqa: F811
    order = document(lines=[item(part_number="UTLN-TEST", quantity="2", description="New build")])
    status, saved = sales_change(operations, send, "save", document=order)
    assert status == 200, saved
    status, result = sales_change(operations, send, "confirm", saved)
    assert status == 200 and result["status"] == "open", result
    page = planning("sources")[1]
    (new,) = (entry for entry in page["projection"]["sources"] if entry["kind"] == "sales")
    assert (new["part_number"], new["quantity"], new["issue"]) == ("UTLN-TEST", "2", None)
    assert not any(entry["kind"] == "job" for entry in page["projection"]["sources"])
    return page, new["demand_id"]


def test_employee_finish_sets_the_next_lead_only_after_approval_review_and_scenario_selection(
    planning,  # noqa: F811
    users,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    leads,  # noqa: F811
    tmp_path,
    monkeypatch,
):
    send = users[0]
    _, publications, root, _ = policies
    source = generation(root, stock=25)
    publications.publish(source, expected_generation=publications.current().generation.generation_id)
    for revision, system in enumerate(("dispatch", "picking", "lead-times", "sales"), start=1):
        status, reply = configure(send, operations, system=system, expected_revision=str(revision))
        assert status == 200, reply

    # Only the shift clock is simulated. Do not replace the job, lead or planning adapters.
    released = (datetime.now(UTC) - timedelta(days=6)).replace(hour=16, minute=0, second=0, microsecond=0)
    at = released
    monkeypatch.setattr(dispatch_repository, "clock", lambda _: at)
    body = release_body(send, operations)
    status, result = send("/dispatch/release", body=body, command_id=str(uuid4()))
    assert status == 200, result
    job = result["job_id"]
    _synthetic_check(operations.picking, tmp_path, source.generation_id)
    _issue_components(send, operations, job, body["route"]["operations"][0]["line_ids"][0])
    at = released + timedelta(hours=45)
    assert change(send, operations, job, 1, "start", operation_id=1)[0] == 200
    at = released + timedelta(hours=48)
    assert change(send, operations, job, 2, "finish", operation_id=1, good="1")[0] == 200
    with pytest.raises(Forbidden):
        leads(kind="make")
    assert leads(kind="make", sid=ADMIN.sid)[1]["groups"][0]["estimate"]["samples"] == 0

    at = released + timedelta(hours=96)
    assert change(send, operations, job, 3, "approve", sid=ADMIN.sid)[0] == 200
    (group,) = leads(kind="make", sid=ADMIN.sid)[1]["groups"]
    (event,) = leads(kind="make", sid=ADMIN.sid, basis=group["basis"])[1]["observations"]
    assert event["reference"] == job
    assert (event["elapsed_hours"], event["active_hours"], event["labor_hours"]) == (48, 3, 3)
    assert (group["estimate"]["samples"], group["estimate"]["days"]) == (1, 2)
    page, line_id = _next_sales_line(operations, send, planning)

    def preview(rules):
        status, reply = planning(
            "preview",
            generation_id=page["generation_id"],
            policy_revision=page["policy_revision"],
            draft={"demand_ids": [line_id], "rules": rules},
        )
        assert status == 200, reply
        return next(line for line in reply["run"]["projection"]["lines"] if line["part_number"] == "UTLN-TEST")

    before = preview([])
    assert not before["approved"]
    assert leads("review", sid=ADMIN.sid, **review(group))[0] == 200
    unchanged = preview([])
    assert unchanged["approved"][0]["days"] == 2
    assert unchanged["lead_source"] != "approved" and unchanged["lead_days"] == before["lead_days"]
    chosen = preview([{"part_number": "UTLN-TEST", "use_approved": True}])
    assert (chosen["lead_source"], chosen["lead_days"]) == ("approved", 2)
    assert preview([]) == unchanged
