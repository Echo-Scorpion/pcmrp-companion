"""Practice IPC must use its Windows operator and the fixed local service."""

from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service import practice_operator as practice


def request():
    return dict(method="GET", path="/policy", body="", contentType="", contract="companion-v1", cursor="", commandId="")


@pytest.mark.parametrize("key", ["actor_sid", "root", "source", "authorization"])
def test_requests_cannot_select_windows_identity_or_native_files(key):
    with pytest.raises(ValueError, match="Invalid practice request"):
        practice.service_request(request() | {key: "external selection"})


def test_requests_use_normal_service_admission_and_reject_other_routes():
    assert practice.service_request(request()).path == "/policy"
    with pytest.raises(Rejected):
        practice.service_request(request() | dict(path="/unrecognized"))


def test_another_windows_operator_is_rejected_before_database_access(monkeypatch):
    monkeypatch.setattr(practice, "local_path", lambda path, **kwargs: path)
    monkeypatch.setenv("LOCALAPPDATA", "/unopened/profile")
    monkeypatch.setattr(practice, "current_sid", lambda: "S-1-5-21-1-2-3-1001")
    monkeypatch.setattr(practice, "read_text", lambda *_args: "S-1-5-21-1-2-3-1002")
    monkeypatch.setattr(practice, "read_database_configuration", lambda *_: pytest.fail("Unexpected connection"))
    with pytest.raises(ValueError, match="not enrolled"):
        practice.PracticeSession()


@pytest.mark.parametrize(
    ("action", "refresh"),
    [
        (action, True)
        for action in (
            "issue_po",
            "amend_po",
            "cancel_po",
            "receive_po",
            "accept_receipt",
            "reject_receipt",
            "correct_receipt",
            "source_unverified",
        )
    ]
    + [(action, False) for action in ("approve", "unknown", "unavailable", "save")],
)
def test_verified_movements_and_an_interrupted_source_check_wake_the_reader(action, refresh):
    session = practice.PracticeSession.__new__(practice.PracticeSession)
    session.refresh = Mock()
    session._assertion = lambda _: "practice"
    reply = {"order": {"history": [{"action": action}, {"action": "issue_po"}]}}
    session.operations = SimpleNamespace(execute=lambda *_: (200, reply))
    session.backend = SimpleNamespace(encode=lambda _: (b"{}", "application/json"))
    assert session.http(SimpleNamespace(path="/purchase-orders/command"))["status"] == 200
    assert session.refresh.request.call_count == int(refresh)


@pytest.mark.parametrize(
    ("status", "code", "wakes"),
    [(409, "source_unverified", True), (409, "stale_order", False), (503, "unavailable", False)],
)
def test_only_source_refusals_request_a_check_and_never_repeat_the_command(status, code, wakes):
    session = practice.PracticeSession.__new__(practice.PracticeSession)
    session.refresh = Mock()
    session._assertion = lambda _: "practice"
    execute = Mock(return_value=(status, {"error": code}))
    session.operations = SimpleNamespace(execute=execute)
    session.backend = SimpleNamespace(encode=lambda _: (b"{}", "application/json"))
    assert session.http(SimpleNamespace(path="/purchase-orders/command"))["status"] == status
    assert session.refresh.request.call_count == int(wakes)
    execute.assert_called_once()


def test_refresh_during_a_capture_runs_again(monkeypatch):
    started, finish, second = Event(), Event(), Event()
    calls = []

    def run(*args):
        calls.append(args)
        if len(calls) == 1:
            started.set()
            assert finish.wait(5)
        else:
            second.set()

    monkeypatch.setattr(practice, "refresh_practice", run)
    refresh = practice.SourceRefresh("db", "sid", "root")
    try:
        refresh.request()
        assert started.wait(5)
        refresh.request()
        finish.set()
        assert second.wait(5) and len(calls) == 2
    finally:
        finish.set()
        refresh.close()


def test_drawing_preview_rejects_a_different_signed_in_actor_before_read():
    session = practice.PracticeSession.__new__(practice.PracticeSession)
    session.sid = "S-1-5-21-1-2-3-1001"
    session.database = SimpleNamespace(instance_id=uuid4())
    selection = dict(
        context={"instance_id": str(session.database.instance_id), "actor_sid": "S-1-5-21-1-2-3-1002"},
        resource_id=str(uuid4()),
        generation_id="a" * 64,
        item_id="a",
        sha256="b" * 64,
        byte_length=123,
    )
    with pytest.raises(ValueError, match="another practice session"):
        session.drawing(selection)


def test_practice_suppliers_use_current_identity_and_only_the_local_company(tmp_path, monkeypatch):
    from tests.test_supplier_terms import write_sources

    company = tmp_path / "UTEM-Practice"
    write_sources(company)
    session = practice.PracticeSession.__new__(practice.PracticeSession)
    session.company = company
    session.supplier_files = ()
    session._assertion = lambda req: "signed-practice"
    context = {"instance_id": str(uuid4()), "actor_sid": "S-1-5-21-1-2-3-1001"}
    params = {"partno": "P-1", "role": "Operator", "context": context}
    answer = {"context": context, "role": "Operator", "result": {"items": [{"partno": "P-1"}]}}
    session.operations = SimpleNamespace(execute=lambda *_: (200, answer))
    selected = []

    def local(path, **kwargs):
        assert path.parent == company and kwargs == {"file": True}
        selected.append(path.name)
        return path

    monkeypatch.setattr(practice, "local_path", local)
    with pytest.raises(ValueError, match="access changed"):
        session.call("service.purchasing.suppliers", params | {"context": {}})
    assert not selected
    result = session.call("service.purchasing.suppliers", params)
    assert {option["supplier_id"] for option in result["options"]} == {"V1"}
    assert result["partno"] == "P-1" and result["stale"] is False
    assert {"ADDRBOOK.DBF", "PARTMAST.DBF", "PARTVEND.DBF"}.issubset(selected)
    monkeypatch.setattr(practice, "read_supplier_parts", lambda *_: pytest.fail("Unexpected rescan"))
    assert session.call("service.purchasing.suppliers", params) == result
    answer["result"]["items"] = []
    assert session.call("service.purchasing.suppliers", params) is None
