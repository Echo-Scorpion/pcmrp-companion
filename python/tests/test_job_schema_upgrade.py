"""Opening an older profile must migrate delivery columns before indexing them."""

import sqlite3

import pytest

from pcmrp.db import LocalDB


@pytest.mark.parametrize("has_identity_column", [False, True])
def test_legacy_jobs_upgrade_preserves_history_and_enables_delivery(tmp_path, has_identity_column):
    path = tmp_path / "overrides.db"
    with sqlite3.connect(path) as conn:
        conn.executescript("""
            CREATE TABLE jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                type TEXT NOT NULL, priority INTEGER DEFAULT 0,
                status TEXT DEFAULT 'pending', data TEXT NOT NULL, result TEXT,
                retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                started_at DATETIME, completed_at DATETIME
            );
            INSERT INTO jobs(id,type,status,data,result)
                VALUES (7,'print_document','completed','{"legacy":true}','{"success":true}');
        """)
        if has_identity_column:
            conn.execute("ALTER TABLE jobs ADD COLUMN idempotency_key TEXT")

    for _ in range(2):
        db = LocalDB(str(path))
        try:
            old = dict(db.conn.execute("SELECT * FROM jobs WHERE id=7").fetchone())
            assert (old["status"], old["data"], old["result"]) == (
                "completed", '{"legacy":true}', '{"success":true}',
            )
            assert old["idempotency_key"] is None and old["parent_job_id"] is None
            parent = db.create_job("production_document_delivery", {}, idempotency_key="upgrade-parent")
            assert db.create_job("production_document_delivery", {}, idempotency_key="upgrade-parent") == parent
            child = db.create_job("print_document", {}, idempotency_key="upgrade-child", parent_job_id=parent)
            assert db.get_job(child)["parent_job_id"] == parent
            indexes = {row[1] for row in db.conn.execute("PRAGMA index_list(jobs)")}
            assert {"idx_jobs_idempotency", "idx_jobs_parent"} <= indexes
        finally:
            db.close()
