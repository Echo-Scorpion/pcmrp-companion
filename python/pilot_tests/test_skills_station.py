"""Printed staff labels stay identifiers. A station pass grants only its own open lesson."""

from hashlib import sha256
from secrets import token_hex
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
from pilot_tests.test_skills_training import COURSE, GAUGE, PEOPLE, PLAN, SIGN, TRAINEE, assign, enroll, review
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_source_publication import store  # noqa: F401

GUEST = PLAN | {"employees": ["E-20"], "station_pass": True}
DENIED = (409, {"error": "lean_missing"})


def issue(call, subject, version="0", *, revoke=False):
    raw = token_hex(16).upper()
    body = dict(
        subject=subject, expected_version=version, fingerprint=None if revoke else sha256(raw.encode()).hexdigest()
    )
    key = str(uuid4())
    response = call("skills-pass", command=key, **body)
    assert response[0] == 200, response
    assert call("skills-pass", command=key, **body) == response
    assert raw not in str(response)
    return raw


def prepare(call, enable, course=COURSE):
    enroll(call, enable, course)
    code = assign(call, GUEST)["E-20"]
    entry = {"station": issue(call, "STATION"), "ticket": issue(call, code)}
    return code, entry


def answer(call, code, entry, *, skill="CARD", version="1", command=None, answers=()):
    return call(
        "skills-answer",
        TRAINEE,
        command=command,
        code=code,
        expected_version=version,
        skill_id=skill,
        confirmed=True,
        signature={"name": "Guest welder"},
        answers=list(answers),
        **entry,
    )


def test_a_station_pass_is_not_a_tr_label_or_an_employee_account(lean):  # noqa: F811
    call, enable = lean
    code, keys = prepare(call, enable)
    guest = call("skills-class", TRAINEE, **keys)
    assert guest[0] == 200, guest
    payload = guest[1]
    assert payload["assignment"]["employee_id"] == "E-20"
    assert payload["assignment"]["station_pass"] is True
    assert "correct" not in str(payload) and "events" not in payload and "account_sid" not in str(payload)
    assert all(value not in str(payload) for value in keys.values())
    assert call("skills-assignment", TRAINEE, code=code) == DENIED
    assert call("skills-class", TRAINEE, **(keys | {"ticket": "0" * 32})) == DENIED
    with pytest.raises(Rejected):
        call("skills-class", TRAINEE, station=keys["station"], ticket=code)
    with pytest.raises(Forbidden):
        call("skills-passes", TRAINEE, subjects=[code])
    with pytest.raises(Forbidden):
        call("skills-pass", TRAINEE, subject="STATION", expected_version="1", fingerprint=None)
    assert (
        call("skills-submit", TRAINEE, code=code, skill_id="CARD", expected_version="1", confirmed=True, signature=SIGN)
        == DENIED
    )
    assert call("skills-mine", TRAINEE)[1]["assignments"] == []
    regular = assign(call, PLAN | {"employees": ["E-18"]})["E-18"]
    assert call("skills-pass", subject=regular, expected_version="0", fingerprint="1" * 64) == DENIED
    assert answer(call, regular, keys) == DENIED
    assert call("skills-pass", subject=code, expected_version="0", fingerprint=None)[1]["error"] == "stale_lean"


@pytest.mark.parametrize("which", ["desk", "learner"])
def test_expiry_uses_database_time_and_blocks_stale_approval(lean, policies, which):  # noqa: F811
    call, enable = lean
    code, keys = prepare(call, enable)
    saved = str(uuid4())
    assert answer(call, code, keys, command=saved)[0] == 200
    key = "STATION" if which == "desk" else code
    policies[3].execute(
        "UPDATE companion_service.skills_passes SET expires_at=clock_timestamp()-interval '1 second' WHERE subject=%s",
        (key,),
    )
    assert call("skills-passes", subjects=[key])[1]["items"][0]["active"] is False
    assert call("skills-class", TRAINEE, **keys) == DENIED
    assert answer(call, code, keys, command=saved) == DENIED


def test_station_and_person_replacement_stop_reads_and_lost_reply_replay(lean):  # noqa: F811
    call, enable = lean
    code, keys = prepare(call, enable)
    key = str(uuid4())
    saved = answer(call, code, keys, command=key)
    assert saved[0] == 200 and saved[1]["outcome"] == "assessed"
    assert answer(call, code, keys, command=key) == saved
    assert answer(call, code, keys)[1]["error"] == "stale_lean"
    replacement = keys | {"ticket": issue(call, code, "1")}
    assert call("skills-class", TRAINEE, **keys) == DENIED
    assert answer(call, code, keys, command=key) == DENIED
    assert call("skills-class", TRAINEE, **replacement)[0] == 200
    new_station = issue(call, "STATION", "1")
    assert call("skills-class", TRAINEE, **replacement) == DENIED
    replacement["station"] = new_station
    assert call("skills-class", TRAINEE, **replacement)[0] == 200
    issue(call, code, "2", revoke=True)
    assert call("skills-class", TRAINEE, **replacement) == DENIED
    status = call("skills-passes", subjects=["STATION", code])[1]["items"]
    assert [item["active"] for item in status] == [True, False]
    assert "fingerprint" not in str(status)
    for field in ("station", "ticket"):
        assert keys[field] not in str(status)


@pytest.mark.parametrize("visible", [True, False])
def test_guest_attempts_follow_the_real_quiz_and_approval_path(lean, visible):  # noqa: F811
    call, enable = lean
    code, keys = prepare(call, enable, COURSE | {"show_failures": visible})
    assert answer(call, code, keys)[0] == 200
    assert answer(call, code, keys, version="2", skill="GAUGE", answers=[0])[0] == 200
    state = call("skills-class", TRAINEE, **keys)[1]
    assert state["results"][1]["remaining"] == 1
    assert state["results"][1].get("score") == (0 if visible else None)
    assert answer(call, code, keys, version="3", skill="GAUGE", answers=[1])[1]["outcome"] == "recorded"
    work = call("skills-assignment", code=code, review=True)[1]
    assert work["assignment"]["waiting"] == 1
    assert work["events"][0]["station_pass"] and work["events"][0]["signature"]["name"] == "Guest welder"
    assert review(call, code, 4)[0] == 200
    assert call("skills-class", TRAINEE, **keys) == DENIED
    assert call("skills-assignment", code=code, review=True)[1]["assignment"]["done"] == 2
    assert call("skills-report", employee_id="E-20")[1]["activity"][0]["employee_id"] == "E-20"


def test_station_rechecks_the_access_of_the_source_and_the_actual_person(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call, tags=["Metrology"])
    linked = GAUGE | {"procedure_id": "INS-10", "procedure_revision": "1"}
    code, keys = prepare(call, enable, COURSE | {"sections": [dict(title="Inspect", items=[linked])]})
    assert call("skills-class", TRAINEE, **keys)[0] == 200
    page = call("skills-page", TRAINEE, skill_id="GAUGE", **keys)
    assert page[0] == 200 and page[1]["content"]["procedure_id"] == "INS-10"
    assert "document_source" not in str(page) and "correct" not in str(page)
    assert call("sop-set-access", **proposal(call))[0] == 200
    assert call("skills-page", TRAINEE, skill_id="GAUGE", **keys) == DENIED
    assert call("skills-class", TRAINEE, **keys) == DENIED
    assert answer(call, code, keys, skill="GAUGE", answers=[1]) == DENIED
    assert call("skills-plan", **GUEST)[1]["problems"]
    assert call("skills-people", people=[PEOPLE[2] | {"expected_version": "1", "archived": True}])[0] == 200
    assert call("skills-class", TRAINEE, **keys) == DENIED
    assert call("skills-people", people=[PEOPLE[2] | {"expected_version": "2"}])[0] == 200
    assert call("skills-class", TRAINEE, **keys) == DENIED


def test_each_station_learner_keeps_only_their_own_activity_when_a_reply_arrives_late(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    second = PEOPLE[2] | {"employee_id": "E-21", "employee": "Second welder"}
    assert call("skills-people", people=[second])[0] == 200
    learners = (PEOPLE[2], second)
    codes = assign(call, GUEST | {"employees": [person["employee_id"] for person in learners]})
    station = issue(call, "STATION")
    submissions = []
    for person in learners:
        code = codes[person["employee_id"]]
        ticket = issue(call, code)
        status, lesson = call("skills-class", TRAINEE, station=station, ticket=ticket)
        assert status == 200
        assert lesson["assignment"]["employee_id"] == person["employee_id"]
        assert lesson["assignment"]["done"] == 0
        command = dict(
            code=code,
            expected_version="1",
            skill_id="CARD",
            confirmed=True,
            signature={"name": person["employee"]},
            answers=[],
            station=station,
            ticket=ticket,
            command=str(uuid4()),
        )
        result = call("skills-answer", TRAINEE, **command)
        assert result[0] == 200 and result[1]["outcome"] == "assessed"
        submissions.append((command, result))
    for command, saved in reversed(submissions):
        assert call("skills-answer", TRAINEE, **command) == saved
    for person in learners:
        code = codes[person["employee_id"]]
        status, record = call("skills-assignment", code=code, review=True)
        assert status == 200
        assert record["assignment"]["employee_id"] == person["employee_id"]
        assert record["assignment"]["done"] == 1
        assert [event["action"] for event in record["events"]] == ["pass", "assign"]
        assert record["events"][0]["signature"]["name"] == person["employee"]
