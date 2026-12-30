"""Workstation integration examples against the detached, signed Skills service."""

import base64
import json
from datetime import date, timedelta
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.native_integration import native_client
from pilot_tests.test_controlled_domain import sample_pdf
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_evidence import SIGNED
from pilot_tests.test_skills_groups import _photo
from pilot_tests.test_skills_matrix import MATRIX
from pilot_tests.test_skills_training import COURSE, GAUGE, TRAINEE, assign, enroll, review, submit
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_trusted_integrations import sample, save_once

_EXAMPLES = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder/src/service/integrations"
_PERSON = sample("profile")
_PAIR = dict(employee_id="DEMO-E7", skill_id="DEMO-SIZE")


def _fields(key):
    return json.loads((_EXAMPLES / "skillExamples.json").read_text(encoding="utf-8"))[key]["fields"]


def _save(call, key):
    return save_once(call, "skills-definition", str(uuid4()), "saved", "DEMO-SIZE", **_fields(key))


def _setup(call):
    assert _save(call, "item") == "1"
    assert _save(call, "edit") == "2"
    details = {k: v for k, v in _fields("person").items() if k not in ("expected_version", "employee_id")}
    person = _PERSON | dict(expected_version="0", details=details)
    assert call("skills-people", people=[person])[0] == 200
    return _PERSON | dict(skill_id="DEMO-SIZE", skill=_fields("edit")["skill"], level=3)


def _matrix(call, target, **extra):
    item = {field: target[field] for field in ("skill_id", "skill", "level")}
    body = MATRIX | dict(skills=[item], employees=[target["employee_id"]]) | extra
    status, result = call("skills-matrix", **body)
    assert status == 200, result


def _records(call, **filters):
    status, data = call("skills-register", **filters)
    assert status == 200, data
    return data


def test_define_an_independent_skill_before_assigning_anyone_and_use_it_in_a_matrix(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    with pytest.raises(Forbidden):
        call("skills-library", OPERATOR.sid)
    with pytest.raises(Forbidden):
        call("skills-register", OPERATOR.sid)
    target = _setup(call)
    library = call("skills-library", search="fixture", tag="fixture", site="ALL")[1]
    [item] = library["items"]
    assert library["total"] == 1 and item["revision"] == "2" and item["tags"] == ["Fixture"]
    assert item["skill"] == target["skill"]
    assert call("skills-library", search="fixtuer widhts")[1]["items"] == [item]
    assert not call("skills-library", search="DEMO-SIZ3")[1]["items"]
    assert call("skills-definition", **_fields("edit"))[0] == 409
    duplicate = _fields("item") | dict(skill_id="DEMO-OTHER", skill="compare  FIXTURE widths")
    assert call("skills-definition", **duplicate)[0] == 409
    assert (
        call("skills-matrices", training_items=True, search="fixture widths")[1]["training_items"][0]["active_targets"]
        == 0
    )
    _matrix(call, target)
    assert _records(call)["total"] == 0 and not call("skills-courses")[1]["catalog"]
    # No automatic change to a named matrix or to the spelling on its retained edition.
    rename = _fields("edit") | dict(expected_version="2", skill="Different subject")
    assert call("skills-definition", **rename)[0] == 409
    assert call("skills-definition", **(rename | dict(skill=target["skill"], tags=[])))[0] == 200
    assert call("skills-library", tag="Fixture")[1]["total"] == 0


def test_preview_level_and_next_visit_across_two_matrices_before_one_reviewed_save(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    target = _setup(call)
    _matrix(call, target)
    _matrix(call, target, matrix_id="BAY-5", name="Bay five")
    assert call("save-target", target=target, expected_version="0")[0] == 200
    today = date.today()
    tomorrow = (today + timedelta(days=1)).isoformat()
    renewal = (today + timedelta(days=21)).isoformat()
    expiry = (today + timedelta(days=28)).isoformat()
    plan = _fields("schedule") | dict(planned_on=tomorrow)
    initial = _records(call, level_below=1, overdue=False, limit=1)
    assert initial["total"] == 2 and initial["next_offset"] == 1
    [first] = initial["items"]
    [second] = _records(call, offset=1, limit=1)["items"]
    assert {first["matrix_id"], second["matrix_id"]} == {"BAY-4", "BAY-5"}
    assert _records(call, expiry_to=expiry)["total"] == 0
    preview = _records(call, validate_only=plan)
    assert preview["total"] == 2 and preview["preview"]["planned_on"] == tomorrow
    assert _records(call, plan_from=tomorrow)["total"] == 0
    assert (
        save_once(
            call,
            "skills-record",
            str(uuid4()),
            "saved",
            "DEMO-E7/DEMO-SIZE",
            change=plan,
            preview=preview["preview"]["digest"],
        )
        == "2"
    )
    change = _fields("observe") | dict(planned_on=renewal)
    change["observation"].update(assessed_on=today.isoformat(), expires_on=expiry)
    checked = _records(call, validate_only=change)
    assert len(checked["items"]) == 2 and checked["preview"]["level"] == 3
    assert all(r["level"] is None and r["planned_on"] == tomorrow for r in checked["items"])
    body = dict(change=change, preview=checked["preview"]["digest"])
    assert call("skills-record", **(body | dict(change=change | dict(planned_on=tomorrow))))[0] == 409
    assert _records(call, level_min=1)["total"] == 0
    assert save_once(call, "skills-record", str(uuid4()), "assessed", "DEMO-E7/DEMO-SIZE", **body) == "3"
    assert call("skills-record", **body)[0] == 409
    combined = dict(
        employee_id="DEMO-E7",
        skill_id="DEMO-SIZE",
        matrix="bay   five",
        level_min=3,
        level_below=4,
        expiry_from=expiry,
        expiry_to=expiry,
        plan_from=renewal,
        plan_to=renewal,
        overdue=False,
    )
    [row] = _records(call, **combined)["items"]
    assert row["level"] == 3 and row["matrix_id"] == "BAY-5" and row["expires_on"] == expiry
    assert row["trainer"] == change["observation"]["trainer"] and row["gaps"] == []
    assert _records(call, **(combined | dict(plan_to=tomorrow, plan_from=tomorrow)))["total"] == 0
    assert {r["level"] for r in _records(call)["items"]} == {3}
    events = call("skill-history", **_PAIR)[1]["events"]
    assert len(events) == 3 and sum(bool(e["assessment"]) for e in events) == 1


def test_plan_for_one_matrix_preserves_the_other_and_shares_the_grade_only(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    target = _setup(call)
    enable("skills", supervisors=[OPERATOR.sid])
    _matrix(call, target)
    _matrix(call, target, matrix_id="BAY-5", name="Bay five")
    today = date.today()
    first, second, third = [(today + timedelta(days=n)).isoformat() for n in (1, 2, 3)]
    assert call("save-target", target=target | dict(planned_on=first), expected_version="0")[0] == 200

    def check_dates(a, b):
        expected = {"BAY-4": a, "BAY-5": b}
        assert {r["matrix_id"]: r["planned_on"] for r in _records(call)["items"]} == expected
        for key, day in expected.items():
            [record] = call("skills-matrices", matrix_id=key)[1]["targets"]
            assert record.get("planned_on") == day

    change = _fields("observe") | dict(expected_version="1", planned_on=second, matrix_id="BAY-4")
    change["observation"].update(assessed_on=today.isoformat(), expires_on=third)
    preview = call("skills-register", OPERATOR.sid, validate_only=change)[1]["preview"]
    assert preview["matrix_id"] == "BAY-4" and preview["planned_on"] == second
    check_dates(first, first)
    key = str(uuid4())
    body = dict(change=change, preview=preview["digest"], command=key)
    assert call("skills-record", OPERATOR.sid, **(body | dict(change=change | {"matrix_id": "BAY-5"})))[0] == 409
    receipt = call("skills-record", OPERATOR.sid, **body)
    assert receipt[0] == 200 and receipt[1]["revision"] == "2"
    assert call("skills-record", OPERATOR.sid, **body) == receipt
    check_dates(second, first)
    assert _records(call, plan_from=second)["total"] == 1
    assert all(r["level"] == 3 and r["expires_on"] == third for r in _records(call)["items"])
    enable("skills")
    with pytest.raises(Forbidden):
        call("skills-record", OPERATOR.sid, **body)

    def update(version, **fields):
        edit = _PAIR | dict(expected_version=version) | fields
        digest = _records(call, validate_only=edit)["preview"]["digest"]
        assert call("skills-record", change=edit, preview=digest)[0] == 200

    update("2", matrix_id="BAY-5", planned_on=third)
    check_dates(second, third)
    update("3", matrix_id="BAY-4", clear_plan=True)
    check_dates(None, third)
    # Restoring the former shared default is a real change for both matrices.
    update("4", planned_on=first)
    check_dates(first, first)
    update("5", clear_plan=True)
    check_dates(None, None)
    update("6", matrix_id="BAY-4", planned_on=second)
    check_dates(second, None)
    update("7", clear_plan=True)
    check_dates(None, None)
    assert len(call("skill-history", **_PAIR)[1]["events"]) == 8


def test_unrelated_edits_keep_a_matrix_date_and_course_assignment_must_confirm_its_replacement(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    target = _setup(call)
    _matrix(call, target)
    assert call("save-target", target=target, expected_version="0")[0] == 200
    day = (date.today() + timedelta(days=3)).isoformat()
    edit = _fields("schedule") | dict(matrix_id="BAY-4", planned_on=day)
    digest = _records(call, validate_only=edit)["preview"]["digest"]
    assert call("skills-record", change=edit, preview=digest)[0] == 200
    assert call("save-target", expected_version="2", target=target | dict(due_on=day))[0] == 200
    assert _records(call)["items"][0]["planned_on"] == day
    item = dict(
        skill_id=target["skill_id"], skill=target["skill"], level=target["level"], check="self", material="Check width."
    )
    course = COURSE | dict(sections=[dict(title="Inspection", items=[item])])
    assert call("skills-course", course=course, expected_version="0")[0] == 200
    plan = dict(course_id=course["course_id"], revision="1", employees=[target["employee_id"]], targets_only=True)
    status, preview = call("skills-plan", **plan)
    assert status == 200 and not preview["problems"] and preview["targets"][0]["previous_planned_on"] == day
    assert call("skills-assign", **plan, preview=preview["preview"])[0] == 409
    assert _records(call)["items"][0]["planned_on"] == day
    assert call("skills-assign", **plan, preview=preview["preview"], replace_individual_plans=True)[0] == 200
    assert _records(call)["items"][0]["planned_on"] is None


def test_condition_changes_block_the_preview_and_signature_rules_apply_to_every_matrix(lean):  # noqa: F811
    call, enable = lean
    enable("skills")
    target = _setup(call)
    assert call("save-target", expected_version="0", target=target)[0] == 200
    change = _fields("observe") | dict(expected_version="1", planned_on=None)
    change["observation"]["assessed_on"] = date.today().isoformat()
    change["observation"]["expires_on"] = (date.today() + timedelta(days=10)).isoformat()
    pre = _records(call, validate_only=change)["preview"]["digest"]
    _matrix(call, target)
    assert call("skills-record", change=change, preview=pre)[0] == 409
    second = _records(call, validate_only=change)["preview"]["digest"]
    _matrix(call, target, matrix_id="BAY-5", name="Signature room", require_signatures=True)
    assert call("skills-register", validate_only=change)[0] == 409
    assert call("skills-record", change=change, preview=second)[0] == 409
    assert len(call("skill-history", **_PAIR)[1]["events"]) == 1
    assert call("skills-people", people=[_PERSON | dict(expected_version="1", archived=True)])[0] == 200
    assert _records(call)["total"] == 0


def test_course_policy_enforces_reopen_feedback_attention_and_signoff(lean):  # noqa: F811
    call, enable = lean
    lesson = GAUGE | dict(trainer_check=False)
    course = COURSE | dict(
        sections=[dict(title="Check the clip", items=[lesson])],
        manager_name=r"OFFICE\River",
        level_write_mode="manager_sign_off",
        retries=0,
        unlimited_retries=True,
        show_failures=False,
        reopen_before_retry=True,
        notify_manager_on_failure=True,
        reveal_answers_on_failure=True,
    )
    enroll(call, enable, course)
    assert call("skills-course", course=course | dict(manager_name="Unknown"), expected_version="1")[0] == 409
    code = assign(call)["E-18"]

    def learner():
        return call("skills-assignment", TRAINEE, code=code)[1]

    first = learner()
    assert "manager_name" not in first["course"] and "corrections" not in first["results"][0]
    assert submit(call, code, 1, skill="GAUGE", answers=[0])[0] == 200
    failed = learner()
    [result] = failed["results"]
    assert result["state"] == "open" and result["score"] is None and result["review_required"]
    assert result["corrections"] == [{"question": 1, "answer": "Inside"}]
    assert "correct" not in failed["course"]["sections"][0]["items"][0]["questions"][0]
    assert "fail" not in {e["action"] for e in failed["events"]}
    assert [r["code"] for r in call("skills-queue")[1]["assignments"] if r.get("failure_notice")] == [code]
    assert submit(call, code, 2, skill="GAUGE", answers=[1])[0] == 409
    assert submit(call, code, 2, skill="GAUGE", answers=[0], reviewed_attempt=1)[0] == 200
    assert submit(call, code, 3, skill="GAUGE", answers=[1], reviewed_attempt=1)[0] == 409
    assert submit(call, code, 3, skill="GAUGE", answers=[1], reviewed_attempt=2)[0] == 200
    [passed] = learner()["results"]
    assert passed["state"] == "waiting" and "corrections" not in passed
    assert not any(r.get("failure_notice") for r in call("skills-queue")[1]["assignments"])
    assert review(call, code, 4)[0] == 200
    assert learner()["results"][0]["state"] == "done"


def test_lock_on_first_failure_stops_even_an_unlimited_course_until_trainer_reopens(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable, COURSE | dict(lock_on_failure=True, unlimited_retries=True))
    code = assign(call)["E-18"]
    assert submit(call, code, 1, skill="GAUGE", answers=[0])[0] == 200
    locked = call("skills-assignment", TRAINEE, code=code)[1]["results"][1]
    assert locked["state"] == "locked" and "corrections" not in locked
    assert submit(call, code, 2, skill="GAUGE", answers=[1])[0] == 409
    assert review(call, code, 2, action="retry")[0] == 200
    assert submit(call, code, 3, skill="GAUGE", answers=[1])[0] == 200


def test_native_reviewed_profile_and_scoped_evidence_with_two_lost_replies(
    lean,  # noqa: F811
    operations,  # noqa: F811
    admitted,  # noqa: F811
    signing_key,  # noqa: F811
):
    call, enable = lean
    enable("skills")
    target = _setup(call)
    _matrix(call, target)
    _matrix(call, target, matrix_id="BAY-5", name="Bay five")
    assert call("save-target", target=target, expected_version="0")[0] == 200
    today = date.today()
    original = dict(
        assessed_on=today.isoformat(), kind="observed", level=1, evidence="Checked the fixture.", signatures=SIGNED
    )
    assert call("assess", **_PAIR, expected_version="1", assessment=original)[0] == 200
    signed = call("skill-history", **_PAIR)[1]["events"][0]
    enable("skills", supervisors=[TRAINEE])
    photo = _photo("teal")
    certificate = dict(media_type="application/pdf", data=base64.b64encode(sample_pdf()).decode("ascii"))
    with native_client(operations, admitted, signing_key, sid=TRAINEE) as client:
        person = _fields("person") | dict(photo=photo)
        check = client.prepare(dict(action="amend_person", fields=person))
        assert check["before"]["has_photo"] is False
        assert client.submit()["revision"] == "2"
        read = dict(op="people", filter=dict(employee_id=target["employee_id"]))
        roster = client.ask(read)
        assert roster["items"][0]["has_photo"] and photo["data"] not in str(roster)
        assert call("skills-file", employee_id=target["employee_id"], version="2")[1]["photo"] == photo
        change = _fields("observe") | dict(matrix_id="BAY-4", planned_on=(today + timedelta(days=2)).isoformat())
        change["observation"].update(
            assessed_on=today.isoformat(),
            expires_on=(today + timedelta(days=5)).isoformat(),
            notes="Check again next week",
            activity_details="Inspection",
            original=photo,
            certificate=certificate,
        )
        preview = client.prepare(dict(action="record_training", fields=change))
        assert preview["before"]["preview"]["matrix_id"] == "BAY-4"
        assert {r["matrix_id"] for r in preview["before"]["items"]} == {"BAY-4", "BAY-5"}
        assert all(r["has_signatures"] for r in preview["before"]["items"])
        assert len(call("skill-history", **_PAIR)[1]["events"]) == 2
        assert "error" in client.submit(lose_reply="/lean/skills-upload")
        assert len(call("skill-history", **_PAIR)[1]["events"]) == 2
        assert client.submit(lose_reply=True) == {"error": "Unconfirmed"}
        assert client.submit() == dict(outcome="assessed", reference="DEMO-E7/DEMO-SIZE", revision="3")
        records = client.ask(dict(op="training_records", filter=_PAIR))
        assert {r["matrix_id"]: r["planned_on"] for r in records["items"]} == {
            "BAY-4": change["planned_on"],
            "BAY-5": None,
        }
        assert all(r["has_certificate"] and r["has_photo"] and r["level"] == 3 for r in records["items"])
        assert all(r["notes"] == "Check again next week" for r in records["items"])
        assert certificate["data"] not in str(records) and photo["data"] not in str(records)
        enable("skills")
        assert client.submit() == {"error": "Denied"}
        assert client.ask(read) == {"error": "Denied"}
    events = call("skill-history", **_PAIR)[1]["events"]
    assert len(events) == 3 and events[1] == signed
    assert events[0]["assessment"]["kind"] == "certificate" and not events[0].get("has_signatures")
    assert call("skills-file", **_PAIR, version="3")[1]["data_base64"] == certificate["data"]
    # Omission preserves a note, but a deliberate clear removes the associated activity.
    next_change = _fields("observe") | dict(expected_version="3", planned_on=None)
    next_change["observation"].update(assessed_on=today.isoformat(), expires_on=None, clear_activity=True)
    preview = _records(call, validate_only=next_change)["preview"]["digest"]
    assert call("skills-record", change=next_change, preview=preview)[0] == 200
    assert all(r["notes"] == "Check again next week" and not r.get("activity_details") for r in _records(call)["items"])


def test_native_course_policy_revision_preserves_quizzes_and_omitted_rules(
    lean,  # noqa: F811
    operations,  # noqa: F811
    admitted,  # noqa: F811
    signing_key,  # noqa: F811
):
    call, enable = lean
    enable("skills")
    course = COURSE | dict(require_photo=True, reveal_answers_on_failure=True, lock_on_failure=True)
    with native_client(operations, admitted, signing_key) as client:
        assert call("skills-course", course=course, expected_version="0")[0] == 200
        fields = {k: course[k] for k in ("course_id", "title", "description", "minutes")}
        policy = dict(
            level_write_mode="manager_sign_off",
            manager_name=r"OFFICE\River",
            trainee_photo=True,
            retries=2,
            require_signature=False,
            show_failures=False,
            reopen_before_retry=True,
            notify_manager_on_failure=True,
        )
        request = dict(action="revise_course", fields=dict(**fields, expected_version="1", policy=policy))
        review_page = client.prepare(request)
        assert review_page["before"]["course"]["retries"] == 1 and "correct" not in str(review_page["before"])
        assert client.submit(lose_reply=True) == {"error": "Unconfirmed"}
        assert client.submit()["revision"] == "2"
        saved = call("skills-courses", course_id=course["course_id"])[1]["selected"]["course"]
        assert all(saved[k] == v for k, v in policy.items())
        assert saved["lock_on_failure"] and saved["reveal_answers_on_failure"] and saved["require_photo"]
        assert saved["sections"][1]["items"][0]["questions"] == GAUGE["questions"]
        assert "error" in client.prepare(request)


def test_course_register_intersects_the_linked_procedure_and_dates_are_opt_in(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call)
    lesson = GAUGE | dict(procedure_id="INS-10", procedure_revision="1")
    enroll(call, enable, COURSE | dict(sections=[dict(title="Check the clip", items=[lesson])]))
    assign(call)
    for path, collection in (("skills-roster", "people"), ("skills-courses", "catalog")):
        normal = call(path)[1][collection]
        dated = call(path, include_dates=True)[1][collection]
        assert len(normal) == len(dated) > 0
        assert all("created_at" not in row and "updated_at" not in row for row in normal)
        assert all(row["created_at"] <= row["updated_at"] and row["created_at"].endswith("+00:00") for row in dated)
    match = dict(employee="Julse Vale", skill="chekc spacing", course_id="BAY-4", procedure_id="INS-10")
    [record] = _records(call, **match)["items"]
    assert record["employee_id"] == "E-18" and record["skill_id"] == "GAUGE"
    assert record["current_revision"] == "1" and record["courses"] == ["BAY-4"]
    assert record["level"] is None and not record["trainer"] and "unassessed" in record["gaps"]
    for field in ("course_id", "procedure_id", "employee", "skill"):
        assert not _records(call, **(match | {field: "INCORRECT"}))["total"]
