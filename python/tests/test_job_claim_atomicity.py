"""Independent SQLite connections must share one atomic job claim."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from pcmrp.db import LocalDB


class ControlledConnection:
    def __init__(self, connection, *, barrier=None, fail_transition=False):
        self.connection = connection
        self.barrier = barrier
        self.fail_transition = fail_transition

    def __getattr__(self, name):
        return getattr(self.connection, name)

    def __enter__(self):
        self.connection.__enter__()
        return self

    def __exit__(self, *args):
        return self.connection.__exit__(*args)

    def execute(self, sql, *args):
        normalized = " ".join(sql.lower().split())
        if normalized.startswith("update jobs set status = 'running'") and self.barrier is not None:
            self.barrier.wait(timeout=10)
        if normalized.startswith("insert into job_transitions") and self.fail_transition:
            raise sqlite3.OperationalError("Synthetic transition failure")
        return self.connection.execute(sql, *args)


def test_independent_connections_claim_pending_job_only_once(tmp_path):
    first = LocalDB(str(tmp_path / "jobs.db"))
    second = first.open_connection()
    try:
        job_id = first.create_job("production_document_preparation", {"selection": "synthetic"}, max_retries=0)
        barrier = Barrier(2)
        first.conn = ControlledConnection(first.conn, barrier=barrier)
        second.conn = ControlledConnection(second.conn, barrier=barrier)
        with ThreadPoolExecutor(max_workers=2) as executor:
            attempts = [executor.submit(database.start_job, job_id) for database in (first, second)]
            claims = [attempt.result(timeout=15) for attempt in attempts]
        assert sum(claim is not None for claim in claims) == 1
        running = [event for event in first.get_job_transitions(job_id) if event["to_state"] == "running"]
        assert len(running) == 1
    finally:
        second.close()
        first.close()


def test_claim_transition_failure_rolls_back_pending_job(tmp_path):
    database = LocalDB(str(tmp_path / "jobs.db"))
    try:
        job_id = database.create_job("production_document_preparation", {"selection": "synthetic"}, max_retries=0)
        before = database.get_job_transitions(job_id)
        original = database.conn
        database.conn = ControlledConnection(original, fail_transition=True)
        with pytest.raises(sqlite3.OperationalError, match="Synthetic transition"):
            database.start_job(job_id)
        assert database.get_job(job_id)["status"] == "pending"
        assert database.get_job_transitions(job_id) == before
        database.conn = original
        assert database.start_job(job_id)["status"] == "running"
    finally:
        database.close()
