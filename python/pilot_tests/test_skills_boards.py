"""Exercise the viewer and trainer sign-off on a disposable shared instance."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_evidence import KEY, LABEL, RECORD, SIGNED, TARGET, _prepare
from pilot_tests.test_skills_matrix import MATRIX
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_source_publication import store  # noqa: F401

FOCUS = {"matrix_id": "BAY-4"}
PUBLISH = dict(**FOCUS, expected_version="0", expected_matrix="1", confirmed=True, names="initials", days=30)
CLOSED = 404, {"error": "not_found"}
STALE = 409, {"error": "stale_lean"}
MISSING = 409, {"error": "lean_missing"}


@pytest.fixture
def matrix(lean, users, monkeypatch):  # noqa: F811
    call, enable = _prepare(lean)
    assert call("skills-matrix", **(MATRIX | dict(require_signatures=True)))[0] == 200
    monkeypatch.setenv("PCMRP_MATRIX_ORIGIN", "https://matrices.example")
    monkeypatch.setenv("PCMRP_TRAINING_ORIGIN", "https://school.example")

    def view(key, sid=BOOTSTRAP_SUBJECT, **fields):
        return users[0]("/posted/matrix", sid, body={"token": key, **fields})

    return call, enable, view


def share(call, **updates):
    request = PUBLISH | updates
    receipt = str(uuid4())
    result = call("skills-board", command=receipt, **request)
    assert result[0] == 200, result
    assert call("skills-board", command=receipt, **request) == result
    info = call("skills-boards", **FOCUS)[1]
    assert info["active"] and info["version"] == result[1]["revision"]
    assert info["qr"] and info["url"] == "https://matrices.example/posted/#matrix=" + info["token"]
    return info["token"]


def test_each_board_format_keeps_the_same_signed_level_and_requires_a_new_published_link(matrix):
    call, _, view = matrix
    assert call("assess", **KEY, assessment=RECORD | dict(signatures=SIGNED))[0] == 200
    history = call("skill-history", **LABEL)[1]["events"]
    previous = None
    for number, display in enumerate(("quadrants", "percent", "numbers"), start=1):
        changed = MATRIX | dict(expected_version=str(number), display=display, require_signatures=True)
        assert call("skills-matrix", **changed)[0] == 200
        if previous:
            assert view(previous) == CLOSED
        previous = share(call, expected_version=str(number - 1), expected_matrix=str(number + 1))
        status, board = view(previous)
        assert status == 200 and board["display"] == display
        assert board["people"][0]["cells"][0]["level"] == 3
        assert "Jules" not in str(board) and "Taylor" not in str(board)
    assert call("skill-history", **LABEL)[1]["events"] == history


def test_sharing_is_optional_and_disclosure_limited_to_the_named_matrix(matrix, monkeypatch):
    call, enable, view = matrix
    monkeypatch.delenv("PCMRP_MATRIX_ORIGIN")
    assert not call("skills-boards", **FOCUS)[1]["available"]
    assert call("skills-board", **PUBLISH)[0] == 409
    assert view("A" * 32) == CLOSED
    monkeypatch.setenv("PCMRP_MATRIX_ORIGIN", "https://matrices.example")
    with pytest.raises(Forbidden):
        call("skills-boards", OPERATOR.sid, **FOCUS)
    with pytest.raises(Rejected):
        call("skills-board", **(PUBLISH | dict(confirmed=False)))
    token = share(call)
    status, board = view(token)
    assert status == 200 and board["name"] == MATRIX["name"]
    assert board["people"][0]["name"].startswith("JV")
    assert len(board["people"]) == 2 and board["people"][0]["cells"][0]["state"] == "unassessed"
    assert board["people"][1]["cells"][0]["state"] == "unassigned"
    assert board["training_origin"] == "https://school.example"
    for field in (
        "Jules",
        "Vale",
        "Robin",
        "E-18",
        "E-19",
        "BAY-4",
        "GAUGE",
        token,
        ADMIN.sid,
        "account_sid",
        "evidence",
        "signature",
        "description",
        "photo",
    ):
        assert field not in str(board)
    with pytest.raises(Rejected):
        view(token, sid=OPERATOR.sid)
    with pytest.raises(Rejected):
        view(token, employee_id="E-18")
    assert view("1" * 32) == CLOSED
    assert call("skills-board", **PUBLISH) == STALE
    second = share(call, expected_version="1", names="full")
    assert token != second and view(token) == CLOSED and "Jules Vale" in str(view(second))
    assert call("skills-board", **FOCUS, confirmed=True, expected_version="2")[0] == 200
    assert view(second) == CLOSED


def preview(call, token, **options):
    values = dict(token=token, member=0, subject=0)
    status, info = call("skills-witness", **(values | options))
    assert status == 200, info
    return values | dict(
        visit=info["visit"],
        level=3,
        evidence="Aligned both edges",
        operator=info["employee"],
        trainer=info["trainer"],
        confirmed=True,
    )


def test_trainer_records_one_observation_on_the_correct_person_and_both_names_stay_private(matrix):
    call, enable, view = matrix
    token = share(call)
    attempt = preview(call, token)
    with pytest.raises(Forbidden):
        call("skills-signoff", OPERATOR.sid, **attempt)
    assert call("skills-signoff", **(attempt | dict(operator="Someone else")))[0] == 409
    assert call("skills-signoff", **(attempt | dict(trainer="Someone else")))[0] == 409
    assert call("skills-signoff", **(attempt | dict(member=1)))[0] == 409
    with pytest.raises(Rejected):
        call("skills-signoff", **(attempt | dict(employee_id="E-19")))
    command = str(uuid4())
    receipt = call("skills-signoff", command=command, **attempt)
    assert receipt[0] == 200 and receipt[1]["outcome"] == "assessed", receipt
    assert call("skills-signoff", command=command, **attempt) == receipt
    assert call("skills-signoff", **attempt) == STALE
    report = call("skill-history", **LABEL)[1]
    saved = report["events"][0]["assessment"]
    assert saved["signatures"]["trainer"]["name"] == attempt["trainer"]
    assert saved["signatures"]["operator"]["name"] == "Jules Vale"
    assert saved["kind"] == "observed" and saved["evidence"] == attempt["evidence"]
    board = view(token)[1]
    assert all(text not in str(board) for text in ("Jules", "Aligned", "signature", "trainer", "E-18"))
    assert board["people"][0]["cells"][0] == dict(state="current", level=3)
    assert call("skills-board", **FOCUS, confirmed=True, expected_version="1")[0] == 200
    assert call("skills-signoff", command=command, **attempt) == MISSING


def test_live_board_expires_and_cannot_jump_to_a_changed_roster(matrix, policies):  # noqa: F811
    call, enable, view = matrix
    token = share(call)
    enable("skills", off=True)
    assert view(token) == CLOSED
    enable("skills", members=[OTHER])
    assert call("skills-matrix", **(MATRIX | dict(employees=["E-19"], expected_version="1")))[0] == 200
    assert view(token) == CLOSED
    assert call("skills-board", **(PUBLISH | dict(expected_version="1"))) == STALE
    token = share(call, expected_version="1", expected_matrix="2")
    assert len(view(token)[1]["people"]) == 1
    policies[3].execute("UPDATE companion_service.skills_boards SET expires_at=clock_timestamp()-interval '1 second'")
    assert view(token) == CLOSED
    assert not call("skills-boards", **FOCUS)[1]["active"]


def test_access_changes_cut_off_the_board_without_exposing_a_protected_subject(matrix):
    call, enable, view = matrix
    enable("procedures", members=[OTHER])
    publish(call, tags=["Metrology"])
    linked = TARGET | dict(procedure_id="INS-10")
    assert call("save-target", target=linked, expected_version="1")[0] == 200
    token = share(call)
    command = preview(call, token)
    assert call("sop-set-access", **proposal(call))[0] == 200
    assert view(token) == CLOSED
    assert call("skills-signoff", **command) == MISSING
    assert call("skills-witness", token=token, member=0, subject=0) == MISSING
    assert not call("skills-boards", **FOCUS)[1]["active"]
