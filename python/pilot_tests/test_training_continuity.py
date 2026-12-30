"""History after a real renewal and access changes during a lost matrix reply."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_matrix import MATRIX
from pilot_tests.test_skills_training import COURSE, PLAN, TRAINEE, assign, enroll, review, submit
from pilot_tests.test_source_publication import store  # noqa: F401


def test_completing_a_revised_course_preserves_every_earlier_decision_and_signed_observation(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    plan = PLAN | {"employees": ["E-18"]}

    def evidence(code):
        status, result = call("skills-assignment", code=code, review=True)
        assert status == 200
        return result["course"], result["events"]

    def history():
        status, result = call("skill-history", employee_id="E-18", skill_id="GAUGE")
        assert status == 200
        return result["events"]

    first = assign(call, plan)["E-18"]
    assert submit(call, first, 1)[0] == 200
    assert submit(call, first, 2, "GAUGE", answers=[0])[0] == 200
    assert submit(call, first, 3, "GAUGE", answers=[1])[0] == 200
    assert review(call, first, 4)[0] == 200
    original = evidence(first)
    before = history()
    assert [event["action"] for event in original[1]] == ["approve", "pass", "fail", "pass", "assign"]
    assert original[1][0]["signature"]["name"] == "River"
    assert original[1][1]["signature"]["name"] == "Jules Vale"
    assert before[0]["assessment"]["level"] == 3
    assert first in before[0]["assessment"]["evidence"]

    updated = COURSE | {"title": "Bay 4 refresher"}
    assert call("skills-course", course=updated, expected_version="1")[0] == 200
    assign(call, plan | {"revision": "2"})

    def assignments():
        status, data = call("skills-mine", TRAINEE)
        assert status == 200
        rows = data["assignments"]
        assert len(rows) == 2
        return {r["revision"]: (r["code"], r["done"]) for r in rows}

    second = assignments()["2"][0]
    assert first != second
    assert assignments() == {"1": (first, 2), "2": (second, 0)}
    assert submit(call, second, 1, "GAUGE", answers=[1])[0] == 200
    assert submit(call, second, 2)[0] == 200
    assert assignments()["2"] == (second, 1)
    assert evidence(first) == original
    assert review(call, second, 3)[0] == 200
    assert review(call, second, 3)[0] == 409
    assert assignments() == {"1": (first, 2), "2": (second, 2)}
    refreshed, events = evidence(second)
    assert refreshed["title"] == "Bay 4 refresher"
    assert [event["action"] for event in events] == ["approve", "pass", "pass", "assign"]
    assert events[0]["signature"]["name"] == "River"
    assert evidence(first) == original
    after = history()
    assert second in after[0]["assessment"]["evidence"]
    assert after[-len(before) :] == before
    assert call("skills-assignment", OTHER, code=first) == (409, {"error": "lean_missing"})
    assert call("skills-assignment", OTHER, code=second) == (409, {"error": "lean_missing"})


def test_both_former_matrix_owners_lose_direct_and_replayed_access_without_losing_history(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    supervisors = (TRAINEE, OTHER)
    enable("skills", supervisors=supervisors)
    definition = MATRIX | {"supervisor_sid": TRAINEE, "second_supervisor_sid": OTHER}
    receipts = {}

    def view(sid, revision):
        status, body = call("skills-matrices", sid, matrix_id="BAY-4", version=revision)
        assert status == 200
        return body["selected"]

    for index, sid in enumerate(supervisors):
        body = definition | {"expected_version": str(index), "name": f"Assembly area {index + 1}"}
        key = str(uuid4())
        result = call("skills-matrix", sid, command=key, **body)
        assert result[0] == 200 and result[1]["revision"] == str(index + 1)
        assert call("skills-matrix", sid, command=key, **body) == result
        receipts[sid] = (key, body)
    historical = {version: view(ADMIN.sid, version)["definition"] for version in ("1", "2")}
    for sid in supervisors:
        assert view(sid, "2")["definition"] == historical["2"]

    for active in ((TRAINEE,), (OTHER,), ()):
        enable("skills", members=supervisors, supervisors=active)
        for sid in supervisors:
            key, body = receipts[sid]
            if sid in active:
                assert view(sid, "2")["definition"] == historical["2"]
                continue
            for query in ({}, {"matrix_id": "BAY-4"}, {"matrix_id": "BAY-4", "version": "1"}):
                with pytest.raises(Forbidden):
                    call("skills-matrices", sid, **query)
            with pytest.raises(Forbidden):
                call("skills-matrix", sid, command=key, **body)
        for version, previous in historical.items():
            assert view(ADMIN.sid, version)["definition"] == previous
        live = call("skills-matrices", ADMIN.sid, matrix_id="BAY-4")[1]["selected"]
        assert live["supervisor_active"] == (TRAINEE in active)
        assert live["second_supervisor_active"] == (OTHER in active)
