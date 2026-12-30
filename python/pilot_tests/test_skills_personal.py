"""Signed personal training links. Only synthetic identities and isolated course evidence."""

from hashlib import sha256
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.database import EnrollmentMismatch
from book_builder.service.skills_personal_schema import install_personal_links
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_service import crew  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_items import ITEM, _apply, _manual
from pilot_tests.test_skills_station import DENIED, GUEST, issue
from pilot_tests.test_skills_training import COURSE, GAUGE, PEOPLE, PLAN, SIGN, TRAINEE, assign, enroll, review
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_source_publication import store  # noqa: F401

ORIGIN = "https://staff.example.invalid:8043"
PREFIX = "PERSONAL/"
STALE = 409, {"error": "stale_lean"}


@pytest.fixture(autouse=True)
def training_origin(monkeypatch):
    monkeypatch.setenv("PCMRP_TRAINING_ORIGIN", ORIGIN)


def status(call, code):
    result = call("skills-passes", subjects=[PREFIX + code])
    assert result[0] == 200, result
    return result[1]["items"][0]


def link(call, code, issuer=ADMIN.sid):
    subject = PREFIX + code
    response = call("skills-passes", issuer, subjects=[subject], prepare=True)
    assert response[0] == 200 and response[1]["origin"] == ORIGIN, response
    value = response[1]["items"][0]
    ticket = value["candidate"]
    assert len(ticket) == 32 and value["qr"] and "personal_unavailable" not in value
    key = str(uuid4())
    fields = dict(subject=subject, expected_version=value["version"], fingerprint=sha256(ticket.encode()).hexdigest())
    receipt = call("skills-pass", issuer, command=key, **fields)
    assert receipt[0] == 200 and receipt[1]["reference"] == subject
    assert call("skills-pass", issuer, command=key, **fields) == receipt and ticket not in str(receipt)
    active = status(call, code)
    assert active["active"] and "candidate" not in active and "fingerprint" not in active
    return {"station": "PERSONAL", "ticket": ticket}


def submit(call, code, entry, version=1, skill="CARD", answers=(), command=None):
    return call(
        "skills-answer",
        TRAINEE,
        command=command,
        code=code,
        expected_version=str(version),
        skill_id=skill,
        confirmed=True,
        signature=SIGN,
        answers=list(answers),
        **entry,
    )


def test_hidden_failed_scores_stay_private_through_a_supervised_retry_and_link_replay(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable, COURSE | {"retries": 0, "show_failures": False})
    code = assign(call)["E-18"]
    keys = link(call, code)
    key = str(uuid4())

    def failed():
        return submit(call, code, keys, skill="GAUGE", answers=[0], command=key)

    def check_learner(state, tries, score):
        browser = call("skills-class", TRAINEE, **keys)[1]
        desktop = call("skills-assignment", TRAINEE, code=code)[1]
        assert all(event["action"] != "fail" for event in desktop["events"])
        for result in (browser["results"][1], desktop["results"][1]):
            assert result["state"] == state and result["remaining"] == tries
            assert result.get("score") == score

    receipt = failed()
    assert receipt[0] == 200 and failed() == receipt
    check_learner("locked", 0, None)
    assert submit(call, code, keys, 2, "GAUGE", [1]) == (409, {"error": "skills_locked"})
    audit = call("skills-assignment", code=code, review=True)[1]
    assert audit["results"][1]["score"] == 0
    assert audit["events"][0]["action"] == "fail" and audit["events"][0]["answers"] == [0]
    assert review(call, code, 2, "retry")[0] == 200
    check_learner("open", 1, None)
    assert submit(call, code, keys, 3, "GAUGE", [1])[0] == 200
    check_learner("waiting", 0, 1)
    audit = call("skills-assignment", code=code, review=True)[1]
    assert [event["action"] for event in audit["events"]] == ["pass", "retry", "fail", "assign"]


def test_only_the_original_bound_windows_learner_can_open_one_lesson(lean, policies):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    codes = assign(call)
    code = codes["E-18"]
    entry = link(call, code)
    lesson = call("skills-class", TRAINEE, **entry)
    assert lesson[0] == 200 and lesson[1]["assignment"]["code"] == code
    # A direct link is independently authorized and does not grant kiosk privileges.
    assert "station_pass" not in lesson[1]["assignment"]
    assert call("skills-class", TRAINEE, station=issue(call, "STATION"), ticket=entry["ticket"]) == DENIED
    for hidden in (
        "Robin Lake",
        "E-19",
        codes["E-19"],
        entry["ticket"],
        "correct",
        "events",
        "'photo':",
        "account_sid",
        OTHER,
    ):
        assert hidden not in str(lesson)
    for other in (ADMIN.sid, OTHER):
        assert call("skills-class", other, **entry) == DENIED
    with pytest.raises(Forbidden):
        call("skills-passes", TRAINEE, subjects=[PREFIX + code])
    with pytest.raises(Rejected):
        call("skills-class", TRAINEE, station="PERSONAL", ticket=code)
    assert submit(call, codes["E-19"], entry) == DENIED
    assert call("skills-class", TRAINEE, station="A" * 32, ticket=entry["ticket"]) == DENIED
    for statement in (
        "SELECT * FROM companion_service.skills_personal_links",
        "SELECT * FROM companion_service.lean_commands",
    ):
        assert entry["ticket"] not in str(policies[3].execute(statement).fetchall())


def test_resume_retry_supervisor_and_matrix_history_use_the_existing_evidence(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    code = assign(call)["E-18"]
    entry = link(call, code)
    assert call(
        "skills-answer", TRAINEE, code=code, skill_id="CARD", expected_version="1", confirmed=True, **entry
    ) == (409, {"error": "skills_evidence"})
    key = str(uuid4())
    first = submit(call, code, entry, command=key)
    assert first[0] == 200 and first[1]["outcome"] == "assessed"
    assert submit(call, code, entry, command=key) == first
    assert submit(call, code, entry) == STALE
    assert submit(call, code, entry, 2, "GAUGE", [0])[0] == 200
    lesson = call("skills-class", TRAINEE, **entry)[1]
    assert lesson["results"][1]["remaining"] == 1 and lesson["assignment"]["done"] == 1
    assert submit(call, code, entry, 3, "GAUGE", [1])[1]["outcome"] == "recorded"
    reviewed = call("skills-assignment", code=code, review=True)[1]
    assert reviewed["events"][0]["recorded_by"] == TRAINEE
    assert reviewed["events"][0]["signature"]["name"] == SIGN["name"]
    assert not reviewed["events"][0].get("station_pass")
    assert review(call, code, 4)[0] == 200
    assert status(call, code)["personal_unavailable"] == "closed"
    assert call("skills-class", TRAINEE, **entry) == DENIED
    assert submit(call, code, entry, command=key) == first
    assert call("skills-mine", TRAINEE)[1]["assignments"][0]["done"] == 2
    assert call("skills-report", employee_id="E-18")[1]["activity"][0]["employee_id"] == "E-18"


def test_share_checks_only_the_current_private_learner_link_for_an_authorized_supervisor(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    code = assign(call, PLAN | {"employees": ["E-18"], "station_pass": True})["E-18"]
    subject = PREFIX + code
    ticket = link(call, code)["ticket"]
    proof = sha256(ticket.encode()).hexdigest()
    request = {"subjects": [subject], "verify_personal": proof}
    assert "personal_verified" not in status(call, code)
    response = call("skills-passes", **request)
    assert response[0] == 200
    assert response[1]["items"][0]["personal_verified"] is True
    assert ticket not in str(response) and proof not in str(response)
    with pytest.raises(Forbidden):
        call("skills-passes", TRAINEE, **request)
    assert call("skills-passes", subjects=[subject], verify_personal="0" * 64) == DENIED
    second = link(call, code)["ticket"]
    assert call("skills-passes", **request) == DENIED
    request["verify_personal"] = sha256(second.encode()).hexdigest()
    assert call("skills-passes", **request)[0] == 200
    issue(call, subject, "2", revoke=True)
    assert call("skills-passes", **request) == DENIED


def test_independent_fingerprints_replacement_and_revocation_cancel_answer_replay(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    code = assign(call, PLAN | {"employees": ["E-18"], "station_pass": True})["E-18"]
    desk = issue(call, "STATION")
    slip = issue(call, code)
    assert (
        call("skills-pass", subject=PREFIX + code, expected_version="0", fingerprint=sha256(slip.encode()).hexdigest())
        == STALE
    )
    personal = link(call, code)
    assert (
        call(
            "skills-pass",
            subject=code,
            expected_version="1",
            fingerprint=sha256(personal["ticket"].encode()).hexdigest(),
        )
        == STALE
    )
    assert call("skills-class", TRAINEE, station="PERSONAL", ticket=slip) == DENIED
    assert call("skills-class", TRAINEE, station=desk, ticket=personal["ticket"]) == DENIED
    key = str(uuid4())
    assert submit(call, code, personal, command=key)[0] == 200
    next_link = link(call, code)
    assert personal != next_link
    assert call("skills-class", TRAINEE, **personal) == DENIED
    assert submit(call, code, personal, command=key) == DENIED
    assert call("skills-class", TRAINEE, **next_link)[0] == 200
    issue(call, PREFIX + code, "2", revoke=True)
    assert not status(call, code)["active"]
    assert call("skills-class", TRAINEE, **next_link) == DENIED
    assert call("skills-class", TRAINEE, station=desk, ticket=slip)[0] == 200


def test_expiry_roster_and_staff_origin_changes_close_old_links(lean, policies, monkeypatch):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    code = assign(call)["E-18"]
    keys = link(call, code)
    policies[3].execute("UPDATE companion_service.skills_personal_links SET expires_at=clock_timestamp()")
    assert not status(call, code)["active"]
    assert call("skills-class", TRAINEE, **keys) == DENIED
    keys = link(call, code)
    assert call("skills-people", people=[PEOPLE[0] | {"expected_version": "1", "archived": True}])[0] == 200
    assert call("skills-class", TRAINEE, **keys) == DENIED
    assert call("skills-people", people=[PEOPLE[0] | {"expected_version": "2"}])[0] == 200
    assert call("skills-class", TRAINEE, **keys) == DENIED
    keys = link(call, code)
    monkeypatch.setenv("PCMRP_TRAINING_ORIGIN", "https://other.example.invalid")
    assert call("skills-class", TRAINEE, **keys) == DENIED
    monkeypatch.delenv("PCMRP_TRAINING_ORIGIN")
    assert status(call, code)["personal_unavailable"] == "origin"
    assert call("skills-passes", subjects=[PREFIX + code], prepare=True) == DENIED
    issue(call, PREFIX + code, "3", revoke=True)


def test_unlinked_station_learner_never_receives_a_personal_account_link(lean):  # noqa: F811
    call, enable = lean
    enroll(call, enable)
    code = assign(call, GUEST)["E-20"]
    assert status(call, code)["personal_unavailable"] == "account"
    assert call("skills-passes", subjects=[PREFIX + code], prepare=True) == DENIED
    assert call("skills-pass", subject=PREFIX + code, expected_version="0", fingerprint="c" * 64) == DENIED


def test_current_supervisor_and_procedure_access_required_on_every_read_and_replay(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call, tags=["Metrology"])
    linked = GAUGE | {"procedure_id": "INS-10", "procedure_revision": "1"}
    enroll(call, enable, COURSE | {"sections": [dict(title="Inspect", items=[linked])]})
    enable("skills", supervisors=[OTHER])
    code = assign(call, PLAN | {"employees": ["E-18"]})["E-18"]
    old = link(call, code, OTHER)
    enable("skills", members=[OTHER])
    assert call("skills-class", TRAINEE, **old) == DENIED
    keys = link(call, code)
    page = call("skills-page", TRAINEE, skill_id="GAUGE", **keys)
    assert page[0] == 200 and page[1]["content"]["procedure_id"] == "INS-10"
    assert "document_source" not in str(page) and "correct" not in str(page)
    command = str(uuid4())
    assert submit(call, code, keys, 1, "GAUGE", [0], command)[0] == 200
    assert call("sop-set-access", **proposal(call))[0] == 200
    assert status(call, code)["personal_unavailable"] == "access"
    assert call("skills-page", TRAINEE, skill_id="GAUGE", **keys) == DENIED
    assert call("skills-illustration", TRAINEE, skill_id="GAUGE", sha256="a" * 64, **keys) == DENIED
    assert submit(call, code, keys, 1, "GAUGE", [0], command) == DENIED


def test_managed_originals_stay_in_the_signed_documents_viewer(lean, crew):  # noqa: F811
    call, enable = lean
    request, _, _ = crew
    enroll(call, enable)
    enable("documents")
    manual = _manual(request)
    _apply(call, ITEM | {"manual": manual})
    code = assign(call, PLAN | {"revision": "2", "employees": ["E-18"]})["E-18"]
    assert status(call, code)["personal_unavailable"] == "document"
    assert call("skills-passes", subjects=[PREFIX + code], prepare=True) == DENIED
    assert call("skills-pass", subject=PREFIX + code, expected_version="0", fingerprint="a" * 64) == DENIED
    assert call("skills-assignment", TRAINEE, code=code)[1]["course"]["sections"][0]["items"][0]["manual"] == manual


def test_owner_must_review_an_incomplete_link_receipt(policies):  # noqa: F811
    owner = policies[3]
    assert not install_personal_links(owner, "unused")
    owner.execute("DELETE FROM companion_service.skills_personal_schema")
    with pytest.raises(EnrollmentMismatch):
        install_personal_links(owner, "unused")
