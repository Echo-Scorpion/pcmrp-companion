"""Synthetic original metadata and private check files only. No print or database operations."""

import json
from threading import BoundedSemaphore
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.bridge_assertions import Rejected
from book_builder.service import binder_checks
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.api_contract import ContextChanged, DocumentNotFound, ServiceContext
from book_builder.service.binder_api import execute_binder
from book_builder.service.binder_checks import BinderFinding, BinderLedger, BinderTarget
from book_builder.service.report_service import ReportService
from book_builder.service.store import Forbidden, StoreConflict


@pytest.fixture
def target():
    return BinderTarget(
        expected_context=ServiceContext(actor_sid="S-1-5-21-1-2-3-101", instance_id=str(uuid4())),
        job_id=uuid4().hex,
        kind="book",
        artifact_id=uuid4().hex,
        sha256="c" * 64,
        device_id=uuid4(),
        group_id=uuid4(),
    )


def finding(packet, state, *, pages="", reason=None):
    return BinderFinding(
        packet=packet, finding=state, checker="JK", missing_pages=pages, reprint_reason=reason
    )


def test_three_groups_survive_reopening_without_mutating_an_original_or_claim(tmp_path, target):
    original = tmp_path / "example.pdf"
    original.write_bytes(b"synthetic only")
    claim = tmp_path / "print-claim.json"
    claim.write_bytes(b"immutable claim")
    ledger = BinderLedger(tmp_path, target, (3, 8, 5))
    assert ledger.read().revision == 0
    assert len(list(tmp_path.iterdir())) == 2
    ledger.record(uuid4(), 0, finding(1, "present"))
    ledger.record(uuid4(), 1, finding(2, "present"))
    command = uuid4()
    check = finding(3, "partial", pages="1-2,5", reason="jam")
    saved = ledger.record(command, 2, check)
    reopened = BinderLedger(tmp_path, target, (3, 8, 5))
    assert reopened.read() == saved
    assert [row.check.finding for row in saved.checks] == ["partial", "present", "present"]
    assert saved.checks[0].check == check
    assert saved.checks[0].recorded_at.utcoffset().total_seconds() == 0
    assert reopened.record(command, 2, check) == saved
    with pytest.raises(StoreConflict):
        reopened.record(command, 2, finding(1, "unknown"))
    with pytest.raises(StoreConflict):
        reopened.record(uuid4(), 2, check)
    assert reopened.read().revision == 3
    assert original.read_bytes() == b"synthetic only" and claim.read_bytes() == b"immutable claim"


@pytest.mark.parametrize("fail", [True, False])
def test_an_interrupted_or_short_write_never_creates_a_numbered_check(tmp_path, target, monkeypatch, fail):
    ledger = BinderLedger(tmp_path, target, (2,))
    first = ledger.record(uuid4(), 0, finding(1, "unknown"))
    write_new = binder_checks.write_new
    attempted = []

    def short(path, data):
        attempted.append(path)
        write_new(path, data[:20])
        if fail:
            raise OSError("interrupted")

    command = uuid4()
    second = finding(1, "partial", pages="2", reason="jam")
    with monkeypatch.context() as patch:
        patch.setattr(binder_checks, "write_new", short)
        with pytest.raises(StoreConflict):
            ledger.record(command, 1, second)
    assert len(attempted) == 1 and attempted[0].parent != ledger.folder
    assert [p.name for p in ledger.folder.iterdir()] == ["0001.json"]
    reopened = BinderLedger(tmp_path, target, (2,))
    assert reopened.read() == first
    confirmed = reopened.record(command, 1, second)
    assert confirmed.revision == 2 and confirmed.checks[0].check == second
    assert reopened.record(command, 1, second) == confirmed


def test_a_competing_observation_wins_the_slot_without_replacement(tmp_path, target, monkeypatch):
    ledger = BinderLedger(tmp_path, target, (2,))
    competing = BinderLedger(tmp_path, target, (2,))
    winner = uuid4()
    submitted = finding(1, "missing", reason="jam")
    write_new = binder_checks.write_new
    contents = []

    def race(path, data):
        write_new(path, data)
        monkeypatch.setattr(binder_checks, "write_new", write_new)
        assert competing.read().revision == 0
        competing.record(winner, 0, submitted)
        contents.append((competing.folder / "0001.json").read_bytes())

    monkeypatch.setattr(binder_checks, "write_new", race)
    with pytest.raises(StoreConflict):
        ledger.record(uuid4(), 0, finding(1, "present"))
    assert contents == [(ledger.folder / "0001.json").read_bytes()]
    history = ledger.read()
    assert history.revision == 1 and history.checks[0].command_id == winner
    assert history.checks[0].check == submitted


def test_a_stale_device_or_changed_actor_cannot_reuse_a_group(tmp_path, target):
    ledger = BinderLedger(tmp_path, target, (2,))
    ledger.record(uuid4(), 0, finding(1, "missing", reason="missing"))
    changed = target.expected_context.model_copy(update={"actor_sid": "S-1-5-21-1-2-3-102"})
    for values in ({"device_id": uuid4()}, {"expected_context": changed}, {"job_id": uuid4().hex}):
        other = BinderLedger(tmp_path, target.model_copy(update=values), (2,))
        with pytest.raises(StoreConflict):
            other.read()
        with pytest.raises(StoreConflict):
            other.record(uuid4(), 1, finding(1, "present"))
    assert ledger.read().revision == 1


@pytest.mark.parametrize("pages", ["", "0", "01", "2-1", "1,1", "1-3,3", "7", "1, 3", "1-5,2", "a"])
def test_incorrect_page_ranges_do_not_create_checks(tmp_path, target, pages):
    ledger = BinderLedger(tmp_path, target, (6,))
    with pytest.raises((ValueError, ValidationError)):
        ledger.record(uuid4(), 0, finding(1, "partial", pages=pages))
    assert ledger.read().revision == 0


def test_missing_packet_excess_pages_and_free_text_are_never_accepted(tmp_path, target):
    ledger = BinderLedger(tmp_path, target, (3,))
    with pytest.raises(ValueError):
        ledger.record(uuid4(), 0, finding(2, "present"))
    with pytest.raises(ValueError):
        ledger.record(uuid4(), 0, finding(1, "missing", pages="1"))
    with pytest.raises(ValueError):
        ledger.record(uuid4(), 0, finding(1, "partial", pages="1-3"))
    with pytest.raises(ValidationError):
        finding(1, "unknown", reason="unreviewed payload")
    with pytest.raises(ValidationError):
        BinderFinding(**(finding(1, "present").model_dump() | {"checker": "unsafe/initials"}))
    assert ledger.read().revision == 0


def test_history_pages_stay_bounded_and_a_damaged_check_blocks_overwrite(tmp_path, target):
    ledger = BinderLedger(tmp_path, target, (1,))
    for revision in range(22):
        ledger.record(uuid4(), revision, finding(1, "present"))
    newest = ledger.read()
    older = ledger.read(newest.before)
    assert len(newest.checks) == 20
    assert [row.revision for row in older.checks] == [2, 1] and older.before is None
    damaged = next(tmp_path.rglob("0022.json"))
    damaged.write_bytes(b"{}")
    with pytest.raises(StoreConflict):
        ledger.read()
    with pytest.raises(StoreConflict):
        ledger.record(uuid4(), 22, finding(1, "unknown"))
    assert damaged.read_bytes() == b"{}"


def test_book_checks_require_the_actual_claim_and_never_issue_a_second_one(tmp_path, target):
    actor = SimpleNamespace(sid=target.expected_context.actor_sid)
    artifact = {"artifact_id": target.artifact_id, "sha256": target.sha256, "page_count": 1}
    retained = {"delivery_mode": "print", "originals": [{"artifact": artifact}, {"artifact": {"page_count": 4}}]}
    service = Mock(spec=ReportService)
    service._downloads = BoundedSemaphore()
    service._jobs = Mock()
    service._jobs.generated.return_value = object(), retained
    service._execution = Mock()
    service._execution.directory.return_value = tmp_path
    service.binder_ledger.side_effect = lambda *args: ReportService.binder_ledger(service, *args)
    identity = target.model_dump(mode="json")
    claim = target.model_dump(mode="json", exclude={"kind"}) | {"version": 1, "actor_sid": actor.sid}
    original = json.dumps(claim, sort_keys=True, separators=(",", ":")).encode()
    (tmp_path / "print-claim.json").write_bytes(original)

    def submit(selected, check):
        body = {"target": selected, "expected_revision": 0, "check": check.model_dump(mode="json")}
        request = ServiceRequest(
            "POST", "/operations/binder-check", json.dumps(body).encode(), "application/json", CONTRACT, "", str(uuid4())
        )
        request.validate()
        return execute_binder(service, actor, target.expected_context, request)

    note = finding(2, "partial", pages="2-3", reason="damage")
    with pytest.raises(DocumentNotFound):
        submit(identity | {"group_id": str(uuid4())}, note)
    with pytest.raises(DocumentNotFound):
        submit(identity | {"device_id": str(uuid4())}, note)
    with pytest.raises(ContextChanged):
        submit(identity | {"expected_context": identity["expected_context"] | {"instance_id": str(uuid4())}}, note)
    with pytest.raises(Rejected):
        submit(identity, finding(2, "partial", pages="5"))
    status, response = submit(identity, note)
    assert status == 200 and response["history"]["checks"][0]["check"] == note.model_dump()
    assert (tmp_path / "print-claim.json").read_bytes() == original
    service.claim_book_print.assert_not_called()
    service._jobs.generated.side_effect = Forbidden("no longer authorized")
    with pytest.raises(Forbidden):
        submit(identity, note)
