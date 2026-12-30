"""Actual native coordinator adapter, separate from installed/runtime admission."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_report_document_inputs import retained as retained

from book_builder.service.document_execution import DocumentExecution, DocumentExecutionError


@pytest.fixture
def execution(tmp_path):
    import os
    import sys

    if os.name != "nt" or not HOST.is_file():
        pytest.skip("Built native document host required")
    workspace = tmp_path / "owned-documents"
    workspace.mkdir()
    owner = DocumentExecution(HOST, Path(sys.executable), workspace, source_entry=ENTRY)
    try:
        yield owner
    finally:
        owner.close()


def test_coordinator_preparation_and_reopened_cleanup_retain_exact_attempt(execution, retained):  # noqa: F811
    import sys

    attempt, source, policy, _, _ = retained
    prepared = execution.execute(attempt, source, policy, policy_revision=1)
    assert prepared["view"]["preparation_id"] == attempt.job_id.hex
    assert "path" not in prepared["resource"]
    assert execution.cleanup_verified(attempt)
    reopened = DocumentExecution(HOST, Path(sys.executable), execution.workspace, source_entry=ENTRY)
    try:
        assert reopened.cleanup_verified(attempt)
        assert not reopened.cleanup_verified(replace(attempt, boot_id=uuid4()))
    finally:
        reopened.close()


def test_known_business_failure_releases_only_its_verified_capacity(execution, retained):  # noqa: F811
    attempt, source, policy, _, _ = retained
    missing = replace(attempt, command=attempt.command.model_copy(update={"sales_order": ("MISSING-ORDER",)}))
    with pytest.raises(DocumentExecutionError, match="no_units"):
        execution.execute(missing, source, policy, policy_revision=1)
    assert execution.cleanup_verified(missing)
    next_attempt = replace(attempt, job_id=uuid4(), attempt_id=uuid4())
    assert (
        execution.execute(next_attempt, source, policy, policy_revision=1)["view"]["preparation_id"]
        == next_attempt.job_id.hex
    )


def test_expired_attempt_is_stopped_without_a_source_child(execution, retained):  # noqa: F811
    attempt, source, policy, _, _ = retained
    expired = replace(attempt, deadline=datetime.now(UTC) - timedelta(seconds=1))
    with pytest.raises(DocumentExecutionError, match="deadline_exceeded"):
        execution.execute(expired, source, policy, policy_revision=1)
    assert execution.cleanup_verified(expired)
    assert not (execution.directory(expired) / "started.json").exists()


def test_changed_completion_cannot_be_returned_as_a_preparation(execution, retained, monkeypatch):  # noqa: F811
    from book_builder.service import document_execution

    attempt, source, policy, _, _ = retained

    def corrupted(*_):
        raise ValueError("Synthetic changed completion")

    with monkeypatch.context() as patch:
        patch.setattr(document_execution, "_completed", corrupted)
        with pytest.raises(DocumentExecutionError, match="invalid_result"):
            execution.execute(attempt, source, policy, policy_revision=1)
    assert execution.cleanup_verified(attempt)


def test_closed_owner_reports_definite_no_launch_for_fresh_work(execution, retained):  # noqa: F811
    attempt, source, policy, _, _ = retained
    execution.close()
    with pytest.raises(DocumentExecutionError, match="worker_lost") as rejection:
        execution.execute(attempt, source, policy, policy_revision=1)
    assert rejection.value.no_launch is True
    assert not list(execution.workspace.iterdir())


def test_receipt_check_does_not_wait_for_the_next_worker_and_shutdown_owns_the_slot(
    execution,
    retained,  # noqa: F811
    monkeypatch,
):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from book_builder.service import document_execution

    attempt, source, policy, _, _ = retained
    starting, finish_start, entered_close = Event(), Event(), Event()
    closed = []

    class SlowStart:
        def __init__(self, *_):
            starting.set()
            assert finish_start.wait(15)

        def close(self):
            closed.append(self)

    def shutdown():
        entered_close.set()
        execution.close()

    # Start the first attempt cold. Only the replacement slot stalls.
    execution._prewarm_documents = True
    monkeypatch.setattr(document_execution, "DocumentStandby", SlowStart)
    with ThreadPoolExecutor(max_workers=2) as pool:
        try:
            execution.execute(attempt, source, policy, policy_revision=1)
            assert starting.wait(5)
            verified = pool.submit(execution.cleanup_verified, attempt)
            assert verified.result(timeout=2)
            assert not finish_start.is_set()
            closing = pool.submit(shutdown)
            assert entered_close.wait(2)
            assert not closing.done() and not closed
        finally:
            finish_start.set()
        closing.result(timeout=5)
    assert len(closed) == 1 and execution.take_standby() is None
