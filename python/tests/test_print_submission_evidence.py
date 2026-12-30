"""Submission receipts survive printer cleanup and database acknowledgement errors."""

import json
import sqlite3
import sys
import threading
from unittest.mock import MagicMock

import pytest

from book_builder.document_artifact import describe_pdf
from book_builder.job_worker import PrintJobWorker
from book_builder.main import IPCHandler
from pcmrp.db import LocalDB
from tests.pdf_fixtures import write_pdf


@pytest.fixture
def print_runtime(tmp_path, monkeypatch):
    pdf = tmp_path / "packet.pdf"
    write_pdf(pdf)
    printer = MagicMock()
    printer.StartDocPrinter.return_value = 417
    printer.WritePrinter.side_effect = lambda _handle, payload: len(payload)
    monkeypatch.setitem(sys.modules, "win32print", printer)
    (tmp_path / "unavailable-source").mkdir()
    app = IPCHandler(
        pcmrp_data_path=str(tmp_path / "unavailable-source"),
        db_path=str(tmp_path / "jobs.db"),
        snapshot_db_path=str(tmp_path / "snapshot.db"),
    )
    worker = PrintJobWorker(app.db, app._execute_print_job)
    job_id = app.db.create_job(
        "print_document",
        {
            "pdf_path": str(pdf),
            "artifact": describe_pdf(str(pdf)),
            "printer_name": "Synthetic printer",
            "auto_retry": True,
        },
    )
    try:
        yield app.db, worker, printer, job_id
    finally:
        assert worker.stop(timeout=5)
        app.close()


@pytest.mark.parametrize("committed", [True, False])
def test_database_ack_failure_never_reprints_a_confirmed_submission(print_runtime, monkeypatch, committed):
    db, worker, printer, job_id = print_runtime
    complete = db.complete_job
    acknowledgement_failed = threading.Event()

    def lose_first_ack(job_id, result=None):
        if acknowledgement_failed.is_set():
            return complete(job_id, result)
        if committed:
            complete(job_id, result)
        acknowledgement_failed.set()
        raise OSError("Synthetic completion acknowledgement failure")

    monkeypatch.setattr(db, "complete_job", lose_first_ack)
    worker.start()
    assert acknowledgement_failed.wait(5)
    assert worker.stop(timeout=5)

    job = db.get_job(job_id)
    assert job["status"] == "completed"
    result = json.loads(job["result"])
    assert result["submission_state"] == "submitted"
    assert result["spool_job_id"] == 417
    assert result["retry_safe"] is False
    printer.StartDocPrinter.assert_called_once()
    assert db.claim_next_job("print_document") is None


def test_unavailable_receipt_storage_retains_evidence_and_blocks_restart_reprint(print_runtime, monkeypatch, caplog):
    db, worker, printer, job_id = print_runtime
    storage_failed = threading.Event()

    def unavailable(*_args, **_kwargs):
        storage_failed.set()
        raise OSError("Synthetic receipt storage outage")

    monkeypatch.setattr(db, "complete_job", unavailable)
    worker.start()
    assert storage_failed.wait(5)
    assert worker.stop(timeout=5)
    assert '"event": "print_receipt_unconfirmed"' in caplog.text
    assert '"spool_job_id": 417' in caplog.text
    assert '"submission_state": "submitted"' in caplog.text
    db.execute("UPDATE jobs SET updated_at = datetime('now', '-10 minutes') WHERE id = ?", (job_id,))
    db.recover_stale_print_jobs()
    assert db.get_job(job_id)["status"] == "failed"
    assert json.loads(db.get_job(job_id)["result"])["retry_safe"] is False
    assert db.claim_next_job("print_document") is None
    printer.StartDocPrinter.assert_called_once()


def test_worker_persists_byte_counts_and_cleanup_evidence_for_an_incomplete_write(print_runtime, monkeypatch):
    db, worker, printer, job_id = print_runtime
    printer.WritePrinter.side_effect = None
    printer.WritePrinter.return_value = 1
    printer.ClosePrinter.side_effect = OSError("Synthetic cleanup failure")
    fail = db.fail_job
    receipt_saved = threading.Event()

    def record_failure(*args, **kwargs):
        fail(*args, **kwargs)
        receipt_saved.set()

    monkeypatch.setattr(db, "fail_job", record_failure)
    worker.start()
    assert receipt_saved.wait(5)
    assert worker.stop(timeout=5)
    result = json.loads(db.get_job(job_id)["result"])
    assert result["bytes_written"] == 1
    assert result["bytes_expected"] > 1
    assert result["cleanup_warnings"] == ["ClosePrinter: Synthetic cleanup failure"]
    assert result["submission_state"] == "unknown"
    assert result["spool_job_id"] == 417
    assert result["retry_safe"] is False
    assert db.claim_next_job("print_document") is None
    printer.StartDocPrinter.assert_called_once()


@pytest.mark.parametrize("committed", [True, False])
def test_failure_receipt_storage_error_stops_claims_and_preserves_evidence(
    print_runtime, monkeypatch, caplog, committed
):
    db, worker, printer, job_id = print_runtime
    printer.WritePrinter.side_effect = OSError("Synthetic submission failure")
    fail = db.fail_job
    storage_failed = threading.Event()

    def unavailable(*args, **kwargs):
        if committed:
            fail(*args, **kwargs)
        storage_failed.set()
        raise OSError("Synthetic failure receipt outage")

    monkeypatch.setattr(db, "fail_job", unavailable)
    worker.start()
    assert storage_failed.wait(5)
    assert worker.stop(timeout=5)
    assert '"event": "print_receipt_unconfirmed"' in caplog.text
    assert '"spool_job_id": 417' in caplog.text
    assert '"submission_state": "unknown"' in caplog.text
    assert "Synthetic submission failure" in caplog.text
    assert db.get_job(job_id)["status"] == ("failed" if committed else "running")
    assert db.claim_next_job("print_document") is None
    printer.StartDocPrinter.assert_called_once()


@pytest.mark.parametrize("recover_stale", [False, True])
def test_sqlite_failure_receipt_rolls_back_when_transition_cannot_be_saved(tmp_path, recover_stale):
    writer = LocalDB(str(tmp_path / "jobs.db"))
    reader = writer.open_connection()
    try:
        job_id = writer.create_job("print_document", {})
        writer.claim_next_job("print_document")
        writer.execute("UPDATE jobs SET updated_at = '2000-01-01 00:00:00' WHERE id = ?", (job_id,))
        writer.execute(
            "CREATE TRIGGER reject_failure BEFORE INSERT ON job_transitions "
            "WHEN NEW.to_state = 'failed' BEGIN SELECT RAISE(ABORT, 'Synthetic transition failure'); END"
        )
        with pytest.raises(sqlite3.IntegrityError, match="Synthetic transition failure"):
            if recover_stale:
                writer.recover_stale_print_jobs()
            else:
                writer.fail_job(job_id, "Uncertain submission", details={"retry_safe": False})
        assert reader.get_job(job_id)["status"] == "running"
        assert writer.get_job(job_id)["status"] == "running"
        assert writer.get_job(job_id)["result"] is None
    finally:
        reader.close()
        writer.close()


def test_unstructured_handler_error_after_submission_cannot_authorize_automatic_retry(print_runtime, monkeypatch):
    db, worker, printer, job_id = print_runtime
    execute = worker.handler
    receipt_saved = threading.Event()
    fail = db.fail_job

    def lose_result(data):
        execute(data)
        raise RuntimeError("Synthetic unstructured result error")

    def save_failure(*args, **kwargs):
        fail(*args, **kwargs)
        receipt_saved.set()

    worker.handler = lose_result
    monkeypatch.setattr(db, "fail_job", save_failure)
    worker.start()
    assert receipt_saved.wait(5)
    assert worker.stop(timeout=5)
    job = db.get_job(job_id)
    assert job["status"] == "failed"
    result = json.loads(job["result"])
    assert result["submission_state"] == "unknown"
    assert result["retry_safe"] is False
    assert db.claim_next_job("print_document") is None
    printer.StartDocPrinter.assert_called_once()
