"""A proposed revision locates earlier instructions without changing anyone's work."""

from datetime import timedelta

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, lean_release, publish  # noqa: F401
from pilot_tests.test_lean_tasks import begin, link, shift, submit  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_training import assign, enroll, linked_course
from pilot_tests.test_skills_training import submit as finish_training
from pilot_tests.test_sop_copies import COPY, issue, sample, upload
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_source_publication import store  # noqa: F401

CHECK = dict(procedure_id="INS-10", revision="2")


def revised(call, *, verify=True):
    body = procedure(title="Inspect with the replacement jig", requires_reverification=verify)
    assert save(call, body.model_dump(mode="json"), "1")[0] == 200


def parent_reference(call):
    parent = procedure(procedure_id="ASSEMBLY", title="Fit the panel").model_dump(mode="json")
    for step in parent["steps"]:
        step["link"] = {"procedure_id": "INS-10", "revision": "1"}
    assert save(call, parent)[0] == 200
    assert review(call, procedure_id="ASSEMBLY", reviewed_languages=["en", "es"])[0] == 200


def test_proposed_impact_tracks_posted_location_parent_and_learner_without_writing(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call)
    parent_reference(call)
    raw = sample()
    upload(call, raw)
    assert call("sop-issue", **issue(raw))[0] == 200
    assert call("sop-placement", **COPY, action="placed", expected_version="1")[0] == 200
    second = "P" + "E" * 24
    alternate = sample(copy_id=second)
    upload(call, alternate)
    assert call("sop-issue", **(issue(alternate) | {"copy_id": second, "location": "Bay 6"}))[0] == 200
    enroll(call, enable, linked_course(1))
    codes = assign(call)
    assert finish_training(call, codes["E-18"], 1)[0] == 200
    revised(call)
    with pytest.raises(Forbidden):
        call("sop-impact", OPERATOR.sid, **CHECK)
    status, result = call("sop-impact", **CHECK)
    assert status == 200 and result["status"] == "draft" and result["current"] == "1"
    assert result["requires_reverification"]
    assert [(item["procedure_id"], item["references"]) for item in result["parents"]] == [("ASSEMBLY", ["1"])]
    assert {(item["location"], item["status"]) for item in result["copies"]} == {
        ("Bay 4", "placed"),
        ("Bay 6", "issued"),
    }
    assert result["tasks"] == []
    assert {row["target"]["employee_id"] for row in result["training"]} == {"E-18", "E-19"}
    assert [(row["employee"], row["title"]) for row in result["courses"]] == [("Robin Lake", "Start a shift at Bay 4")]
    assert all(key not in str(result) for key in ("signature", "answers", "sha256", "attachment", "photo"))
    assert call("sop-copies", replacements=True)[1]["items"] == []
    assert call("procedure", **CHECK)[1]["selected"]["status"] == "draft"

    enable("procedures", members=[OTHER], supervisors=[OPERATOR.sid])
    restricted = call("sop-impact", OPERATOR.sid, **CHECK)[1]
    assert restricted["training"] is None and restricted["courses"] is None
    assert "Robin Lake" not in str(restricted) and "E-19" not in str(restricted)
    assert review(call, revision="2", reviewed_languages=["en", "es"])[1]["outcome"] == "approved"
    assert call("sop-placement", **COPY, action="withdrawn", expected_version="2", note="Changed sheet")[0] == 200
    updated = call("sop-impact", **CHECK)[1]
    assert updated["status"] == "approved" and updated["current"] == "2"
    assert [entry["location"] for entry in updated["copies"]] == ["Bay 6"]
    assert "reverify" in next(row for row in updated["training"] if row["target"]["employee_id"] == "E-18")["gaps"]
    assert len(call("skills-queue")[1]["assignments"]) == 2
    assert call("sop-impact", procedure_id="INS-10", revision="1")[0] == 409


def test_check_followup_respects_dispatch_visibility_and_never_reopens_completed_dates(shift, lean_release):  # noqa: F811
    call, enable, day, plan, _ = shift
    job = lean_release("Numbered step", "Inspect", "Inspect")
    key = link(call, plan | {"job": job, "operation": "Inspect", "operation_id": 1})
    key2 = link(call, plan | {"job": job, "operation": "Inspect", "operation_id": 2})
    assert call("task-start", OPERATOR.sid, **begin(key))[0] == 200
    assert call("task-submit", OPERATOR.sid, **submit(key))[0] == 200
    revised(call, verify=False)
    page = call("sop-impact", **CHECK)[1]
    assert not page["requires_reverification"]
    assert [(item["task_id"], item["due_on"], item["operation_id"]) for item in page["tasks"]] == [
        (key2["task_id"], day.isoformat(), 2)
    ]
    enable("dispatch", off=True)
    hidden = call("sop-impact", **CHECK)[1]
    assert not hidden["tasks"] and job not in str(hidden)
    assert not hidden["parents"] and not hidden["copies"]


def test_impact_includes_unapproved_parent_but_keeps_that_draft_out_of_the_reader_index(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    parent_reference(call)
    parent = procedure(procedure_id="ASSEMBLY", title="Adjust the panel").model_dump(mode="json")
    parent["steps"][0]["link"] = {"procedure_id": "INS-10", "revision": "1"}
    assert save(call, parent, previous="1")[0] == 200
    revised(call)
    result = call("sop-impact", **CHECK)[1]
    assert [(row["revision"], row["status"]) for row in result["parents"]] == [("2", "draft"), ("1", "approved")]
    current = call("procedure", OPERATOR.sid, procedure_id="ASSEMBLY")[1]
    assert current["latest"]["revision"] == "1" and current["selected"]["title"] == "Fit the panel"
    assert "Adjust the panel" not in str(current)


def test_missing_dates_can_be_followed_past_the_first_page(shift):  # noqa: F811
    call, _, day, plan, advance = shift
    schedule = plan["schedule"] | {"repeat": "daily", "through": (day + timedelta(days=23)).isoformat()}
    link(call, plan | {"schedule": schedule})
    advance(22)
    revised(call)
    first = call("sop-impact", **CHECK)[1]
    rest = call("sop-impact", **CHECK, task_offset=20)[1]
    assert len(first["tasks"]) == 20 and first["more"] == ["tasks"]
    assert len(rest["tasks"]) == 4 and not rest["more"]
    dates = first["tasks"] + rest["tasks"]
    assert len({item["due_on"] for item in dates}) == 24
    assert sum(item["missed"] for item in dates) == 22
    assert all(not item["was_started"] for item in dates)
    assert call("sop-impact", procedure_id="INS-10", revision="3")[0] == 409
