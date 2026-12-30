"""A blocked OS launch cannot block the coordinator or publish late output."""

import json
import sys
import time
from pathlib import Path
from threading import Event
from uuid import uuid4

import pytest

from pilot_tests.test_report_execution import report_host  # noqa: F401


@pytest.mark.report_source
def test_terminal_receipt_does_not_release_capacity_before_its_owner_returns(
    policy_instance,
    report_host,  # noqa: F811
    tmp_path,
    monkeypatch,
):
    from book_builder.pilot import report_execution
    from book_builder.pilot.policy import Actor
    from book_builder.pilot.report_jobs import ReportBusy, ReportConflict, ReportJobs

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    prepared = jobs.prepare(actor, command_id=uuid4(), revision=1)
    runner = report_execution.ReportExecution(report_host, Path(sys.executable), tmp_path, source=True)
    release_owner, receipt_written = Event(), Event()
    original_render = runner._render_owned

    def held_after_receipt(attempt, abandoned):
        # Model the gap after the helper publishes its verified receipt but
        # before Python's owner returns. Actual Job verification is covered by
        # the native helper tests; this fixture controls the handoff precisely.
        directory = tmp_path / str(attempt.instance_id) / str(attempt.attempt_id)
        directory.mkdir(parents=True)
        (directory / "process.json").write_text(
            json.dumps(
                {
                    "identity": attempt.identity(),
                    "outcome": "exited",
                    "jobEmpty": True,
                    "forcedStop": False,
                    "exitCode": 0,
                }
            )
        )
        receipt_written.set()
        assert release_owner.wait(5), "Test did not release its Report owner"
        raise report_execution.ReportExecutionError("cleanup_unverified")

    monkeypatch.setattr(runner, "_render_owned", held_after_receipt)
    monkeypatch.setattr(report_execution, "SUPERVISION_SECONDS", 0.1)
    with jobs.worker() as worker:
        try:
            worker.execute_next(runner)
            assert receipt_written.is_set()
            assert jobs.read(actor, prepared.report_id).state == "uncertain"
            assert not worker.reconcile(runner)
            with pytest.raises(ReportConflict, match="cleanup_required"):
                jobs.retry(actor, prepared.report_id, command_id=uuid4(), expected_revision=3)
            with pytest.raises(ReportBusy):
                jobs.prepare(actor, command_id=uuid4(), revision=1)
        finally:
            release_owner.set()
        deadline = time.monotonic() + 3
        while not worker.reconcile(runner) and time.monotonic() < deadline:
            time.sleep(0.01)
        reconciled = jobs.read(actor, prepared.report_id)
        assert reconciled.state == "failed"
        monkeypatch.setattr(runner, "_render_owned", original_render)
        monkeypatch.setattr(report_execution, "SUPERVISION_SECONDS", 28)
        # A stripped-down Windows launch may only supply SystemRoot. The
        # retried render must still reach its owned helper and return a PDF.
        monkeypatch.delenv("ProgramData", raising=False)
        jobs.retry(actor, prepared.report_id, command_id=uuid4(), expected_revision=reconciled.state_revision)
        worker.execute_next(runner)
        assert jobs.read(actor, prepared.report_id).state == "completed"
        assert jobs.download(actor, prepared.report_id).content.startswith(b"%PDF")


def test_late_process_creation_keeps_report_uncertain_and_closes_owned_pipe(report_host, tmp_path, monkeypatch):  # noqa: F811
    from book_builder.pilot import report_execution
    from book_builder.pilot.report_attempt import ReportAttempt

    real_start = report_execution.subprocess.Popen
    start_entered = Event()
    release_start = Event()

    def held_start(*args, **kwargs):
        start_entered.set()
        assert release_start.wait(3), "Test did not release its synthetic launch gate"
        return real_start(*args, **kwargs)

    monkeypatch.setattr(report_execution, "SUPERVISION_SECONDS", 0.1, raising=False)
    monkeypatch.setattr(report_execution.subprocess, "Popen", held_start)
    runner = report_execution.ReportExecution(report_host, Path(sys.executable), tmp_path, source=True)
    attempt = ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), {"synthetic": "held launch"})
    start = time.monotonic()
    try:
        with pytest.raises(report_execution.ReportExecutionError, match="cleanup_unverified"):
            runner.render(attempt)
        assert start_entered.is_set() and time.monotonic() - start < 1
        assert not runner.cleanup_verified(attempt)
    finally:
        release_start.set()
    deadline = time.monotonic() + 8
    receipts = []
    while time.monotonic() < deadline:
        receipts = list(tmp_path.glob("*/*/process.json"))
        if receipts and runner.cleanup_verified(attempt):
            break
        time.sleep(0.02)
    assert receipts, "Late-created helper did not leave its cleanup receipt"
    receipt = json.loads(receipts[0].read_text())
    assert receipt["jobEmpty"] and receipt["outcome"] == "coordinator_lost"
    assert runner.cleanup_verified(attempt)
