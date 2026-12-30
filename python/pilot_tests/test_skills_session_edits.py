"""Signed amendments against detached Skills fixtures. No files, email or network services."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_service import crew  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_groups import GROUP, REF, SCHEDULE, SESSION, _observation, _photo
from pilot_tests.test_skills_items import _manual
from pilot_tests.test_skills_training import PEOPLE, PLAN, TRAINEE, assign, enroll
from pilot_tests.test_sop_sites import NORTH, SOUTH, configure
from pilot_tests.test_source_publication import store  # noqa: F401

GAUGE = dict(skill_id="GAUGE", skill="Check spacing")
CARD = dict(skill_id="CARD", skill="Find a job card")
EDIT = dict(
    session_id=SESSION,
    group=REF,
    expected_version="0",
    expected_count=1,
    members=["E-19", "E-20"],
    subjects=[GAUGE, CARD],
    reason="Move unobserved work to the second bench.",
)
STALE = (409, {"error": "stale_lean"})


def _setup(call, enable):
    enroll(call, enable)
    assert call("skills-group", **GROUP)[0] == 200
    assign(call, PLAN | dict(employees=["E-18", "E-19", "E-20"], targets_only=True))
    first = _observation("E-18", "Held the gauge against the blue mark")
    first["assessment"]["original"] = _photo("green")
    assert call("skills-observation", **first)[0] == 200


def _read(call, sid=ADMIN.sid, **fields):
    status, result = call("skills-sessions", sid, group_id=GROUP["group_id"], session_id=SESSION, **fields)
    assert status == 200, result
    return result


def _second(employee="E-20", skill="CARD", text="Matched card C-322", **assessment):
    body = _observation(employee, text)
    return body | {"skill_id": skill, "session_version": "1", "assessment": body["assessment"] | assessment}


def test_private_signatures_and_photos_stay_on_each_attendee_and_activity_after_a_session_edit(lean):  # noqa: F811
    call, enable = lean
    _setup(call, enable)
    assert call("skills-session", **EDIT)[0] == 200
    for number, (employee, skill, colour, name) in enumerate(
        (
            ("E-19", "CARD", "red", "Robin Lake"),
            ("E-20", "CARD", "blue", "Guest welder"),
            ("E-20", "GAUGE", "yellow", "Guest welder"),
        ),
        start=1,
    ):
        pair = {
            "operator": {"name": name, "ink": [[[number, 15], [23, 19]]]},
            "trainer": {"name": "River", "ink": [[[number, 25], [42, 7]]]},
        }
        picture = _photo(colour)
        observation = _second(
            employee, skill, f"Individually checked sample {number}", signatures=pair, original=picture
        )
        key = str(uuid4())
        saved = call("skills-observation", command=key, **observation)
        assert saved[0] == 200 and saved == call("skills-observation", command=key, **observation)
        query = dict(employee_id=employee, skill_id=skill, version="2")
        exact = call("skill-history", **query)[1]
        (event,) = exact["events"]
        assert event["assessment"]["signatures"] == pair
        assert event["assessment"]["original"] == picture
        assert event["version"] == "2" and event["has_signatures"] and exact["next_offset"] is None
        assert call("skill-history", **(query | {"version": "1"}))[1]["events"][0]["assessment"] is None
        with pytest.raises(Forbidden):
            call("skill-history", TRAINEE, **query)
    session = _read(call)["sessions"][0]
    assert session["observation_count"] == 4 and len(session["checked"]) == 3
    assert "signatures" not in str(session) and "original" not in str(session)


def test_session_edits_keep_the_original_individual_evidence_and_allow_separate_record_only_work(lean):  # noqa: F811
    call, enable = lean
    _setup(call, enable)
    initial = _read(call)
    assert initial["can_edit_sessions"] and not initial["history"]
    assert {r["target"]["employee_id"] for r in initial["targets"]} == set(GROUP["members"])
    assert {r["target"]["employee_id"] for r in _read(call, members=["E-20"])["targets"]} == {"E-20"}
    proof = call("skill-history", employee_id="E-18", skill_id="GAUGE")[1]
    with pytest.raises(Forbidden):
        call("skills-session", TRAINEE, **EDIT)
    with pytest.raises(Forbidden):
        _read(call, TRAINEE)
    for changes in (
        {"members": ["MISSING"]},
        {"subjects": [GAUGE | {"skill": "Unrelated"}]},
        {"group": REF | {"version": "2"}},
        {"expected_count": 2},
        {"session_id": "S" + "1" * 24},
    ):
        assert call("skills-session", **(EDIT | changes))[0] == 409
    key = str(uuid4())
    response = call("skills-session", command=key, **EDIT)
    assert response[0] == 200 and response[1]["revision"] == "1" and response[1]["reference"] == SESSION, response
    assert call("skills-session", command=key, **EDIT) == response
    assert call("skills-session", **EDIT) == STALE
    row = _read(call)["sessions"][0]
    assert row["change"]["members"] == EDIT["members"] and row["group"]["members"] == GROUP["members"]
    assert row["observation_count"] == 1 and row["checked"] == [] and row["observations"][0]["has_photo"]
    assert row["observations"][0]["subject"] == GAUGE
    assert "original" not in str(row)
    assert call("skills-observation", **_observation("E-19", "Outdated plan")) == STALE
    assert call("skills-observation", **_second("E-18"))[0] == 409
    assert call("skills-observation", **_second(skill="OTHER"))[0] == 409
    assert call("skills-observation", **_second(original=_photo("green"))) == (409, {"error": "skills_observation"})
    change = EDIT | dict(expected_version="1", members=["E-18", "E-20"], reason="Restore original attendance.")
    second = _second()
    assert call("skills-observation", **second)[0] == 200
    assert call("skills-session", **change) == STALE
    assert call("skills-observation", **(second | {"expected_version": "2"})) == STALE
    assert call("skills-observation", **_second(skill="GAUGE", text="Measured 12.8 mm on gauge 4"))[0] == 200
    assert call("skills-session", **(change | {"expected_count": 3}))[0] == 200
    detail = _read(call)
    assert [v["version"] for v in detail["history"]] == ["2", "1"]
    assert detail["history"][0]["recorded_by"] == ADMIN.sid
    row = detail["sessions"][0]
    assert {(r["employee_id"], r["skill_id"]) for r in row["checked"]} == {
        ("E-18", "GAUGE"),
        ("E-20", "CARD"),
        ("E-20", "GAUGE"),
    }
    assert row["observation_count"] == len(row["observations"]) == 3
    assert call("skill-history", employee_id="E-18", skill_id="GAUGE")[1] == proof
    assert call("skills-sessions", group_id="GAUGES")[1]["sessions"][0]["change"] == row["change"]
    assert "E-20" not in str(call("skills-mine", TRAINEE)[1])


def test_amendments_recheck_every_site_on_direct_read_and_receipt_even_after_a_subject_is_removed(lean):  # noqa: F811
    call, enable = lean
    _setup(call, enable)
    enable("skills", supervisors=[OTHER])
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="North")
    configure(call, NORTH, SOUTH)
    extra = dict(skill_id="LEFT", skill="Inspect left hole", procedure_id="INS-10")
    target = {k: PEOPLE[2][k] for k in ("employee_id", "employee", "station", "shift")} | extra | {"level": 3}
    assert call("save-target", expected_version="0", target=target)[0] == 200
    linked = EDIT | {"subjects": [GAUGE, extra | {"procedure_revision": "1"}]}
    assert call("skills-session", OTHER, **(EDIT | {"subjects": [extra | {"procedure_revision": "5"}]}))[0] == 409
    assert call("skills-session", OTHER, **linked)[0] == 200
    proof = _second(skill="LEFT", procedure_id="INS-10", procedure_revision="1")
    assert call("skills-observation", OTHER, **proof)[0] == 200
    remove = EDIT | {
        "subjects": [GAUGE],
        "expected_count": 2,
        "expected_version": "1",
        "reason": "Close gage practice.",
    }
    key = str(uuid4())
    assert call("skills-session", OTHER, command=key, **remove)[0] == 200
    assert len(_read(call, OTHER)["history"]) == 2
    configure(call, NORTH | {"supervisors": []}, SOUTH | {"supervisors": [OTHER]})
    result = call("skills-sessions", OTHER, group_id="GAUGES")[1]
    assert not result["sessions"] and "INS-10" not in str(result)
    assert call("skills-sessions", OTHER, group_id="GAUGES", session_id=SESSION)[0] == 409
    assert call("skills-session", OTHER, command=key, **remove)[0] == 409
    assert call("skills-observation", OTHER, **(_second() | {"session_version": "2"}))[0] == 409
    assert _read(call)["sessions"][0]["observation_count"] == 2


def test_course_assignments_cannot_be_amended_as_witnessed_work(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    assert call("skills-group", **GROUP)[0] == 200
    assign(call, SCHEDULE)
    original = call("skills-sessions", group_id="GAUGES")[1]
    key = original["sessions"][0]["session_id"]
    assert call("skills-session", **(EDIT | {"session_id": key, "expected_count": 2}))[0] == 409
    assert call("skills-sessions", group_id="GAUGES", session_id=key)[0] == 409
    assert call("skills-sessions", group_id="GAUGES")[1] == original


def test_linked_file_rights_apply_before_accepting_or_replaying_a_session_change(lean, crew):  # noqa: F811
    call, enable = lean
    request, _, _ = crew
    _setup(call, enable)
    enable("skills", supervisors=[OTHER])
    enable("documents", members=[OTHER])
    subject = dict(skill_id="MAN", skill="Locate the gauge notice", manual=_manual(request))
    target = {k: PEOPLE[2][k] for k in ("employee_id", "employee", "station", "shift")} | subject | {"level": 1}
    assert call("save-target", target=target, expected_version="0")[0] == 200
    body = EDIT | {"subjects": [subject]}
    key = str(uuid4())
    assert call("skills-session", OTHER, command=key, **body)[0] == 200
    assert call("skills-observation", OTHER, **_second(skill="MAN", manual=subject["manual"]))[0] == 200
    assert _read(call, OTHER)["sessions"][0]["checked"][0]["skill_id"] == "MAN"
    enable("documents")
    assert not call("skills-sessions", OTHER, group_id="GAUGES")[1]["sessions"]
    assert call("skills-sessions", OTHER, group_id="GAUGES", session_id=SESSION)[0] == 409
    with pytest.raises(Forbidden):
        call("skills-session", OTHER, command=key, **body)
