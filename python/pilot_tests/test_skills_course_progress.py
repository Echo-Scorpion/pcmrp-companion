"""Trace one completed lesson from both directions on a detached signed service."""

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_training import COURSE, GAUGE, PLAN, READ, SIGN, assign, enroll, review, submit
from pilot_tests.test_source_publication import store  # noqa: F401

TERMS = ["Watch a lead", "Work in pairs", "Run this station", "Teach the team"]


def test_issued_sections_scoring_and_signed_record_follow_the_learner_and_original_course(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call)
    drill = GAUGE | dict(procedure_id="INS-10", procedure_revision="1")
    first = dict(title="Before starting", items=[READ])
    second = dict(title="Set the gauge", items=[drill])
    course = COURSE | dict(levels=TERMS, minutes=47, sections=[first, second], retries=0)
    enroll(call, enable, course)
    codes = assign(call)
    code = codes["E-18"]
    # Another course shares the learner, but neither skill nor assignment.
    extra = COURSE | dict(
        course_id="HANDOVER",
        title="Hand over the shift",
        levels=TERMS,
        sections=[
            dict(
                title="Finish at the bench",
                items=[
                    READ | dict(skill_id="STOW", skill="Stow the tools", level=2),
                    READ | dict(skill_id="COACH", skill="Explain the handover", level=4),
                ],
            )
        ],
    )
    assert call("skills-course", expected_version="0", course=extra)[0] == 200
    assign(call, PLAN | dict(course_id="HANDOVER", employees=["E-18"]))

    def progress(**filters):
        status, data = call("skills-queue", **filters)
        assert status == 200
        return {(a["employee_id"], a["course_id"]): a for a in data["assignments"]}

    def overview():
        return next(r for r in call("skills-courses")[1]["catalog"] if r["course_id"] == "BAY-4")

    own = call("skills-assignment", OPERATOR.sid, code=code)[1]["course"]
    assert own["minutes"] == 47 and own["description"] == course["description"]
    assert own["levels"] == TERMS
    assert [s["title"] for s in own["sections"]] == ["Before starting", "Set the gauge"]
    card, gauge = [s["items"][0] for s in own["sections"]]
    assert [card["check"], gauge["check"]] == ["self", "quiz"]
    assert [own["levels"][item["level"] - 1] for item in [card, gauge]] == [TERMS[0], TERMS[2]]
    assert "correct" not in gauge["questions"][0]
    # A missing confirmation, an answer offered for a self-check and a blank quiz never advance an item.
    with pytest.raises(Rejected):
        call(
            "skills-submit",
            OPERATOR.sid,
            code=code,
            skill_id="CARD",
            expected_version="1",
            confirmed=False,
            signature=SIGN,
        )
    assert submit(call, code, 1, answers=[1]) == (409, {"error": "skills_answers"})
    assert submit(call, code, 1, "GAUGE") == (409, {"error": "skills_answers"})
    assert submit(call, code, 1)[1]["outcome"] == "assessed"
    assert submit(call, code, 2, "GAUGE", answers=[1])[1]["outcome"] == "recorded"
    assert (
        call(
            "skills-submit",
            OTHER,
            code=codes["E-19"],
            skill_id="GAUGE",
            expected_version="1",
            confirmed=True,
            answers=[0],
            signature=dict(name="Robin Lake"),
        )[1]["outcome"]
        == "recorded"
    )
    table = progress(course_id="BAY-4")
    assert set(table) == {("E-18", "BAY-4"), ("E-19", "BAY-4")}
    assert {(a["done"], a["waiting"], a["locked"]) for a in table.values()} == {(1, 1, 0), (0, 0, 1)}
    tile = overview()
    assert (tile["assignments"], tile["assigned_items"], tile["done"], tile["waiting"]) == (2, 4, 1, 1)
    assert review(call, code, 3)[1]["outcome"] == "assessed"
    tile = overview()
    assert (tile["completed"], tile["done"], tile["waiting"]) == (1, 2, 0)
    person = progress(employee_id="E-18")
    assert set(person) == {("E-18", "BAY-4"), ("E-18", "HANDOVER")}
    assert sum(row["done"] for row in person.values()) == 2
    assert sum(row["total"] for row in person.values()) == 4
    completed = person["E-18", "BAY-4"]
    assert progress(course_id="BAY-4")["E-18", "BAY-4"] == completed
    assert completed["code"] == code and completed["done"] == completed["total"] == 2

    # Reword and reorder the new edition. The signed assessment and prior labels must not drift.
    changed = course | dict(levels=["Observe", "Assist", "Operate", "Coach"], minutes=50, sections=[second, first])
    assert call("skills-course", expected_version="1", course=changed)[0] == 200
    publish(call, "1", requires_reverification=True)
    saved = call("skills-assignment", code=code, review=True)[1]
    assert saved["course"]["minutes"] == 47 and saved["course"]["levels"] == TERMS
    assert [s["title"] for s in saved["course"]["sections"]] == ["Before starting", "Set the gauge"]
    approved, graded, read, issued = saved["events"]
    assert [event["action"] for event in saved["events"]] == ["approve", "pass", "pass", "assign"]
    assert approved["signature"]["name"] == "River" and graded["signature"]["name"] == SIGN["name"]
    assert graded["answers"] == [1] and graded["score"] == 1 and read["answers"] == []
    assert issued["skill_id"] is None
    audit = call("skills-report", employee_id="E-18")[1]
    assert all(event["employee_id"] == "E-18" for event in audit["activity"])
    [mark] = [r for r in audit["activity"] if r["code"] == code and r["score"] is not None]
    assert mark["skill_id"] == "GAUGE" and mark["score"] == mark["questions"] == 1
    [result] = [
        row["assessment"] for row in audit["history"] if row["target"]["skill_id"] == "GAUGE" and row["assessment"]
    ]
    assert (result["level"], result["procedure_id"], result["procedure_revision"]) == (3, "INS-10", "1")
    assert code in result["evidence"] and "Quiz 1/1" in result["evidence"]
    [earned] = [row for row in audit["targets"] if row["target"]["skill_id"] == "GAUGE"]
    assert earned["assessed_revision"] == "1" and earned["current_revision"] == "2"
    assert "reverify" in earned["gaps"]


def test_supervisor_demotion_blocks_saved_filters_results_and_the_original_review_code(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    codes = assign(call)
    reviewed = codes["E-18"]
    assert submit(call, reviewed, 1)[1]["outcome"] == "assessed"
    assert submit(call, reviewed, 2, "GAUGE", answers=[1])[1]["outcome"] == "recorded"
    assert review(call, reviewed, 3)[1]["outcome"] == "assessed"

    # Robin supervises Jules while still having a training assignment of their own.
    enable("skills", supervisors=[OTHER])
    requests = [
        ("skills-queue", dict(employee_id="E-18")),
        ("skills-queue", dict(course_id="BAY-4")),
        ("skills-report", dict(employee_id="E-18")),
        ("skills-courses", dict(course_id="BAY-4")),
        ("skills-assignment", dict(code=reviewed, review=True)),
    ]
    person, course, report, library, detail = [call(route, OTHER, **query)[1] for route, query in requests]
    assert [a["code"] for a in person["assignments"]] == [reviewed]
    assert {a["code"] for a in course["assignments"]} == set(codes.values())
    assert [a["code"] for a in report["assignments"]] == [reviewed]
    assert library["selected"]["course"]["course_id"] == "BAY-4"
    assert detail["events"][0]["signature"]["name"] == "River"
    assert detail["events"][1]["answers"] == [1] and detail["events"][1]["score"] == 1

    # The same signed caller can still train but cannot replay the supervisor's exact requests.
    enable("skills", members=[OTHER])
    for route, query in requests:
        with pytest.raises(Forbidden):
            call(route, OTHER, **query)
    assert call("skills-assignment", OTHER, code=reviewed) == (409, {"error": "lean_missing"})
    latest = call("skills-mine", OTHER)[1]
    assert [a["code"] for a in latest["assignments"]] == [codes["E-19"]]
    assert all(private not in str(latest) for private in ("Jules Vale", "E-18", reviewed, detail["events"][0]["note"]))
    # Revocation hides evidence without erasing it for a current supervisor.
    assert call("skills-assignment", code=reviewed, review=True)[1]["events"] == detail["events"]
