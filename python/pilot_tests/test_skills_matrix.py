"""Signed supervisor matrix workflows on the disposable PostgreSQL fixture only."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import TARGET, lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_training import PEOPLE, TODAY, TRAINEE, enroll
from pilot_tests.test_source_publication import store  # noqa: F401

GAUGE = dict(skill_id="GAUGE", skill="Check spacing", level=3)
MATRIX = dict(
    matrix_id="BAY-4",
    expected_version="0",
    name="Bay four first shift",
    description="Check a spacer before releasing the first clip.",
    supervisor_sid=ADMIN.sid,
    employees=["E-18", "E-20"],
    skills=[GAUGE],
    levels=["Observe", "With help", "Independently", "Train another person"],
)
REF = dict(matrix_id="BAY-4", version="1")
COPY = MATRIX | dict(matrix_id="BAY-5", name="Bay five", copied_from=REF)
CHANGED = (409, {"error": "skills_matrix_changed"})
STALE = (409, {"error": "stale_lean"})


def _view(call, matrix_id="BAY-4", **options):
    status, result = call("skills-matrices", matrix_id=matrix_id, **options)
    assert status == 200, result
    return result


def test_matrix_filters_apply_before_the_first_and_last_page_for_current_and_archived_targets(
    lean,  # noqa: F811
    operations,  # noqa: F811
    monkeypatch,
):
    import json

    from book_builder.service import skills_records
    from book_builder.service.lean_skills import SkillTarget
    from book_builder.service.lean_training import _append
    from book_builder.service.skills_values import SkillsFilter
    from pilot_tests.test_inventory_api import context

    _, enable = lean
    enable("skills")
    query = SkillsFilter.model_validate_json(
        json.dumps({"expected_context": context(operations, sid=ADMIN.sid), "procedure_id": TARGET["procedure_id"]})
    )
    pages = []
    real_coverage = skills_records.coverage

    def observe(db, actor, page, role, **filters):
        result = real_coverage(db, actor, page, role, **filters)
        pages.append((page.archived, page.offset, len(result["items"])))
        return result

    monkeypatch.setattr(skills_records, "coverage", observe)
    people = ["E-18", "E-19"]
    skills = [f"S-{n:03}" for n in range(101)]
    registry = operations.users.store
    with registry.transaction(write=True) as db:
        registry.state(db, lock=True)
        for person in ["E-01", *people]:
            # Include a different procedure on each person and a different person on a selected skill.
            for skill in ["EXTRA", *(skills if person in people else [skills[-1]])]:
                target = TARGET | {
                    "employee_id": person,
                    "employee": f"Operator {person}",
                    "skill_id": skill,
                    "skill": f"Read {skill}",
                    "archived": person == "E-19",
                    "procedure_id": "OTHER" if skill == "EXTRA" else TARGET["procedure_id"],
                }
                _append(db, ADMIN, SkillTarget(**target), 1)

    for keys, wanted in [(None, skills), ([], []), ([skills[-1], skills[0]], [skills[0], skills[-1]])]:
        pages.clear()
        with registry.transaction() as db:
            result = skills_records._targets(
                db, ADMIN, "Administrator", None, query, employee_ids=people, skill_ids=keys, include_archived=True
            )
        assert [(r.target.employee_id, r.target.skill_id, r.target.archived) for r in result] == [
            (person, skill, person == "E-19") for person in people for skill in wanted
        ]
        counts = [(0, 100), (100, 1)] if keys is None else [(0, len(wanted))]
        assert pages == [(archived, offset, n) for archived in (False, True) for offset, n in counts]


def test_current_skills_supervisors_only_even_for_a_lost_reply(lean):  # noqa: F811
    call, enable = lean
    with pytest.raises(Forbidden):
        call("skills-matrices")
    enroll(call, enable)
    with pytest.raises(Forbidden):
        call("skills-matrix", TRAINEE, **MATRIX)
    with pytest.raises(Forbidden):
        call("skills-matrices", OTHER, edit=True)
    with pytest.raises(Rejected):
        call("skills-matrix", **(MATRIX | {"employees": ["E-18", "E-18"]}))
    with pytest.raises(Rejected):
        call("skills-matrix", **(MATRIX | {"skills": [GAUGE | {"achieved": 4}]}))
    for forged in [
        {"supervisor_sid": OTHER},
        {"employees": ["MISSING"]},
        {"skills": [GAUGE | {"skill": "Different name"}]},
        {"skills": [GAUGE | {"skill_id": "UNKNOWN"}]},
        {"copied_from": {"matrix_id": "MISSING", "version": "1"}},
    ]:
        assert call("skills-matrix", **(MATRIX | forged)) == CHANGED
    enable("skills", members=[OTHER], supervisors=[TRAINEE])
    options = call("skills-matrices", TRAINEE, edit=True)[1]
    assert {p["sid"] for p in options["supervisors"]} == {TRAINEE, ADMIN.sid}
    assert {p["employee_id"] for p in options["people"]} == {"E-18", "E-19", "E-20"}
    assert {s["skill_id"] for s in options["choices"]} == {"GAUGE", "CARD"}
    body = MATRIX | dict(supervisor_sid=TRAINEE)
    key = str(uuid4())
    saved = call("skills-matrix", TRAINEE, command=key, **body)
    assert saved[0] == 200 and saved[1]["reference"] == "BAY-4"
    assert call("skills-matrix", TRAINEE, command=key, **body) == saved
    assert call("skills-matrix", TRAINEE, command=key, **(body | {"name": "Changed"}))[0] == 409
    assert _view(call)["selected"]["recorded_by"] == TRAINEE
    enable("skills", members=[OTHER])
    with pytest.raises(Forbidden):
        call("skills-matrix", TRAINEE, command=key, **body)
    with pytest.raises(Forbidden):
        call("skills-matrices", TRAINEE, matrix_id="BAY-4")
    assert not _view(call)["selected"]["supervisor_active"]
    assert call("skills-matrix", **(body | {"expected_version": "1"})) == CHANGED
    assert call("skills-matrix", **(MATRIX | {"expected_version": "1"}))[0] == 200
    assert call("skills-mine", TRAINEE)[1]["targets"] == []


def test_second_owner_tracks_current_supervision_without_changing_grants_or_losing_history(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    pair = MATRIX | {"second_supervisor_sid": TRAINEE}
    assert call("skills-matrix", **pair) == CHANGED
    enable("skills", supervisors=[TRAINEE])
    assert call("skills-matrix", **pair)[1]["revision"] == "1"
    current = _view(call)["selected"]
    assert current["second_supervisor_active"] and current["second_supervisor_name"]
    assert call("skills-matrices", TRAINEE)[1]["items"][0]["second_supervisor_active"]
    edit = MATRIX | {"expected_version": "1"}
    assert call("skills-matrix", **edit) == STALE
    enable("skills", members=[TRAINEE])
    with pytest.raises(Forbidden):
        call("skills-matrices", TRAINEE)
    assert not _view(call)["selected"]["second_supervisor_active"]
    assert call("skills-matrix", **(pair | {"expected_version": "1"})) == CHANGED
    assert call("skills-matrix", **(pair | {"expected_version": "1", "archived": True}))[0] == 200
    assert call("skills-matrix", **(pair | {"expected_version": "2", "restore": True})) == CHANGED
    assert (
        call("skills-matrix", **(MATRIX | {"expected_version": "2", "restore": True, "clear_second_supervisor": True}))[
            0
        ]
        == 200
    )
    assert "second_supervisor_sid" not in _view(call)["selected"]["definition"]
    assert _view(call, version="1")["selected"]["definition"]["second_supervisor_sid"] == TRAINEE


def test_matrix_adds_profiles_atomically_under_the_current_roster_and_matrix_version(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    entry = {
        "employee_id": "E-33",
        "employee": "Casey Sample",
        "station": "Bay 4",
        "shift": "Day",
        "details": {"clock_number": "0033", "tags": ["Day"]},
    }
    body = MATRIX | {"employees": ["E-18", "E-33"], "new_people": [entry]}
    with pytest.raises(Rejected):
        call("skills-matrix", **(body | {"new_people": [entry | {"account_sid": TRAINEE}]}))
    with pytest.raises(Forbidden):
        call("skills-matrix", TRAINEE, **body)
    assert call("skills-matrix", **(body | {"skills": [GAUGE | {"skill_id": "MISSING"}]})) == CHANGED
    assert "E-33" not in str(call("skills-roster")[1])
    assert call("skills-matrix", **MATRIX)[0] == 200
    assert call("skills-matrix", **body) == STALE
    assert "E-33" not in str(call("skills-roster")[1])
    edit = body | {"expected_version": "1"}
    assert call("skills-matrix", **(edit | {"new_people": [entry, entry | {"employee_id": "E-18"}]})) == STALE
    assert "E-33" not in str(call("skills-roster")[1])
    key = str(uuid4())
    saved = call("skills-matrix", command=key, **edit)
    assert saved[0] == 200 and call("skills-matrix", command=key, **edit) == saved
    (person,) = [p for p in call("skills-roster")[1]["people"] if p["employee_id"] == "E-33"]
    assert person["version"] == "1" and person["details"]["clock_number"] == "0033" and not person["account_sid"]
    assert "new_people" not in _view(call)["selected"]["definition"]
    assert _view(call)["selected"]["definition"]["employees"] == ["E-18", "E-33"]
    assert call("skills")[1]["items"] == [] and call("skills-queue")[1]["assignments"] == []


def test_sop_requirement_opens_an_approved_subject_before_any_target_and_disappears_after_revocation(lean):  # noqa: F811
    from pilot_tests.test_sop_sites import NORTH, SOUTH, configure

    call, enable = lean
    enroll(call, enable)
    enable("skills", supervisors=[OTHER])
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="North", tags=["Gauges"])
    configure(call, NORTH, SOUTH)
    subject = {"skill_id": "INS-10", "skill": "Check left hole", "procedure_id": "INS-10", "level": 3}
    body = MATRIX | {"skills": [subject], "supervisor_sid": OTHER}
    for invalid in ({"skill": "Made up"}, {"skill_id": "GAUGE"}, {"procedure_id": "MISSING"}):
        assert call("skills-matrix", OTHER, **(body | {"skills": [subject | invalid]}))[0] == 409
    key = str(uuid4())
    saved = call("skills-matrix", OTHER, command=key, **body)
    assert saved[0] == 200 and call("skills-matrix", OTHER, command=key, **body) == saved
    row = call("skills-matrices", OTHER, matrix_id="BAY-4")[1]
    assert not row["targets"] and row["choices"] == [{k: v for k, v in subject.items() if k != "level"}]
    assert call("skills-matrices", OTHER, dashboard=True)[1]["dashboard"][0]["skills"] == [subject]
    only = dict(training_items=True, item_kind="linked", search="INS-10")
    (item,) = call("skills-matrices", OTHER, **only)[1]["training_items"]
    assert item["active_targets"] == 0 and item["course_id"] is None and item["skill"] == subject["skill"]
    assert item["matrix_id"] == "BAY-4"
    assert (
        call(
            "skills-matrix", OTHER, **(body | {"expected_version": "1", "skills": [subject | {"procedure_id": None}]})
        )[0]
        == 409
    )
    configure(call, NORTH | {"supervisors": []}, SOUTH | {"supervisors": [OTHER]})
    assert not call("skills-matrices", OTHER, **only)[1]["training_items"]
    for fields in ({}, {"dashboard": True}, {"edit": True}, {"archived": True}):
        result = call("skills-matrices", OTHER, **fields)
        assert result[0] == 200 and "INS-10" not in str(result) and "BAY-4" not in str(result[1]["items"])
    for fields in ({}, {"version": "1"}, {"edit": True}):
        assert call("skills-matrices", OTHER, matrix_id="BAY-4", **fields)[0] == 409
    assert call("skills-matrix", OTHER, command=key, **body)[0] == 409
    assert (
        call("skills-plan", OTHER, course_id="BAY-4", revision="1", employees=body["employees"], matrix=REF)[0] == 409
    )
    assert _view(call)["selected"]["definition"]["skills"] == [subject]


def test_training_items_include_unassigned_approved_matrix_skills_until_archived_or_merged_with_a_target(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    enable("procedures", members=[OTHER])
    publish(call)
    subject = dict(skill_id="INS-10", skill="Check left hole", procedure_id="INS-10", level=3)
    initial = MATRIX | {"skills": [subject]}

    def catalog(**fields):
        result = call("skills-matrices", training_items=True, item_kind="linked", **fields)
        assert result[0] == 200 and not result[1]["targets"] and not result[1]["people"]
        return result[1]["training_items"]

    assert not catalog()
    assert call("skills-matrix", **initial)[0] == 200
    (item,) = catalog(search="left hole")
    assert item["skill_id"] == "INS-10" and item["active_targets"] == 0 and item["course_id"] is None
    assert item["matrix_id"] == "BAY-4"
    assert not catalog(search="not a match")
    assert call("skills-matrix", **(initial | {"expected_version": "1", "archived": True}))[0] == 200
    assert not catalog()
    assert call("skills-matrix", **(initial | {"expected_version": "2", "restore": True}))[0] == 200
    assert catalog()[0]["active_targets"] == 0
    assert call("skills-matrix", **(initial | dict(matrix_id="BAY-5", name="Other bench")))[0] == 200
    (shared,) = catalog()
    assert "matrix_id" not in shared
    target = {k: PEOPLE[0][k] for k in ("employee_id", "employee", "station", "shift")} | subject
    assert call("save-target", target=target, expected_version="0")[0] == 200
    (merged,) = catalog()
    assert merged["active_targets"] == 1 and merged["procedure_id"] == "INS-10"
    assert "matrix_id" not in merged
    assert len(call("skill-history", employee_id="E-18", skill_id="INS-10")[1]["events"]) == 1


def test_edit_copy_archive_preserve_history_and_only_ever_read_personal_evidence(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    assert call("skills-matrix", **MATRIX)[0] == 200
    assert call("skills-matrix", **MATRIX) == STALE
    assert call("skills-matrix", **COPY)[0] == 200
    assert _view(call)["targets"] == []
    assert call("skills")[1]["items"] == []
    assert call("skills-queue")[1]["assignments"] == []
    assert call("skills-matrices", search="FOUR")[1]["items"][0]["people_count"] == 2
    targets = [
        dict(employee_id=p["employee_id"], employee=p["employee"], station=p["station"], shift=p["shift"], **GAUGE)
        for p in PEOPLE[:2]
    ]
    for target in targets:
        assert call("save-target", target=target, expected_version="0")[0] == 200
    outside = targets[0] | {"skill_id": "CARD", "skill": "Find a job card"}
    assert call("save-target", target=outside, expected_version="0")[0] == 200
    assert call("save-target", target=outside | {"archived": True}, expected_version="1")[0] == 200
    card = dict(employee_id="E-18", skill_id="GAUGE")
    assessment = dict(assessed_on=TODAY.isoformat(), kind="observed", level=3, evidence="Checked the first clip")
    assert call("assess", **card, assessment=assessment, expected_version="1")[0] == 200
    history = call("skill-history", **card)[1]
    for key in ("BAY-4", "BAY-5"):
        data = _view(call, key)
        assert len(data["targets"]) == 1 and data["targets"][0]["level"] == 3
        assert data["targets"][0]["target"]["employee_id"] == "E-18"
        assert "E-19" not in str(data) and assessment["evidence"] not in str(data)
    edited = MATRIX | dict(expected_version="1", skills=[GAUGE | {"level": 4}])
    assert call("skills-matrix", **edited)[1]["revision"] == "2"
    assert call("skills-matrix", **edited) == STALE
    assert call("skills-matrix", **(COPY | {"matrix_id": "BAY-6"})) == CHANGED
    old = _view(call, version="1")
    assert old["selected"]["latest_version"] == "2" and not old["targets"]
    assert old["selected"]["definition"]["skills"][0]["level"] == 3
    assert _view(call)["targets"][0]["target"]["level"] == 3
    assert _view(call)["selected"]["definition"]["skills"][0]["level"] == 4
    saved_copy = _view(call, "BAY-5")["selected"]["definition"]
    assert saved_copy["copied_from"] == REF
    archived = edited | dict(expected_version="2", archived=True)
    assert call("skills-matrix", **(archived | {"name": "Hidden edit"})) == STALE
    assert call("skills-matrix", **archived)[1]["revision"] == "3"
    assert call("skills-matrix", **(MATRIX | {"expected_version": "3"})) == STALE
    assert _view(call)["targets"] == []
    assert [r["matrix_id"] for r in call("skills-matrices")[1]["items"]] == ["BAY-5"]
    assert [r["matrix_id"] for r in call("skills-matrices", archived=True)[1]["items"]] == ["BAY-4"]
    assert call("skill-history", **card)[1] == history
    assert call("save-target", target=targets[0] | {"archived": True}, expected_version="2")[0] == 200
    closed = _view(call, "BAY-5")["targets"]
    assert len(closed) == 1 and closed[0]["target"]["skill_id"] == "GAUGE"
    assert closed[0]["gaps"] == ["archived"] and closed[0]["level"] == 3
    assert call("skills-people", people=[PEOPLE[0] | dict(expected_version="1", archived=True)])[0] == 200
    assert not _view(call, "BAY-5")["targets"]
    assert call("skills-matrix", **(MATRIX | {"matrix_id": "NEW"})) == CHANGED
    retirement = {k: v for k, v in saved_copy.items() if k != "copied_from"}
    assert call("skills-matrix", **(retirement | dict(expected_version="1", archived=True)))[0] == 200
    assert _view(call, "BAY-5")["selected"]["definition"]["copied_from"] == REF


def test_matrix_only_people_share_reverification_checks_and_code_reuse_cannot_transfer_a_result(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    enable("procedures")
    publish(call)
    assert call("save-target", target=TARGET, expected_version="0")[0] == 200
    body = MATRIX | dict(employees=["E-18"], skills=[GAUGE | {"skill": "Gauge"}])
    assert call("skills-matrix", **body)[0] == 200
    assert _view(call)["targets"][0]["gaps"] == ["unassessed"]
    evidence = dict(
        level=3,
        assessed_on=TODAY.isoformat(),
        kind="observed",
        evidence="Checked fixture",
        procedure_id="INS-10",
        procedure_revision="1",
    )
    assert call("assess", employee_id="E-18", skill_id="GAUGE", expected_version="1", assessment=evidence)[0] == 200
    assert _view(call)["targets"][0]["gaps"] == []
    publish(call, "1", requires_reverification=True)
    assert _view(call)["targets"][0]["gaps"] == ["reverify"]
    assert call("save-target", target=TARGET | {"skill": "Different gauge"}, expected_version="2")[0] == 200
    assert _view(call)["choices"] == [] and _view(call)["targets"] == []
    assert call("skills-matrix", **(body | {"expected_version": "1"})) == CHANGED
