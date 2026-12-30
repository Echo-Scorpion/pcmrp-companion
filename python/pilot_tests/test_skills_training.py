"""Signed Skills calls against a disposable PostgreSQL service. All trainees are synthetic."""

from datetime import date, timedelta
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

TODAY = date.today()
DUE = (TODAY + timedelta(days=7)).isoformat()
TRAINEE = OPERATOR.sid
PEOPLE = [
    dict(employee_id=code, employee=name, shift="Day", station="Bay 4", account_sid=sid, expected_version="0")
    for code, name, sid in (
        ("E-18", "Jules Vale", TRAINEE),
        ("E-19", "Robin Lake", OTHER),
        ("E-20", "Guest welder", None),
    )
]
READ = dict(
    skill_id="CARD", skill="Find a job card", material="Match the card number to the job.", level=1, check="self"
)
GAUGE = dict(
    skill_id="GAUGE",
    skill="Check spacing",
    material="Measure between the inside faces and write the reading.",
    level=3,
    check="quiz",
    trainer_check=True,
    renew_days=30,
    questions=[dict(prompt="Where do you measure?", choices=["Outside", "Inside"], correct=1)],
)
COURSE = dict(
    course_id="BAY-4",
    title="Start a shift at Bay 4",
    description="Find your card and check clip spacing.",
    minutes=20,
    retries=1,
    require_signature=True,
    sections=[dict(title="Get ready", items=[READ]), dict(title="Inspect the clip", items=[GAUGE])],
)
SIGN = {"name": "Jules Vale"}
TRAINER = {"name": "River"}
PLAN = dict(course_id="BAY-4", revision="1", employees=["E-18", "E-19"], due_on=DUE)


def enroll(call, enable, course=COURSE):
    enable("skills", members=[OTHER])
    assert call("skills-people", people=PEOPLE)[0] == 200
    assert call("skills-course", expected_version="0", course=course)[0] == 200


def assign(call, plan=PLAN):
    status, preview = call("skills-plan", **plan)
    assert status == 200 and not preview["problems"], preview
    fields = dict(**plan, preview=preview["preview"])
    key = str(uuid4())
    saved = call("skills-assign", command=key, **fields)
    assert saved[0] == 200, saved
    assert call("skills-assign", command=key, **fields) == saved
    queue = call("skills-queue")[1]
    return {row["employee_id"]: row["code"] for row in queue["assignments"]}


def submit(call, code, version, skill="CARD", **details):
    return call(
        "skills-submit",
        TRAINEE,
        code=code,
        skill_id=skill,
        expected_version=str(version),
        confirmed=True,
        signature=SIGN,
        **details,
    )


def review(call, code, version, action="approve", **details):
    return call(
        "skills-check",
        code=code,
        skill_id="GAUGE",
        expected_version=str(version),
        action=action,
        signature=TRAINER,
        note="Measured the inside faces on the sample clip.",
        **details,
    )


def test_two_trainees_have_private_queues_and_only_approved_work_changes_the_matrix(lean):  # noqa: F811
    call, enable = lean
    with pytest.raises(Forbidden):
        call("skills-mine", TRAINEE)
    enroll(call, enable)
    codes = assign(call)
    code = codes["E-18"]
    assert len(set(codes.values())) == 2
    mine = call("skills-mine", TRAINEE)[1]
    assert [row["code"] for row in mine["assignments"]] == [code]
    assert len(mine["targets"]) == 2
    own = call("skills-assignment", TRAINEE, code=code)[1]
    for data in (mine, own):
        for private in ("correct", "Robin Lake", "E-19", OTHER, "Guest welder", codes["E-19"]):
            assert private not in str(data)
    with pytest.raises(Rejected):
        call("skills-mine", TRAINEE, employee_id="E-19")
    for route in ("skills-roster", "skills-courses", "skills-queue", "skills-report", "skills"):
        with pytest.raises(Forbidden):
            call(route, TRAINEE)
    with pytest.raises(Forbidden):
        call("skills-assignment", TRAINEE, code=code, review=True)
    assert call("skills-assignment", OTHER, code=code) == (409, {"error": "lean_missing"})
    assert submit(call, codes["E-19"], 1) == (409, {"error": "lean_missing"})
    assert submit(call, code, 1)[0] == 200
    assert submit(call, code, 1)[0] == 409
    assert submit(call, code, 2, "GAUGE", answers=[0])[0] == 200
    assert submit(call, code, 3, "GAUGE", answers=[1])[0] == 200
    before = call("skills-mine", TRAINEE)[1]
    assert before["assignments"][0]["done"] == 1 and before["assignments"][0]["waiting"] == 1
    assert {t["target"]["skill_id"]: t["level"] for t in before["targets"]} == {"CARD": 1, "GAUGE": None}
    with pytest.raises(Forbidden):
        call(
            "skills-check",
            TRAINEE,
            code=code,
            skill_id="GAUGE",
            expected_version="4",
            action="approve",
            signature=SIGN,
            note="Not a trainer",
        )
    assert review(call, code, 4)[0] == 200
    assert review(call, code, 4)[0] == 409
    assert call("skills-mine", TRAINEE)[1]["assignments"][0]["done"] == 2
    record = call("skill-history", employee_id="E-18", skill_id="GAUGE")[1]["events"]
    assert record[0]["recorded_by"] == ADMIN.sid
    assert record[0]["assessment"]["expires_on"] == (TODAY + timedelta(days=30)).isoformat()
    assert code in record[0]["assessment"]["evidence"]
    assert record[0]["assessment"]["level"] == 3 and len(record) == 2
    assert call("skills-mine", OTHER)[1]["assignments"][0]["done"] == 0
    detail = call("skills-assignment", code=code, review=True)[1]
    assert detail["course"]["sections"][1]["items"][0]["questions"][0]["correct"] == 1
    assert [event["action"] for event in detail["events"]] == ["approve", "pass", "fail", "pass", "assign"]
    assert detail["events"][0]["signature"] == {"name": "River", "ink": []}
    assert detail["events"][1]["signature"]["name"] == "Jules Vale"
    assert "River" not in str(call("skills-assignment", TRAINEE, code=code)[1])
    report = call("skills-report", employee_id="E-18")[1]
    assert len(report["targets"]) == 2 and len(report["history"]) == 4
    assert len(report["assignments"]) == 1
    assert all(row["target"]["employee_id"] == "E-18" for row in report["history"])
    assert len(call("skills-report", skill_id="GAUGE")[1]["targets"]) == 2


def test_retries_returns_and_renewal_keep_the_original_course_and_decisions(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    plan = PLAN | dict(employees=["E-18"])
    code = assign(call, plan)["E-18"]
    assert submit(call, code, 1, "GAUGE", answers=[0])[0] == 200
    assert submit(call, code, 2, "GAUGE", answers=[0])[0] == 200
    assert submit(call, code, 3, "GAUGE", answers=[1]) == (409, {"error": "skills_locked"})
    assert review(call, code, 3)[0] == 409
    assert review(call, code, 3, "retry")[0] == 200
    assert submit(call, code, 4, "GAUGE", answers=[1])[0] == 200
    assert review(call, code, 5, "return")[0] == 200
    assert submit(call, code, 6, "GAUGE", answers=[1])[0] == 200
    assert review(call, code, 7)[0] == 200
    assert submit(call, code, 8)[0] == 200
    revised = COURSE | {"title": "Bay 4 · second edition"}
    assert call("skills-course", course=revised, expected_version="1")[0] == 200
    assert call("skills-assignment", TRAINEE, code=code)[1]["course"]["title"] == COURSE["title"]
    assign(call, plan | {"revision": "2"})
    all_rows = call("skills-mine", TRAINEE)[1]["assignments"]
    assert sorted(a["done"] for a in all_rows) == [0, 2]
    assert {a["revision"] for a in all_rows} == {"1", "2"}
    assert all(not row["gaps"] for row in call("skills-mine", TRAINEE)[1]["targets"])


def test_account_links_are_explicit_archivable_and_never_delegate_to_a_code(lean):  # noqa: F811
    call, enable = lean
    enable("skills", members=[OTHER])
    assert not call("skills-mine", TRAINEE)[1]["linked"]
    with pytest.raises(Forbidden):
        call("skills-people", TRAINEE, people=PEOPLE)
    enroll(call, enable)
    code = assign(call)["E-18"]
    row = PEOPLE[0] | {"expected_version": "1", "archived": True}
    assert call("skills-people", people=[row])[0] == 200
    assert not call("skills-mine", TRAINEE)[1]["linked"]
    with pytest.raises(Forbidden):
        submit(call, code, 1)
    assert call("skills-assignment", TRAINEE, code=code)[0] == 409
    assert len(call("skills", archived=True)[1]["items"]) == 2
    assert len(call("skills")[1]["items"]) == 2
    assert call("skills-report", employee_id="E-18")[1]["targets"][0]["gaps"] == ["archived"]
    restored = PEOPLE[0] | {"expected_version": "2"}
    assert call("skills-people", people=[restored | {"account_sid": OTHER}]) == (409, {"error": "skills_link"})
    assert call("skills-people", people=[restored])[0] == 200
    assert len(call("skills-mine", TRAINEE)[1]["targets"]) == 2
    assert call("skills-people", people=[restored | {"expected_version": "3", "account_sid": None}])[0] == 200
    assert not call("skills-mine", TRAINEE)[1]["linked"]
    assert call("skills-people", people=[PEOPLE[2] | {"expected_version": "1", "account_sid": TRAINEE}])[0] == 409
    enable("skills", off=True)
    with pytest.raises(Forbidden):
        call("skills-roster")
    with pytest.raises(Forbidden):
        call("skills-mine", TRAINEE)


def test_preview_staleness_record_only_targets_and_scoped_qr_slips(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    preview = call("skills-plan", **PLAN)[1]
    assert len(preview["targets"]) == 4 and not preview["problems"]
    assert call("skills-people", people=[PEOPLE[1] | {"expected_version": "1", "station": "Bay 5"}])[0] == 200
    assert call("skills-assign", preview=preview["preview"], **PLAN) == (409, {"error": "skills_preview"})
    assert not call("skills")[1]["items"]
    mixed = PLAN | {"employees": ["E-18", "E-20"]}
    invalid = call("skills-plan", **mixed)[1]
    assert invalid["problems"]
    assert call("skills-assign", preview=invalid["preview"], **mixed)[0] == 409
    assert not call("skills")[1]["items"]
    plan = PLAN | {"employees": ["E-20"], "targets_only": True}
    preview = call("skills-plan", **plan)[1]
    assert not preview["problems"]
    assert call("skills-assign", preview=preview["preview"], **plan)[0] == 200
    assert len(call("skills")[1]["items"]) == 2
    assert not call("skills-queue")[1]["assignments"]
    codes = assign(call)
    assert len(call("skills-queue", station="Bay 5")[1]["assignments"]) == 1
    assert call("skills-plan", **PLAN)[1]["problems"]
    with pytest.raises(Forbidden):
        call("skills-slips", TRAINEE, codes=list(codes.values()))
    slips = call("skills-slips", codes=list(codes.values()))[1]["slips"]
    from book_builder.service.lean_values import scan_grid

    assert len(slips) == 2 and slips[0]["qr"] != slips[1]["qr"]
    assert all(slip["qr"] == list(scan_grid("TR/" + slip["assignment"]["code"])) for slip in slips)
    assert call("skills-slips", codes=["FFFFFFFFFFFF"])[0] == 409


def test_followup_reschedule_cancel_and_reverification_are_durable(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call)
    item = GAUGE | {"procedure_id": "INS-10", "procedure_revision": "1"}
    linked = COURSE | {"sections": [dict(title="Check the clip", items=[item])]}
    enroll(call, enable, linked)
    codes = assign(call)
    code = codes["E-18"]
    later = (TODAY + timedelta(days=9)).isoformat()
    assert (
        call(
            "skills-check",
            code=code,
            expected_version="1",
            action="reschedule",
            due_on=later,
            signature=TRAINER,
            note="Shift change",
        )[0]
        == 200
    )
    mine = call("skills-mine", TRAINEE)[1]
    assert mine["targets"][0]["target"]["due_on"] == mine["assignments"][0]["due_on"] == later
    enable("procedures", off=True)
    assert "GAUGE" in call("skills-assignment", TRAINEE, code=code)[1]["blocked"]
    with pytest.raises(Forbidden):
        submit(call, code, 2, "GAUGE", answers=[1])
    enable("procedures", members=[OTHER])
    assert submit(call, code, 2, "GAUGE", answers=[1])[0] == 200
    publish(call, "1", requires_reverification=False)
    assert review(call, code, 3)[0] == 200
    assert call("skills-mine", TRAINEE)[1]["targets"][0]["assessed_revision"] == "1"
    other = codes["E-19"]
    assert (
        call(
            "skills-submit",
            OTHER,
            code=other,
            expected_version="1",
            skill_id="GAUGE",
            confirmed=True,
            answers=[1],
            signature={"name": "Robin Lake"},
        )[0]
        == 200
    )
    publish(call, "2", requires_reverification=True)
    publish(call, "3", requires_reverification=False)
    assert call("skills-mine", TRAINEE)[1]["targets"][0]["gaps"] == ["reverify"]
    assert review(call, other, 2) == (409, {"error": "skills_changed"})
    assert call("skills-plan", **PLAN) == (409, {"error": "skills_revision"})
    assert (
        call(
            "skills-check",
            code=other,
            expected_version="2",
            action="cancel",
            signature=TRAINER,
            note="Use the updated instruction instead.",
        )[0]
        == 200
    )
    assert call("skills-mine", OTHER)[1]["assignments"][0]["cancelled"]
    assert call("skills-slips", codes=[other])[0] == 409
    assert call("skills-report", procedure_id="INS-10")[1]["assignments"][0]["course_id"] == "BAY-4"
    assert not call("skills-report", procedure_id="OTHER")[1]["assignments"]
    assert not call("skills-report", procedure_id="OTHER")[1]["history"]


def linked_course(revision):
    item = READ | {"procedure_id": "INS-10", "procedure_revision": str(revision)}
    return COURSE | {"sections": [dict(title="Check the clip", items=[item])]}


def replacement_plan(codes):
    previous = [
        dict(employee_id=key, code=codes[key], expected_version="2" if key == "E-18" else "1")
        for key in PLAN["employees"]
    ]
    replacement = dict(previous=previous, note="Train on the new guard and stop mark.", signature=TRAINER)
    return PLAN | {"revision": "2", "replacement": replacement}


def test_reviewed_replacement_keeps_completed_work_and_signs_open_cancellation_once(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call)
    enroll(call, enable, linked_course(1))
    codes = assign(call)
    assert submit(call, codes["E-18"], 1)[0] == 200
    publish(call, "1", requires_reverification=True)
    publish(call, "2", requires_reverification=False)
    query = dict(course_id="BAY-4", impact_revision="1")
    status, before = call("skills-queue", **query)
    assert status == 200
    assert {item["code"] for item in before["impact"]} == set(codes.values())
    assert all(row["problems"] for row in before["impact"])
    assert before["impact"][0]["changes"] == [
        dict(skill_id="CARD", procedure_id="INS-10", previous_revision="1", required_since="2", current_revision="3")
    ]
    assert call("skills-course", expected_version="1", course=linked_course(3))[0] == 200
    assert call("skills-queue", **query)[0] == 409
    query["impact_revision"] = "2"
    assert not any(item["problems"] for item in call("skills-queue", **query)[1]["impact"])
    with pytest.raises(Forbidden):
        call("skills-queue", TRAINEE, **query)
    plan = replacement_plan(codes)
    status, preview = call("skills-plan", **plan)
    assert status == 200 and not preview["problems"]
    request = plan | {"preview": preview["preview"], "command": str(uuid4())}
    result = call("skills-assign", **request)
    assert result[0] == 200 and call("skills-assign", **request) == result
    new_codes = result[1]["reference"].split(",")
    assert len(set(new_codes)) == 2 and set(new_codes).isdisjoint(codes.values())
    assert call("skills-queue", **query)[1]["impact"] == []
    assert len(call("skills-queue")[1]["assignments"]) == 4
    completed = call("skills-assignment", TRAINEE, code=codes["E-18"])[1]
    assert not completed["assignment"]["cancelled"] and completed["assignment"]["done"] == 1
    assert completed["assignment"]["version"] == "2"
    assert call("skills-mine", TRAINEE)[1]["targets"][0]["assessed_revision"] == "1"
    cancelled = call("skills-assignment", code=codes["E-19"], review=True)[1]
    assert cancelled["assignment"]["cancelled"] and cancelled["events"][0]["action"] == "cancel"
    assert new_codes[1] in cancelled["events"][0]["note"] and cancelled["events"][0]["signature"]["name"] == "River"
    for employee, code in zip(PLAN["employees"], new_codes, strict=True):
        issued = call("skills-assignment", code=code, review=True)[1]
        assert issued["assignment"]["employee_id"] == employee and issued["assignment"]["revision"] == "2"
        assert issued["assignment"]["done"] == 0 and codes[employee] in issued["events"][0]["note"]


def test_reviewed_replacement_rejects_tampering_or_one_changed_learner_without_partial_writes(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    codes = assign(call)
    assert submit(call, codes["E-18"], 1)[0] == 200
    assert call("skills-course", expected_version="1", course=COURSE | {"minutes": 25})[0] == 200
    plan = replacement_plan(codes)
    query = dict(course_id="BAY-4", impact_revision="2")
    impact = call("skills-queue", **query)[1]["impact"]
    assert len(impact) == 2 and not any(row["changes"] for row in impact)
    with pytest.raises(Rejected):
        call("skills-plan", **plan, targets_only=True)
    with pytest.raises(Rejected):
        call("skills-plan", **(plan | {"employees": ["E-19"]}))
    with pytest.raises(Rejected):
        call("skills-queue", **query, station="Bay 4")
    swapped = replacement_plan({"E-18": codes["E-19"], "E-19": codes["E-18"]})
    assert call("skills-plan", **swapped) == (409, {"error": "skills_preview"})
    status, preview = call("skills-plan", **plan)
    assert status == 200 and not preview["problems"]
    changed = plan | {"replacement": plan["replacement"] | {"note": "A different reason."}}
    assert call("skills-assign", **changed, preview=preview["preview"]) == (409, {"error": "skills_preview"})
    assert submit(call, codes["E-18"], 2, "GAUGE", answers=[1])[0] == 200
    assert call("skills-assign", **plan, preview=preview["preview"]) == (409, {"error": "skills_preview"})
    current = call("skills-queue")[1]["assignments"]
    assert len(current) == 2 and not any(row["cancelled"] for row in current)
    assert [a["version"] for a in current if a["employee_id"] == "E-19"] == ["1"]
    # Issue just the selected learner. The other's pending trainer review is untouched.
    subset = plan | {
        "employees": ["E-19"],
        "replacement": plan["replacement"] | {"previous": plan["replacement"]["previous"][1:]},
    }
    preview = call("skills-plan", **subset)[1]
    assert call("skills-assign", **subset, preview=preview["preview"])[0] == 200
    assert [r["code"] for r in call("skills-queue", **query)[1]["impact"]] == [codes["E-18"]]
    assert call("skills-assignment", code=codes["E-18"], review=True)[1]["assignment"]["waiting"] == 1


def test_linked_reading_grants_block_attempts_assignment_and_replay_but_retain_earned_evidence(lean):  # noqa: F811
    from pilot_tests.test_sop_access import proposal

    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call, tags=["Metrology"])
    enroll(call, enable, linked_course(1))
    preview = call("skills-plan", **PLAN)[1]
    request = PLAN | {"preview": preview["preview"], "command": str(uuid4())}
    status, saved = call("skills-assign", **request)
    assert status == 200
    first, second = saved["reference"].split(",")
    key = str(uuid4())
    assert submit(call, first, 1, command=key)[0] == 200
    assert call("sop-set-access", **proposal(call))[0] == 200
    assert submit(call, first, 1, command=key) == (409, {"error": "lean_missing"})
    assert call("skills-assign", **request) == (409, {"error": "skills_preview"})
    assert "CARD" in call("skills-assignment", OTHER, code=second)[1]["blocked"]
    assert call(
        "skills-submit", OTHER, code=second, skill_id="CARD", expected_version="1", confirmed=True, signature=SIGN
    ) == (409, {"error": "lean_missing"})
    assert call("skills-mine", TRAINEE)[1]["targets"][0]["assessed_revision"] == "1"
    assert call("skills-course", expected_version="1", course=linked_course(1))[0] == 200
    plan = replacement_plan({"E-18": first, "E-19": second})
    assert any("access" in line for line in call("skills-plan", **plan)[1]["problems"])
    assert call("sop-set-access", **proposal(call, {"groups": []}))[0] == 200
    assert call("skills-assign", **request) == (200, saved)
    assert not call("skills-assignment", OTHER, code=second)[1]["blocked"]


def test_replacement_failure_after_first_issue_rolls_back_targets_and_cancellations(lean, monkeypatch):  # noqa: F811
    from book_builder.service import skills_courses
    from book_builder.service.lean_values import LeanConflict

    call, enable = lean
    enroll(call, enable)
    codes = assign(call)
    assert submit(call, codes["E-18"], 1)[0] == 200
    assert call("skills-course", expected_version="1", course=COURSE | {"minutes": 25})[0] == 200
    plan = replacement_plan(codes)
    before = call("skills-report")[1]
    request = plan | {"preview": call("skills-plan", **plan)[1]["preview"], "command": str(uuid4())}
    actions = []
    append = skills_courses.append_event

    def interrupt(db, actor, code, version, progress, action, **kwargs):
        append(db, actor, code, version, progress, action, **kwargs)
        actions.append(action)
        if action == "assign":
            raise LeanConflict("skills_preview")

    with monkeypatch.context() as patched:
        patched.setattr(skills_courses, "append_event", interrupt)
        assert call("skills-assign", **request) == (409, {"error": "skills_preview"})
    assert actions == ["cancel", "assign"]
    assert call("skills-report")[1] == before
    assert call("skills-assign", **request)[0] == 200
    assert len(call("skills-queue")[1]["assignments"]) == 4


def test_trainer_cannot_approve_a_linked_result_while_learner_lacks_reading_permission(lean):  # noqa: F811
    from pilot_tests.test_sop_access import proposal

    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call, tags=["Metrology"])
    item = GAUGE | {"procedure_id": "INS-10", "procedure_revision": "1"}
    enroll(call, enable, COURSE | {"sections": [dict(title="Check the clip", items=[item])]})
    code = assign(call)["E-18"]
    assert submit(call, code, 1, "GAUGE", answers=[1])[0] == 200
    assert call("sop-set-access", **proposal(call))[0] == 200
    assert "GAUGE" in call("skills-assignment", code=code, review=True)[1]["blocked"]
    assert review(call, code, 2) == (409, {"error": "lean_missing"})
    assert not call("skills-mine", TRAINEE)[1]["targets"][0]["assessed_revision"]
    assert call("sop-set-access", **proposal(call, {"groups": []}))[0] == 200
    assert review(call, code, 2)[0] == 200


def test_a_supervisor_cannot_verify_their_own_training_or_use_a_stale_quiz(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    code = assign(call)["E-18"]
    enable("skills", members=[OTHER], supervisors=[TRAINEE])
    assert submit(call, code, 1, "GAUGE", answers=[1])[0] == 200
    assert call(
        "skills-check",
        TRAINEE,
        code=code,
        expected_version="2",
        skill_id="GAUGE",
        action="approve",
        note="Self approval",
        signature=SIGN,
    ) == (409, {"error": "skills_self"})
    target = call("skills", search="GAUGE")[1]["items"][0]["target"]
    assert call("save-target", expected_version="1", target=target | {"level": 4})[0] == 200
    assert review(call, code, 2) == (409, {"error": "skills_changed"})
    assert not call("skills-mine", TRAINEE)[1]["assignments"][0]["done"]
    assert call("skills-mine", TRAINEE)[1]["targets"][1]["level"] is None


def _practice_picture():
    from base64 import b64encode
    from io import BytesIO

    from PIL import Image

    clip = BytesIO()
    Image.new("RGB", (3, 2), "navy").save(clip, format="PNG")
    return {"data": b64encode(clip.getvalue()).decode(), "alt": "Fixture A", "mime": "image/png"}


def test_trainee_photo_can_be_required_without_a_signature_and_follows_the_original_course(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable, COURSE | {"require_photo": True, "trainee_photo": True, "require_signature": False})
    code = assign(call)["E-18"]
    assert call("skills-course", expected_version="1", course=COURSE)[0] == 200
    fields = dict(code=code, skill_id="CARD", expected_version="1", confirmed=True)
    assert call("skills-submit", TRAINEE, **fields) == (409, {"error": "skills_evidence"})
    photo = _practice_picture()
    assert call("skills-submit", TRAINEE, **fields, photo=photo)[0] == 200
    own = call("skills-assignment", TRAINEE, code=code)[1]
    assert own["course"]["trainee_photo"] is True and own["assignment"]["done"] == 1
    assert photo["data"] not in str(own)
    assert photo["data"] not in str(call("skills-report", employee_id="E-18")[1])
    evidence = call("skills-assignment", code=code, review=True)[1]
    assert evidence["course"]["trainee_photo"] is True and evidence["events"][0]["photo"] == photo
    assert not evidence["events"][0].get("signature")
    with pytest.raises(Forbidden):
        call("skills-assignment", OTHER, code=code, review=True)


def test_photo_signature_score_review_and_lost_reply_survive_with_no_private_spill(lean):  # noqa: F811
    photo = _practice_picture()
    signed = SIGN | {"ink": [[[2, 3], [6, 9], [11, 2]]]}
    call, enable = lean
    enroll(call, enable, COURSE | {"require_photo": True, "show_failures": False})
    code = assign(call)["E-18"]
    fields = dict(code=code, skill_id="GAUGE", expected_version="1", confirmed=True, answers=[0])
    for partial in (dict(photo=photo), dict(signature=signed), {}):
        assert call("skills-submit", TRAINEE, **fields, **partial) == (409, {"error": "skills_evidence"})
    for patch in (
        {"confirmed": 1},
        {"level": 4},
        {"score": 1},
        {"signature": SIGN | {"ink": [[[600, 0], [1, 2]]]}},
        {"photo": photo | {"data": "cHVibGlj"}},
    ):
        with pytest.raises(Rejected):
            call("skills-submit", TRAINEE, **(fields | patch))
    for choices in ([], [3], [0, 1]):
        assert call("skills-submit", TRAINEE, **(fields | {"answers": choices}), signature=signed, photo=photo) == (
            409,
            {"error": "skills_answers"},
        )
    key = str(uuid4())

    def send(**patch):
        return call("skills-submit", TRAINEE, command=key, **(fields | patch), signature=signed, photo=photo)

    receipt = send()
    assert receipt[0] == 200 and send() == receipt
    assert send(answers=[1]) == (409, {"error": "changed_command"})
    own = call("skills-assignment", TRAINEE, code=code)[1]
    assert [e["action"] for e in own["events"]] == ["assign"]
    assert not own["earlier_submissions"] and photo["data"] not in str(own)
    assert own["results"][1]["remaining"] == 1
    assert send(expected_version="2") == (409, {"error": "changed_command"})
    report = call("skills-report", skill_id="GAUGE", employee_id="E-18")[1]
    activity = report["activity"][0]
    assert activity["score"] == 0 and activity["questions"] == 1
    assert activity["signed_name"] == "Jules Vale" and activity["has_ink"] and activity["has_photo"]
    assert photo["data"] not in str(report)
    original = call("skills-assignment", code=code, review=True)[1]["events"][0]
    assert original["photo"] == photo and original["signature"] == signed
    assert call("skills-people", people=[PEOPLE[0] | {"expected_version": "1", "account_sid": None}])[0] == 200
    with pytest.raises(Forbidden):
        send()


def test_pending_evidence_older_than_first_history_page_stays_visible_to_the_trainer(lean):  # noqa: F811
    call, enable = lean
    linked = COURSE | {"sections": [dict(title="Inspection", items=[GAUGE, READ | {"check": "trainer"}])]}
    enroll(call, enable, linked)
    code = assign(call, PLAN | {"employees": ["E-18"]})["E-18"]
    assert submit(call, code, 1, "GAUGE", answers=[1], note="Held square")[0] == 200
    # A second skill consumes a full audit page while the first waits for a coach.
    for version in range(2, 22, 2):
        assert submit(call, code, version)[0] == 200
        assert (
            call(
                "skills-check",
                code=code,
                expected_version=str(version + 1),
                skill_id="CARD",
                action="return",
                signature=TRAINER,
                note="Check the stamped number",
            )[0]
            == 200
        )
    review_page = call("skills-assignment", code=code, review=True)[1]
    assert review_page["next_offset"] == 20
    assert [e["skill_id"] for e in review_page["events"]] == ["CARD"] * 20
    (earlier,) = review_page["earlier_submissions"]
    assert earlier["note"] == "Held square" and earlier["score"] == 1
    assert earlier["signature"]["name"] == "Jules Vale"
    own = call("skills-assignment", TRAINEE, code=code)[1]
    assert not own["earlier_submissions"] and "River" not in str(own)
    assert call("skills-assignment", code=code, review=True, offset=20)[1]["events"][0] == earlier
    assert review(call, code, 22)[0] == 200


def test_signature_and_grading_policy_cannot_be_bypassed_with_malformed_or_mixed_batches(lean):  # noqa: F811
    call, enable = lean
    enable("skills", members=[OTHER])
    with pytest.raises(Rejected):
        call("skills-people", people=[PEOPLE[0] | {"account_sid": "someone"}])
    with pytest.raises(Rejected):
        call("skills-people", people=[PEOPLE[0], PEOPLE[1] | {"account_sid": TRAINEE}])
    assert call("skills-people", people=[PEOPLE[2]])[0] == 200
    assert call("skills-people", people=PEOPLE)[0] == 409
    assert [p["employee_id"] for p in call("skills-roster")[1]["people"]] == ["E-20"]
    for invalid in (
        GAUGE | {"level": 0},
        GAUGE | {"level": 5},
        GAUGE | {"questions": []},
        GAUGE | {"procedure_revision": "1"},
        READ | {"questions": GAUGE["questions"]},
        GAUGE | {"questions": [dict(prompt="Check", choices=["A", "  a  "], correct=1)]},
        GAUGE | {"questions": [dict(prompt="Check", choices=["A", "B"], correct=2)]},
        GAUGE | {"questions": [dict(prompt="Check", choices=["A", "B"])]},
    ):
        with pytest.raises(Rejected):
            call(
                "skills-course",
                expected_version="0",
                course=COURSE | {"sections": [dict(title="Test", items=[invalid])]},
            )
    assert not call("skills-courses")[1]["catalog"]
    assert call("skills-people", people=PEOPLE[:2])[0] == 200
    quiz = COURSE | {
        "retries": 0,
        "require_signature": False,
        "sections": [dict(title="Test", items=[GAUGE | {"trainer_check": False}])],
    }
    assert call("skills-course", expected_version="0", course=quiz)[0] == 200
    codes = assign(call)
    for sid, identifier, answer in ((TRAINEE, "E-18", 0), (OTHER, "E-19", 1)):
        assert (
            call(
                "skills-submit",
                sid,
                code=codes[identifier],
                skill_id="GAUGE",
                expected_version="1",
                confirmed=True,
                answers=[answer],
            )[0]
            == 200
        )
    assert call("skills-mine", TRAINEE)[1]["assignments"][0]["locked"] == 1
    assert call("skills-mine", OTHER)[1]["targets"][0]["level"] == 3


def test_shift_minimum_and_planned_training_do_not_turn_into_personal_qualifications(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    goal = dict(station="Bay 4", shift="Day", skill_id="GAUGE", expected_version="0", minimum=2, level=3)
    assert call("skills-goal", **goal) == (409, {"error": "lean_missing"})
    with pytest.raises(Forbidden):
        call("skills-goal", TRAINEE, **goal)
    for wrong in (dict(level=0), dict(minimum=-1), dict(minimum=1.5)):
        with pytest.raises(Rejected):
            call("skills-goal", **(goal | wrong))
    scheduled = (TODAY + timedelta(days=2)).isoformat()
    for invalid in ((TODAY - timedelta(days=1)).isoformat(), (TODAY + timedelta(days=9)).isoformat()):
        assert call("skills-plan", **PLAN, planned_on=invalid)[1]["problems"]
    codes = assign(call, PLAN | {"planned_on": scheduled})
    assert all(r["planned_on"] == scheduled and r["gaps"] == ["unassessed"] for r in call("skills")[1]["items"])
    assert call("skills-goal", **goal)[0] == 200
    assert call("skills-goal", **goal)[0] == 409
    report = call("skills-report", skill_id="GAUGE")[1]
    assert len(report["goals"]) == 1 and report["goals"][0]["minimum"] == 2
    assert all(a["planned_on"] == scheduled for a in report["activity"])
    assert not call("skills-report", employee_id="E-18")[1]["goals"]
    assert not call("skills-report", station="Bay 5")[1]["goals"]
    assert not call("skills-report", procedure_id="INS-10")[1]["goals"]
    code = codes["E-18"]
    assert submit(call, code, 1)[0] == 200
    target_by_id = {r["target"]["skill_id"]: r for r in call("skills-mine", TRAINEE)[1]["targets"]}
    assert "planned_on" not in target_by_id["CARD"] and target_by_id["GAUGE"]["planned_on"] == scheduled
    change = dict(
        code=code, expected_version="2", action="reschedule", note="Move practice", signature=TRAINER, due_on=DUE
    )
    next_date = (TODAY + timedelta(days=4)).isoformat()
    assert call("skills-check", **change, planned_on=(TODAY + timedelta(days=8)).isoformat())[0] == 409
    assert call("skills-check", **change, planned_on=next_date)[0] == 200
    mine = call("skills-mine", TRAINEE)[1]
    assert mine["assignments"][0]["planned_on"] == next_date
    assert mine["targets"][1]["planned_on"] == next_date
    assert (
        call("skills-check", code=code, expected_version="3", action="cancel", note="Changed job", signature=TRAINER)[0]
        == 200
    )
    assert all("planned_on" not in r for r in call("skills-mine", TRAINEE)[1]["targets"])
    other = call("skills-mine", OTHER)[1]["targets"][0]["target"]
    assert call("save-target", target=other | {"level": 4}, expected_version="1")[0] == 200
    assert "planned_on" not in call("skills-mine", OTHER)[1]["targets"][0]
    assert call("skills-goal", **(goal | dict(expected_version="1", minimum=0)))[0] == 200
    removed = call("skills-report")[1]["goals"][0]
    assert removed["minimum"] == 0 and removed["revision"] == "2"
    assert len(call("skills")[1]["items"]) == 4


def test_stale_deadline_edit_preserves_session_moved_by_second_supervisor(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    enable("skills", supervisors=[OTHER])
    original = (TODAY + timedelta(days=2)).isoformat()
    moved = (TODAY + timedelta(days=4)).isoformat()
    later = (TODAY + timedelta(days=9)).isoformat()
    code = assign(call, PLAN | {"employees": ["E-18"], "planned_on": original})["E-18"]
    assert submit(call, code, 1)[0] == 200  # CARD complete, GAUGE still open.

    def detail():
        status, data = call("skills-assignment", code=code, review=True)
        assert status == 200
        return data

    def targets():
        status, mine = call("skills-mine", TRAINEE)
        assert status == 200
        return {row["target"]["skill_id"]: row for row in mine["targets"]}

    def grades(data):
        # The unfinished item legitimately advances its target version on reschedule.
        return [{k: v for k, v in r.items() if k != "target_version"} for r in data["results"]]

    before = detail()
    old = before["assignment"]
    assert (old["version"], old["planned_on"], old["due_on"], old["done"]) == ("2", original, DUE, 1)
    completed = targets()["CARD"]
    move = dict(
        code=code,
        action="reschedule",
        expected_version="2",
        planned_on=moved,
        due_on=DUE,
        note="Move practice only",
        signature={"name": "Robin Lake"},
    )
    assert call("skills-check", OTHER, **move)[0] == 200
    changed = detail()
    row = changed["assignment"]
    assert (row["version"], row["planned_on"], row["due_on"]) == ("3", moved, DUE)
    assert changed["events"][1:] == before["events"]
    event = changed["events"][0]
    assert (event["action"], event["recorded_by"], event["signature"]["name"]) == ("reschedule", OTHER, "Robin Lake")
    assert (event["planned_on"], event["due_on"], event["note"]) == (moved, DUE, "Move practice only")
    after_move = targets()
    assert after_move["GAUGE"]["planned_on"] == moved

    edit = dict(code=code, action="reschedule", due_on=later, note="Extend deadline only", signature=TRAINER)
    stale = call("skills-check", **edit, expected_version=old["version"], planned_on=old["planned_on"])
    assert stale == (409, {"error": "stale_lean"})
    fresh = detail()
    for field in ("assignment", "results", "events"):
        assert fresh[field] == changed[field]
    assert targets() == after_move

    # A new command based on the reread version changes only the deadline.
    assert call("skills-check", **edit, expected_version=fresh["assignment"]["version"])[0] == 200
    final = detail()
    updated = final["assignment"]
    assert (updated["version"], updated["planned_on"], updated["due_on"]) == ("4", moved, later)
    assert final["course"] == before["course"]
    assert grades(final) == grades(changed) == grades(before)
    assert final["events"][1:] == changed["events"]
    last = final["events"][0]
    assert (last["action"], last["recorded_by"], last["signature"]["name"]) == ("reschedule", ADMIN.sid, "River")
    assert (last["planned_on"], last["due_on"], last["note"]) == (moved, later, "Extend deadline only")
    for field in ("code", "employee_id", "course_id", "revision", "done", "total", "waiting", "locked"):
        assert updated[field] == old[field]
    current = targets()
    assert current["CARD"] == completed
    assert current["GAUGE"]["target"]["due_on"] == later
    assert current["GAUGE"]["planned_on"] == moved
    assert current["GAUGE"]["level"] is None
