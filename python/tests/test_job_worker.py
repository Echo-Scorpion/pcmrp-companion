"""Tests for the print-only background job worker."""

import json
import threading
from unittest.mock import MagicMock, patch

import pytest

from book_builder.job_worker import RETRY_DELAYS, PrintJobWorker
from pcmrp.db import LocalDB


@pytest.fixture
def mock_db():
    db = MagicMock()
    db.conn = MagicMock()
    return db


@pytest.fixture
def handler():
    return MagicMock(return_value={"pages": 5})


def not_submitted_error():
    error = RuntimeError("Synthetic printer unavailable before submission")
    error.retry_safe = True
    error.submission_state = "not_submitted"
    return error


def print_job(
    *,
    retry_count: int = 0,
    max_retries: int = 3,
    auto_retry: bool = True,
    encoded: bool = True,
) -> dict:
    data = {"file": "test.pdf", "auto_retry": auto_retry}
    return {
        "id": 42,
        "type": "print_document",
        "data": json.dumps(data) if encoded else data,
        "retry_count": retry_count,
        "max_retries": max_retries,
    }


class TestPrintJobWorker:
    def test_recovers_stale_jobs_on_init(self, mock_db, handler):
        PrintJobWorker(mock_db, handler)

        mock_db.recover_stale_print_jobs.assert_called_once()

    def test_stores_single_print_handler(self, mock_db, handler):
        worker = PrintJobWorker(mock_db, handler)

        assert worker.handler is handler
        assert worker.JOB_TYPE == "print_document"

    def test_recovery_does_not_revive_legacy_non_print_jobs(self, tmp_path, handler):
        db = LocalDB(str(tmp_path / "jobs.db"))
        try:
            print_id = db.create_job("print_document", {})
            legacy_id = db.create_job("legacy_report", {})
            db.execute("UPDATE jobs SET status = 'running', updated_at = datetime('now', '-10 minutes')")

            PrintJobWorker(db, handler)

            rows = {
                row["id"]: row["status"]
                for row in db.execute(
                    "SELECT id, status FROM jobs WHERE id IN (?, ?)",
                    (print_id, legacy_id),
                )
            }
            assert rows[print_id] == "failed"
            assert rows[legacy_id] == "running"
        finally:
            db.close()

    def test_recovery_blocks_duplicate_when_operator_managed_submission_is_unknown(self, tmp_path, handler):
        db = LocalDB(str(tmp_path / "jobs.db"))
        try:
            job_id = db.create_job(
                "print_document",
                {"pdf_path": "work-order.pdf", "auto_retry": False},
            )
            db.start_job(job_id)
            db.execute(
                "UPDATE jobs SET updated_at = datetime('now', '-10 minutes') WHERE id = ?",
                (job_id,),
            )

            PrintJobWorker(db, handler)

            job = db.get_job(job_id)
            result = json.loads(job["result"])
            assert job["status"] == "failed"
            assert result["submission_state"] == "unknown"
            assert result["retry_safe"] is False
            assert [transition["to_state"] for transition in db.get_job_transitions(job_id)] == [
                "pending",
                "running",
                "failed",
            ]
        finally:
            db.close()

    def test_stop_clears_running_flag(self, mock_db, handler):
        worker = PrintJobWorker(mock_db, handler)
        worker._running = True

        worker.stop()

        assert worker._running is False

    def test_success_completes_print_job(self, mock_db, handler):
        worker = PrintJobWorker(mock_db, handler)

        worker._process(print_job())

        handler.assert_called_once_with({"file": "test.pdf", "auto_retry": True})
        mock_db.complete_job.assert_called_once_with(42, {"pages": 5})

    def test_success_accepts_postgres_jsonb_job_data(self, mock_db, handler):
        worker = PrintJobWorker(mock_db, handler)

        worker._process(print_job(encoded=False))

        handler.assert_called_once_with({"file": "test.pdf", "auto_retry": True})
        mock_db.complete_job.assert_called_once_with(42, {"pages": 5})

    def test_failure_marks_print_job_failed(self, mock_db):
        handler = MagicMock(side_effect=RuntimeError("printer offline"))
        worker = PrintJobWorker(mock_db, handler)

        worker._process(print_job(retry_count=3))

        mock_db.fail_job.assert_called_once_with(
            42, "printer offline", details={"submission_state": "unknown", "retry_safe": False}
        )

    @patch("threading.Event.wait")
    def test_retry_requeues_with_exponential_delay(self, mock_sleep, mock_db):
        handler = MagicMock(side_effect=not_submitted_error())
        worker = PrintJobWorker(mock_db, handler)

        worker._process(print_job())

        mock_sleep.assert_called_once_with(RETRY_DELAYS[0])
        mock_db.requeue_job.assert_called_once_with(42)

    @patch("threading.Event.wait")
    def test_retry_delay_caps_at_last_value(self, mock_sleep, mock_db):
        handler = MagicMock(side_effect=not_submitted_error())
        worker = PrintJobWorker(mock_db, handler)

        worker._process(print_job(retry_count=10, max_retries=20))

        mock_sleep.assert_called_once_with(RETRY_DELAYS[-1])

    @patch("threading.Event.wait")
    def test_operator_managed_job_does_not_retry_automatically(self, mock_sleep, mock_db):
        handler = MagicMock(side_effect=RuntimeError("printer offline"))
        worker = PrintJobWorker(mock_db, handler)

        worker._process(print_job(auto_retry=False))

        mock_db.fail_job.assert_called_once_with(
            42, "printer offline", details={"submission_state": "unknown", "retry_safe": False}
        )
        mock_db.requeue_job.assert_not_called()
        mock_sleep.assert_not_called()

    @patch("threading.Event.wait")
    def test_uncertain_submission_records_evidence_and_does_not_retry(self, mock_sleep, mock_db):
        error = RuntimeError("connection dropped after submission")
        error.retry_safe = False
        error.submission_state = "unknown"
        error.spool_job_id = 417
        handler = MagicMock(side_effect=error)
        worker = PrintJobWorker(mock_db, handler)

        worker._process(print_job())

        mock_db.fail_job.assert_called_once_with(
            42,
            "connection dropped after submission",
            details={
                "retry_safe": False,
                "submission_state": "unknown",
                "spool_job_id": 417,
            },
        )
        mock_db.requeue_job.assert_not_called()
        mock_sleep.assert_not_called()

    @patch("threading.Event.wait")
    def test_loop_only_claims_print_jobs(self, mock_sleep, mock_db, handler):
        mock_db.claim_next_job.return_value = None
        worker = PrintJobWorker(mock_db, handler)
        worker._running = True

        def stop_after_poll(_delay):
            worker._running = False

        mock_sleep.side_effect = stop_after_poll
        worker._loop()

        mock_db.claim_next_job.assert_called_once_with("print_document")


def test_retry_delays_are_ascending():
    assert RETRY_DELAYS == [30, 120, 600]


def test_dry_run_does_not_interrupt_the_worker(tmp_path, monkeypatch):
    from book_builder.main import IPCHandler

    app = IPCHandler(db_path=str(tmp_path / "local.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    entered_retry = threading.Event()

    def offline(data):
        raise not_submitted_error()

    worker = PrintJobWorker(app.db, offline)
    wait = worker._stop_event.wait

    def retry_delay(seconds):
        entered_retry.set()
        return wait(seconds)

    monkeypatch.setattr(worker._stop_event, "wait", retry_delay)
    app._job_worker = worker
    job_id = app.db.create_job("print_document", {"auto_retry": True})
    monkeypatch.setattr("pcmrp.migrate_to_postgres.migrate", lambda *args, **kwargs: {"status": "success"})
    try:
        worker.start()
        assert entered_retry.wait(5)
        before = app.db.get_job_transitions(job_id)
        assert app.db.get_job(job_id)["status"] == "failed"
        assert app.handle_run_migration({"connection_string": "synthetic", "dry_run": True})["status"] == "success"
        assert app.db.get_job(job_id)["status"] == "failed"
        assert app.db.get_job_transitions(job_id) == before
    finally:
        app.close()


def test_finished_worker_can_restart_after_a_failed_drain(tmp_path, monkeypatch):
    from book_builder.main import IPCHandler

    app = IPCHandler(db_path=str(tmp_path / "local.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    finished = threading.Event()
    old_worker = PrintJobWorker(app.db, lambda data: {})
    old_worker._thread = threading.Thread(target=lambda: None)
    old_worker._thread.start()
    old_worker._thread.join()
    app._job_worker = old_worker
    monkeypatch.setattr(app, "_execute_print_job", lambda data: finished.set() or {"success": True})
    job_id = app.db.create_job("print_document", {"auto_retry": False})
    try:
        app._ensure_job_worker()
        assert finished.wait(5)
        assert app._job_worker.stop()
        assert app.db.get_job(job_id)["status"] == "completed"
    finally:
        app.close()
