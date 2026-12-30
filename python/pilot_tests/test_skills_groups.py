"""Signed group sessions use only synthetic trainees and the fixture-owned PostgreSQL service."""

from base64 import b64encode
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_training import COURSE, PLAN, TODAY, TRAINEE, TRAINER, assign, enroll, review
from pilot_tests.test_sop_rules import picture
from pilot_tests.test_source_publication import store  # noqa: F401

GROUP = dict(group_id="GAUGES", expected_version="0", name="Gauge team", members=["E-18", "E-19"])
REF = dict(group_id="GAUGES", version="1")
SESSION = "S" + "A" * 24
SCHEDULE = dict(**PLAN, group=REF, planned_on=TODAY.isoformat())


def _session(call):
    status, report = call("skills-sessions", group_id="GAUGES")
    assert status == 200, report
    return report


def _photo(colour):
    info, raw = picture(colour)
    return dict(mime=info["mime"], alt=info["alt"], data=b64encode(raw).decode())


def _observation(employee, text, level=3, version="1"):
    return dict(
        session_id=SESSION,
        group=REF,
        employee_id=employee,
        employee_version="1",
        expected_version=version,
        skill_id="GAUGE",
        observed=True,
        assessment=dict(kind="observed", assessed_on=TODAY.isoformat(), evidence=text, level=level, trainer="River"),
    )


def test_group_changes_recheck_membership_before_assignment_and_never_rewrite_qualifications(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    with pytest.raises(Forbidden):
        call("skills-group", TRAINEE, **GROUP)
    with pytest.raises(Forbidden):
        call("skills-sessions", OTHER)
    with pytest.raises(Rejected):
        call("skills-group", **(GROUP | {"members": ["E-18", "E-18"]}))
    assert call("skills-group", **(GROUP | {"members": ["MISSING"]}))[0] == 409
    key = str(uuid4())
    saved = call("skills-group", command=key, **GROUP)
    assert saved[0] == 200 and call("skills-group", command=key, **GROUP) == saved
    assert call("skills-group", **GROUP)[0] == 409
    assert call("skills-plan", **(SCHEDULE | {"employees": ["E-18"]}))[0] == 409
    preview = call("skills-plan", **SCHEDULE)[1]
    assert not preview["problems"]
    assert _session(call)["targets"] == []
    updated = GROUP | dict(expected_version="1", members=["E-18", "E-20"])
    assert call("skills-group", **updated)[0] == 200
    assert call("skills-assign", **SCHEDULE, preview=preview["preview"]) == (409, {"error": "skills_preview"})
    assert _session(call)["sessions"] == []
    assert call("skills-queue")[1]["assignments"] == []
    assert call("skills")[1]["items"] == []


def test_each_attendee_submits_evidence_and_receives_a_separate_decision_on_the_original_course(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable, COURSE | dict(require_photo=True))
    assert call("skills-group", **GROUP)[0] == 200
    codes = assign(call, SCHEDULE)
    a, b = codes["E-18"], codes["E-19"]
    (session,) = _session(call)["sessions"]
    assert session["group"]["members"] == GROUP["members"]
    assert {r["code"] for r in session["assignments"]} == {a, b}
    assert review(call, a, 1) == (409, {"error": "lean_transition"})
    observation = _observation("E-18", "Attempted substitute")
    assert call("skills-observation", **observation) == (409, {"error": "skills_open_course"})
    submit = dict(expected_version="1", skill_id="GAUGE", confirmed=True, answers=[1])
    photo = _photo("teal")
    assert call("skills-submit", TRAINEE, **submit, code=a, photo=photo)[0] == 409
    assert call("skills-submit", TRAINEE, **submit, code=a, signature={"name": "Jules"})[0] == 409
    assert call("skills-submit", TRAINEE, **submit, code=a, signature={"name": "Jules"}, photo=photo)[0] == 200
    robin = dict(**submit, code=b, signature={"name": "Robin"})
    assert call("skills-submit", OTHER, **robin, photo=photo) == (409, {"error": "skills_observation"})
    assert call("skills-submit", OTHER, **robin, photo=_photo("orange"))[0] == 200
    assert review(call, a, 2)[0] == 200
    assert review(call, b, 2) == (409, {"error": "skills_observation"})
    correction = dict(code=b, expected_version="2", skill_id="GAUGE", signature=TRAINER, note="Read the inside edge.")
    assert call("skills-check", **correction, action="return")[0] == 200
    before = call("skills-report", skill_id="GAUGE")[1]
    assert {r["target"]["employee_id"]: r["level"] for r in before["targets"]} == {"E-18": 3, "E-19": None}
    assert call("skills-group", **(GROUP | dict(expected_version="1", members=["E-19"])))[0] == 200
    after = _session(call)
    assert {t["target"]["employee_id"] for t in after["targets"]} == {"E-19"}
    assert after["sessions"][0]["group"] == session["group"]
    assert {a["employee_id"]: a["done"] for a in after["sessions"][0]["assignments"]} == {"E-18": 1, "E-19": 0}
    assert call("skills-report", skill_id="GAUGE")[1] == before
    assert "E-19" not in str(call("skills-mine", TRAINEE)[1])
    detail = call("skills-assignment", code=a, review=True)[1]
    assert detail["events"][0]["signature"]["name"] == "River"
    assert detail["events"][1]["photo"] == photo


def test_individual_observations_include_a_record_only_trainee_and_keep_pinned_results(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    group = GROUP | {"members": ["E-18", "E-20"]}
    assert call("skills-group", **group)[0] == 200
    assign(call, PLAN | dict(group=REF, targets_only=True, employees=group["members"]))
    assert _session(call)["sessions"] == []
    first = _observation("E-18", "Measured 13.2 mm on clip 21.")
    first["assessment"]["original"] = _photo("green")
    with pytest.raises(Forbidden):
        call("skills-observation", TRAINEE, **first)
    enable("skills", members=[OTHER], supervisors=[TRAINEE])
    assert call("skills-observation", TRAINEE, **first) == (409, {"error": "skills_self"})
    for value in (False, 1):
        with pytest.raises(Rejected):
            call("skills-observation", **(first | {"observed": value}))
    with pytest.raises(Rejected):
        call("skills-observation", **(first | {"assessment": first["assessment"] | {"kind": "course"}}))
    key = str(uuid4())
    saved = call("skills-observation", command=key, **first)
    assert saved[0] == 200 and saved == call("skills-observation", command=key, **first)
    assert call("skills-observation", **(first | {"expected_version": "2"}))[0] == 409
    duplicate = _observation("E-20", "Measured  13.2 mm on clip 21.")
    assert call("skills-observation", **duplicate) == (409, {"error": "skills_observation"})
    second = _observation("E-20", "Used the outer faces. Repeat after coaching.", 1)
    copy = second | {"assessment": second["assessment"] | {"original": first["assessment"]["original"]}}
    assert call("skills-observation", **copy)[0] == 409
    assert call("skills-observation", **second)[0] == 200
    (session,) = _session(call)["sessions"]
    rows = session["observations"]
    assert [(r["employee_id"], r["level"], r["has_photo"]) for r in rows] == [("E-18", 3, True), ("E-20", 1, False)]
    assert all(r["trainer"] == "River" and r["recorded_by"] == ADMIN.sid for r in rows)
    assert call("skills-group", **(group | {"expected_version": "1", "archived": True}))[0] == 200
    assert _session(call)["sessions"] == [session]
    assert call("skills-group", **(GROUP | dict(group_id="OTHER", members=["E-19"])))[0] == 200
    unrelated = call("skills-sessions", group_id="OTHER")[1]
    assert unrelated["sessions"] == unrelated["targets"] == []
    assert "Measured 13.2 mm" not in str(unrelated)
    assert call("skills-sessions")[1]["sessions"] == []
    entries = call("skill-history", employee_id="E-18", skill_id="GAUGE")[1]["events"]
    assert entries[0]["assessment"]["original"] == first["assessment"]["original"]
    assert len(entries) == 2
