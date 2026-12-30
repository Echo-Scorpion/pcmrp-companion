from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.book_api import BookStatusQuery
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.report_service import ReportService


@pytest.fixture
def service(tmp_path):
    return ReportService(
        SimpleNamespace(instance_id=uuid4()),
        source_instance=uuid4(),
        generations=tmp_path,
        execution=Mock(spec=DocumentExecution),
        boot_id=uuid4(),
    )


@pytest.mark.parametrize("invalid", [-1, 751, True, "100", 0.5])
def test_only_bounded_integers_can_request_a_wait(invalid):
    with pytest.raises(ValidationError):
        BookStatusQuery(job_id=uuid4().hex, wait_ms=invalid)


def test_idle_coordinator_waits_for_notification_and_retains_a_slow_recovery_scan(service, monkeypatch):
    signal = service._admitted
    intervals = []

    def record(timeout):
        intervals.append((timeout, signal.is_set()))

    monkeypatch.setattr(signal, "wait", record)
    service.wait_for_admission()
    monkeypatch.setattr(service._jobs, "admit", lambda *_args, **_kwargs: SimpleNamespace(state="queued"))
    service.admit("operator", object())
    service.wait_for_admission()
    assert all(0.5 <= interval <= 1 for interval, _ in intervals)
    assert [signaled for _, signaled in intervals] == [False, True]
    assert not signal.is_set()


def test_one_waiter_wakes_after_finish_and_reads_the_durable_state_again(service, monkeypatch):
    selected, other = uuid4(), uuid4()
    first_read = Event()
    finished = Event()
    observations = []

    def read(actor, job_id, *, document_kind):
        observations.append((actor, job_id, document_kind))
        first_read.set()
        return SimpleNamespace(operation="prepare", state="completed" if finished.is_set() else "running")

    monkeypatch.setattr(service, "read", read)
    monkeypatch.setattr(service, "_confirm_owner", lambda: None)
    monkeypatch.setattr(service._jobs, "finish", lambda attempt: finished.set())
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(service.wait_for_book, "owner", selected, 750)
        assert first_read.wait(timeout=1)
        assert service.wait_for_book("second", other, 750).state == "running"
        service._wake_book_reader(other)
        assert not pending.done()
        service._finish(SimpleNamespace(job_id=selected))
        assert pending.result(timeout=1).state == "completed"
    assert observations == [("owner", selected, "book"), ("second", other, "book"), ("owner", selected, "book")]


def test_completion_wakeup_rechecks_revoked_access_even_if_it_precedes_wait(service, monkeypatch):
    job = uuid4()
    calls = []

    def read(actor, job_id, *, document_kind):
        calls.append((actor, job_id, document_kind))
        if len(calls) == 2:
            raise PermissionError("revoked")
        service._wake_book_reader(job)
        return SimpleNamespace(operation="prepare", state="queued")

    monkeypatch.setattr(service, "read", read)
    with pytest.raises(PermissionError, match="revoked"):
        service.wait_for_book("owner", job, 750)
    assert calls == [("owner", job, "book")] * 2
    assert service._book_waiter is None


@pytest.mark.parametrize("until_components", [False, True])
def test_in_progress_browse_wakes_only_a_reader_waiting_for_components(service, monkeypatch, until_components):
    job = uuid4()
    first_read = Event()

    def read(*_, **__):
        first_read.set()
        return SimpleNamespace(operation="prepare", state="running")

    monkeypatch.setattr(service, "read", read)
    with ThreadPoolExecutor(max_workers=1) as pool:
        waiting = pool.submit(service.wait_for_book, "owner", job, 750, until_components=until_components)
        assert first_read.wait(1)
        service._wake_book_reader(job, components_ready=True)
        if not until_components:
            assert not waiting.done()
            service._wake_book_reader(job)
        assert waiting.result(timeout=1).state == "running"


@pytest.mark.parametrize("fields", [{"wait_for": "ready"}, {"wait_for": "components"}, {"wait_for": "completion"}])
def test_in_progress_browse_requires_a_valid_milestone_and_component_selection(fields):
    with pytest.raises(ValidationError):
        BookStatusQuery(job_id=uuid4().hex, **fields)


@pytest.mark.parametrize(
    "operation,state",
    [("prepare", "uncertain"), ("prepare", "failed"), ("prepare", "cancelled"), ("generate", "running")],
)
def test_ineligible_states_return_without_waiting_or_substituting_a_review(service, monkeypatch, operation, state):
    job = SimpleNamespace(operation=operation, state=state)
    read = Mock(return_value=job)
    monkeypatch.setattr(service, "read", read)
    assert service.wait_for_book("owner", uuid4(), 750) is job
    read.assert_called_once()
