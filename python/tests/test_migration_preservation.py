"""SQLite profile migration must preserve values and the previous target on failure."""

import json
import os
import sqlite3
import threading

import psycopg
import pytest

from book_builder.main import IPCHandler
from pcmrp.db import LocalDB
from pcmrp.migrate_to_postgres import MigrationError, migrate
from tests.test_inventory_observation_recovery import reject_history
from tests.test_postgres import _pg_available, pg  # noqa: F401
from tests.test_production_planning_baseline import planning_handler  # noqa: F401

pytestmark = pytest.mark.skipif(not _pg_available, reason="PostgreSQL not available")


def test_migration_recovers_observations_before_backup_and_preserves_receipt(pg, planning_handler):  # noqa: F811
    handler = planning_handler
    part = handler.reader._tables["PARTMAST"][0]
    part_number = part["PARTNO"]
    part["ONHAND"] = float(part.get("ONHAND", 0)) + 7
    with reject_history(handler._local_db):
        result = handler.handle_request("refresh_data", {})
        assert result["observation_status"] == "pending"
        with pytest.raises(RuntimeError, match="Database change is paused"):
            handler.handle_run_migration({"connection_string": os.environ["PCMRP_PG_TEST_CONNINFO"]})
    assert not handler._local_db.get_config("db_migration_handoff")
    result = handler.handle_run_migration({"connection_string": os.environ["PCMRP_PG_TEST_CONNINFO"]})
    assert result["status"] == "success"
    assert result["connected"] is True
    assert [row["delta"] for row in handler.db.get_inventory_history(part_number)] == [7]
    assert handler.db.execute("SELECT state FROM inventory_observation_batches") == [{"state": "applied"}]
    assert handler._pcmrp_snapshot.recover_observations()["observation_status"] == "applied"
    assert [row["delta"] for row in handler.db.get_inventory_history(part_number)] == [7]


@pytest.mark.parametrize("kind", ["individual", "book"])
def test_migration_preserves_reviewed_document_inputs(pg, planning_handler, tmp_path, kind):  # noqa: F811
    from pathlib import Path

    from pypdf import PdfReader

    from tests.test_print_resolution import drawing

    handler = planning_handler
    source = drawing(tmp_path / "ASSY-FRAME.pdf", "REVIEWED BEFORE MIGRATION")
    handler.db.set_config("drawings_path", str(tmp_path))
    request = (
        {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
        if kind == "individual"
        else {"aerials": ["UTLN1000"], "sections": {"checklist": False}}
    )
    checked = handler.handle_request("preflight_check", request)
    result = handler.handle_run_migration({"connection_string": os.environ["PCMRP_PG_TEST_CONNINFO"]})
    assert result["connected"] is True
    source.unlink()
    handler.db.set_override("ASSY-FRAME", ticket_type="FAB", has_print=False)
    delivery = handler.handle_request(
        "deliver_individual_work_orders" if kind == "individual" else "deliver_production_book",
        {
            **request,
            "delivery_mode": "pdf",
            "idempotency_key": "prepared-before-migration",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert delivery["status"] == "completed", delivery
    assert Path(delivery["preparation_resource"]["path"]).is_file()
    text = "\n".join(
        page.extract_text()
        for page in PdfReader(delivery["merged_path" if kind == "individual" else "output_path"]).pages
    )
    assert "REVIEWED BEFORE MIGRATION" in text
    assert "\nWELD\n" in text
    if kind == "individual":
        assert delivery["packets"][0]["qty"] == 3


@pytest.mark.parametrize("pending_side", ["source", "target"])
@pytest.mark.parametrize("history_committed", [False, True])
def test_direct_migration_keeps_pending_evidence_on_either_side(pg, tmp_path, pending_side, history_committed):  # noqa: F811
    from pcmrp.postgres import PostgresBackend

    source = LocalDB(str(tmp_path / "observation-migration.db"))
    target = PostgresBackend(os.environ["PCMRP_PG_TEST_CONNINFO"], auto_migrate=False)
    batch = {
        "batch_id": "pending-batch",
        "origin_id": "synthetic-origin",
        "replica_id": "synthetic-replica",
        "prior_publication_id": None,
        "snapshot_time": "2026-09-17T12:00:00",
        "changes_json": json.dumps([["MIGRATION-PART", "onhand", 1, 4, 3, "2026-09-17T12:00:00"]]),
    }
    owner = source if pending_side == "source" else target
    try:
        owner.stage_inventory_observation(batch)
        if history_committed:
            owner.finish_inventory_observation(batch["batch_id"], published=True)
        with pytest.raises(MigrationError, match="Recover pending inventory observations"):
            migrate(source.db_path, os.environ["PCMRP_PG_TEST_CONNINFO"])
        assert owner.get_inventory_observation("pending-batch")["acknowledged_at"] is None
        assert len(owner.get_inventory_history("MIGRATION-PART")) == int(history_committed)
    finally:
        source.close()
        target.close()


def test_history_only_migration_locks_empty_target_journal(pg, tmp_path, monkeypatch):  # noqa: F811
    import pcmrp.migrate_to_postgres as migration

    source = LocalDB(str(tmp_path / "history-only.db"))
    check = migration._check_dependency_coverage

    def concurrent_stage(conn, tables):
        check(conn, tables)
        with psycopg.connect(os.environ["PCMRP_PG_TEST_CONNINFO"]) as writer:
            writer.execute("SET LOCAL lock_timeout = '100ms'")
            with pytest.raises(psycopg.errors.LockNotAvailable):
                writer.execute(
                    "INSERT INTO inventory_observation_batches "
                    "(batch_id,origin_id,replica_id,snapshot_time,changes_json) VALUES ('race','origin','replica','now','[]')"
                )
            writer.rollback()

    try:
        monkeypatch.setattr(migration, "_check_dependency_coverage", concurrent_stage)
        assert (
            migration.migrate(source.db_path, os.environ["PCMRP_PG_TEST_CONNINFO"], table_names={"inventory_changes"})[
                "status"
            ]
            == "success"
        )
    finally:
        source.close()


def test_reconnect_returns_to_database_owning_published_pending_batch(pg, planning_handler):  # noqa: F811
    from pcmrp.postgres import PostgresBackend

    handler = planning_handler
    server = PostgresBackend(os.environ["PCMRP_PG_TEST_CONNINFO"], auto_migrate=False)
    handler._replace_backend(server)
    part = handler.reader._tables["PARTMAST"][0]
    part["ONHAND"] = float(part.get("ONHAND", 0)) + 5
    with reject_history(server):
        assert handler.handle_request("refresh_data", {})["observation_status"] == "pending"
        with pytest.raises(RuntimeError, match="does not hold the pending"):
            handler._replace_backend(handler._local_db)
        assert handler.db is server
    # Reproduce restart with unavailable server: local fallback must preserve
    # the marker, then allow the exact original database to recover it.
    handler.db = handler._local_db
    assert handler._pcmrp_snapshot.recover_observations()["observation_status"] == "pending"
    handler._replace_backend(server)
    assert handler.db is server
    assert handler.snapshot.pending_observation_id() is None
    assert [row["delta"] for row in server.get_inventory_history(part["PARTNO"])] == [5]


@pytest.fixture(autouse=True)
def fresh_migration_target(pg):  # noqa: F811
    """Each migration starts from an independent synthetic target, including seeds."""
    with pg.connection() as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
    pg.run_migrations()


def test_reconnect_rebinds_warmed_document_generation_and_delivery_owners(pg, planning_handler):  # noqa: F811
    from pathlib import Path

    from psycopg.conninfo import conninfo_to_dict
    from pypdf import PdfReader

    handler = planning_handler
    request = {
        "idempotency_key": "local-generation-before-reconnect",
        "delivery_mode": "pdf",
        "items": [{"part_number": "ASSY-FRAME", "qty": 3}],
    }
    checked = handler.handle_request("preflight_check", request)
    first = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **request,
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert first["status"] == "completed"
    original = Path(first["merged_path"]).read_bytes()
    assert "\nWELD\n" in PdfReader(first["merged_path"]).pages[0].extract_text()
    document_params = {"aerials": ["UTLN1000"], "sections": {"checklist": False}, "delivery_mode": "pdf"}
    checked = handler.handle_request("preflight_check", document_params)
    local_book = handler.handle_request(
        "deliver_production_book",
        {
            **document_params,
            "idempotency_key": "local-book-before-reconnect",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    local_report = handler.handle_request("generate_make_report", document_params)
    assert handler.handle_request("get_production_orders_data", document_params)["items"][0]["ticket_type"] == "WELD"
    retained = {
        result["output_path"]: Path(result["output_path"]).read_bytes() for result in (local_book, local_report)
    }
    local_jobs = handler._local_db.list_jobs()
    # A populated synthetic server is the configured authority after reconnect.
    with pg.connection() as conn:
        conn.execute("INSERT INTO overrides (part_number, ticket_type) VALUES ('ASSY-FRAME', 'FAB')")
    connection = conninfo_to_dict(os.environ["PCMRP_PG_TEST_CONNINFO"])
    for key, option in {
        "db_host": "host",
        "db_port": "port",
        "db_name": "dbname",
        "db_user": "user",
        "db_password": "password",
    }.items():
        # The handler's fixture-local SQLite settings must also support SCRAM
        # test clusters. This is the generated test password, never a keyring.
        handler.handle_request("set_config", {"key": key, "value": connection.get(option, "")})
    assert handler.handle_request("reconnect_database", {})["connected"] is True

    checked = handler.handle_request("preflight_check", request)
    second = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **request,
            "idempotency_key": "server-generation-after-reconnect",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert second["status"] == "completed"
    assert "\nFAB\n" in PdfReader(second["merged_path"]).pages[0].extract_text()
    evidence = handler.handle_request("get_production_document_delivery", {"delivery_id": second["delivery_id"]})
    assert [event["to_state"] for event in evidence["events"]] == ["pending", "running", "completed"]
    with pg.connection() as conn:
        assert conn.execute("SELECT status FROM jobs WHERE id = %s", (second["delivery_id"],)).fetchone() == {
            "status": "completed"
        }
    checked = handler.handle_request("preflight_check", document_params)
    server_book = handler.handle_request(
        "deliver_production_book",
        {
            **document_params,
            "idempotency_key": "server-book-after-reconnect",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    server_report = handler.handle_request("generate_make_report", document_params)
    assert handler.handle_request("get_production_orders_data", document_params)["items"][0]["ticket_type"] == "FAB"
    assert server_book["status"] == "completed"
    for result in (server_book, server_report):
        text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
        assert "\nFAB\n" in text
    assert handler._local_db.list_jobs() == local_jobs
    assert Path(first["merged_path"]).read_bytes() == original
    assert all(Path(path).read_bytes() == contents for path, contents in retained.items())


def test_migration_preserves_type_and_part_lead_times(pg, tmp_path):  # noqa: F811
    source = tmp_path / "local.db"
    db = LocalDB(str(source))
    try:
        db.conn.execute("UPDATE part_types SET default_lead_time_days = 17 WHERE name = 'WELD'")
        db.conn.commit()
        db.set_part_lead_override("SYN-PART", 2.5)
        result = migrate(
            str(source), os.environ["PCMRP_PG_TEST_CONNINFO"], table_names={"part_types", "part_lead_overrides"}
        )
        assert result["status"] == "success"
        with pg.connection() as conn:
            assert (
                conn.execute("SELECT default_lead_time_days FROM part_types WHERE name = 'WELD'").fetchone()[
                    "default_lead_time_days"
                ]
                == 17
            )
            assert (
                conn.execute("SELECT lead_days FROM part_lead_overrides WHERE part_number = 'SYN-PART'").fetchone()[
                    "lead_days"
                ]
                == 2.5
            )
    finally:
        db.close()


def test_failed_migration_retains_existing_target_rows(pg, tmp_path):  # noqa: F811
    source = tmp_path / "local.db"
    db = LocalDB(str(source))
    try:
        db.set_override("SYN-BAD", ticket_type="WELD")
        db.conn.execute("UPDATE overrides SET updated_at = 'invalid-timestamp'")
        db.conn.commit()
        with pg.connection() as conn:
            conn.execute("INSERT INTO overrides (part_number, ticket_type) VALUES ('SYN-KEEP', 'FAB')")
        with pytest.raises(MigrationError):
            migrate(str(source), os.environ["PCMRP_PG_TEST_CONNINFO"], table_names={"overrides"})
        with pg.connection() as conn:
            assert conn.execute("SELECT ticket_type FROM overrides WHERE part_number = 'SYN-KEEP'").fetchone() == {
                "ticket_type": "FAB"
            }
    finally:
        db.close()


def test_full_migration_preserves_shared_settings_and_keeps_machine_values_local(pg, tmp_path):  # noqa: F811
    source = tmp_path / "local.db"
    db = LocalDB(str(source))
    try:
        db.set_config("db_password", "SYNTHETIC-NOT-A-REAL-SECRET")
        db.set_config("pcmrp_path", "synthetic-machine-path")
        db.set_config("refresh_interval_seconds", "45")
        result = migrate(str(source), os.environ["PCMRP_PG_TEST_CONNINFO"])
        assert result["status"] == "success"
        assert result["spot_check_failures"] == []
        with pg.connection() as conn:
            rows = conn.execute("SELECT key, value FROM shared_config").fetchall()
            values = {row["key"]: row["value"] for row in rows}
        assert values["refresh_interval_seconds"] == "45"
        assert "db_password" not in values
        assert "pcmrp_path" not in values
        assert db.get_config("db_password") == "SYNTHETIC-NOT-A-REAL-SECRET"
    finally:
        db.close()


def test_failed_migration_restores_target_sequence(pg, tmp_path):  # noqa: F811
    source = tmp_path / "invalid-checklist.db"
    with sqlite3.connect(source) as conn:
        conn.execute("CREATE TABLE shortage_checklists (id INTEGER PRIMARY KEY, aerial_ids TEXT NOT NULL)")
        conn.execute(
            "CREATE TABLE shortage_checklist_items "
            "(id INTEGER PRIMARY KEY, checklist_id INTEGER NOT NULL, part_number TEXT NOT NULL)"
        )
        conn.execute("INSERT INTO shortage_checklists VALUES (1, 'SYN-SOURCE')")
        conn.execute("INSERT INTO shortage_checklist_items VALUES (1, 999, 'SYN-INVALID-PARENT')")
    with pg.connection() as conn:
        conn.execute("INSERT INTO shortage_checklists (id, aerial_ids) VALUES (100, 'SYN-KEEP')")
        conn.execute("SELECT setval('shortage_checklists_id_seq', 100)")
    with pytest.raises(MigrationError):
        migrate(
            str(source),
            os.environ["PCMRP_PG_TEST_CONNINFO"],
            table_names={"shortage_checklists", "shortage_checklist_items"},
        )
    with pg.connection() as conn:
        assert conn.execute("SELECT id FROM shortage_checklists").fetchone()["id"] == 100
        assert (
            conn.execute("INSERT INTO shortage_checklists (aerial_ids) VALUES ('SYN-NEXT') RETURNING id").fetchone()[
                "id"
            ]
            == 101
        )


def test_dry_run_reports_different_counts_without_changing_target(pg, tmp_path):  # noqa: F811
    source = tmp_path / "local.db"
    db = LocalDB(str(source))
    try:
        db.set_override("SYN-SOURCE", ticket_type="WELD")
        result = migrate(str(source), os.environ["PCMRP_PG_TEST_CONNINFO"], dry_run=True, table_names={"overrides"})
        assert result["tables"]["overrides"] == {"sqlite_count": 1, "pg_count": 0, "status": "dry_run"}
        assert result["backup_path"] == ""
        with pg.connection() as conn:
            assert conn.execute("SELECT count(*) AS n FROM overrides").fetchone()["n"] == 0
    finally:
        db.close()


def test_missing_source_table_does_not_clear_skipped_target(pg, tmp_path):  # noqa: F811
    source = tmp_path / "older-profile.db"
    with sqlite3.connect(source) as conn:
        conn.execute("CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT)")
    with pg.connection() as conn:
        conn.execute("INSERT INTO overrides (part_number, ticket_type) VALUES ('SYN-KEEP', 'FAB')")
    result = migrate(str(source), os.environ["PCMRP_PG_TEST_CONNINFO"], table_names={"overrides"})
    assert result["tables"]["overrides"]["status"] == "skipped"
    with pg.connection() as conn:
        assert conn.execute("SELECT ticket_type FROM overrides WHERE part_number = 'SYN-KEEP'").fetchone() == {
            "ticket_type": "FAB"
        }


def test_partial_migration_cannot_cascade_into_skipped_target(pg, tmp_path):  # noqa: F811
    source = tmp_path / "older-profile.db"
    with sqlite3.connect(source) as conn:
        conn.execute("CREATE TABLE shortage_checklists (id INTEGER PRIMARY KEY, aerial_ids TEXT NOT NULL)")
    with pg.connection() as conn:
        parent = conn.execute(
            "INSERT INTO shortage_checklists (aerial_ids) VALUES ('SYN-UNIT') RETURNING id"
        ).fetchone()["id"]
        conn.execute(
            "INSERT INTO shortage_checklist_items (checklist_id, part_number) VALUES (%s, 'SYN-PART')", (parent,)
        )
    with pytest.raises(MigrationError, match="shortage_checklist_items.*outside"):
        migrate(
            str(source),
            os.environ["PCMRP_PG_TEST_CONNINFO"],
            table_names={"shortage_checklists", "shortage_checklist_items"},
        )
    with pg.connection() as conn:
        assert conn.execute("SELECT checklist_id FROM shortage_checklist_items").fetchone()["checklist_id"] == parent


@pytest.mark.parametrize("customization", ["type", "config", "none"])
def test_customization_only_profile_requires_migration(pg, tmp_path, customization):  # noqa: F811
    handler = IPCHandler(db_path=str(tmp_path / "local.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    try:
        if customization == "type":
            handler._local_db.update_part_type("WELD", default_lead_time_days=17)
        elif customization == "config":
            handler._local_db.set_config("refresh_interval_seconds", "45")
        connected = handler._connect_postgres_backend(os.environ["PCMRP_PG_TEST_CONNINFO"])
        assert connected is (customization == "none")
        assert bool(handler._pending_pg_migration_message) is (customization != "none")
    finally:
        handler.close()


def test_migration_waits_for_print_completion_and_does_not_replay_local_copy(pg, tmp_path, monkeypatch):  # noqa: F811
    import pcmrp.migrate_to_postgres as migration

    handler = IPCHandler(db_path=str(tmp_path / "local.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    entered, release, migration_returned = (threading.Event() for _ in range(3))
    submissions = []
    response = {}

    def submit(data):
        entered.set()
        assert release.wait(5)
        submissions.append(data)
        return {"success": True}

    monkeypatch.setattr(handler, "_execute_print_job", submit)
    job_id = handler.db.create_job("print_document", {"synthetic": True, "auto_retry": False})
    original_backup = migration.backup_sqlite

    def backup_after_completion(path):
        assert handler._local_db.get_job(job_id)["status"] == "completed"
        return original_backup(path)

    monkeypatch.setattr(migration, "backup_sqlite", backup_after_completion)

    def run():
        try:
            response.update(handler.handle_run_migration({"connection_string": os.environ["PCMRP_PG_TEST_CONNINFO"]}))
        finally:
            migration_returned.set()

    thread = threading.Thread(target=run)
    try:
        handler._ensure_job_worker()
        assert entered.wait(5)
        thread.start()
        assert not migration_returned.wait(0.1)
        release.set()
        thread.join(15)
        assert migration_returned.is_set()
        assert response["status"] == "success", response
        assert handler.db.get_job(job_id)["status"] == "completed"
        assert len(handler.db.get_job_transitions(job_id)) == 3
        assert len(submissions) == 1
        # Simulate an offline fallback after migration, with an old pending copy.
        active = handler.db
        handler.db = handler._local_db
        handler.db.execute("UPDATE jobs SET status = 'pending' WHERE id = ?", (job_id,))
        handler._resume_durable_print_jobs()
        assert handler._job_worker is None
        with pytest.raises(RuntimeError, match="transferred"):
            handler._get_production_operations()
        handler.db = active
    finally:
        release.set()
        if thread.ident:
            thread.join(15)
        handler.close()


@pytest.mark.parametrize("lost_acknowledgement", [False, True])
def test_commit_recovery_distinguishes_rollback_from_lost_acknowledgement(
    pg,  # noqa: F811
    tmp_path,
    monkeypatch,
    lost_acknowledgement,
):
    handler = IPCHandler(db_path=str(tmp_path / "local.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    handler._local_db.update_part_type("WELD", default_lead_time_days=17)
    connect = psycopg.connect
    cs = os.environ["PCMRP_PG_TEST_CONNINFO"]

    class InterruptedCommit:
        def __init__(self, conn):
            self.conn = conn

        def __getattr__(self, name):
            return getattr(self.conn, name)

        def commit(self):
            if lost_acknowledgement:
                self.conn.commit()
                raise psycopg.OperationalError("Synthetic lost commit acknowledgement")
            raise psycopg.errors.SerializationFailure("Synthetic confirmed rollback")

    def interrupted_connect(*args, **kwargs):
        conn = connect(*args, **kwargs)
        return InterruptedCommit(conn) if kwargs.get("autocommit") is False else conn

    try:
        with monkeypatch.context() as scoped:
            scoped.setattr(psycopg, "connect", interrupted_connect)
            result = handler.handle_run_migration({"connection_string": cs})
        assert result["status"] == "failed"
        if lost_acknowledgement:
            assert handler._migration_handoff()["state"] == "pending"
            assert handler._connect_postgres_backend(cs)
            assert handler._migration_handoff()["state"] == "complete"
        else:
            assert handler._migration_handoff() == {}
            assert handler.handle_run_migration({"connection_string": cs})["status"] == "success"
        assert (
            next(row for row in handler.db.list_part_types() if row["name"] == "WELD")["default_lead_time_days"] == 17
        )
    finally:
        handler.close()


def test_activation_failure_cannot_resume_local_queue_after_committed_migration(pg, tmp_path, monkeypatch):  # noqa: F811
    handler = IPCHandler(db_path=str(tmp_path / "local.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    cs = os.environ["PCMRP_PG_TEST_CONNINFO"]
    handler._local_db.update_part_type("WELD", default_lead_time_days=17)
    try:
        with monkeypatch.context() as scoped:
            scoped.setattr(handler, "_connect_postgres_backend", lambda _cs: False)
            result = handler.handle_run_migration({"connection_string": cs})
        assert result["status"] == "failed"
        assert handler._migration_handoff()["state"] == "pending"
        assert handler._job_worker is None
        with pytest.raises(RuntimeError, match="transferred"):
            handler._get_production_operations()
        assert handler._connect_postgres_backend(cs)
        assert handler._migration_handoff()["state"] == "complete"
        assert (
            next(row for row in handler.db.list_part_types() if row["name"] == "WELD")["default_lead_time_days"] == 17
        )
    finally:
        handler.close()


def test_dependency_preflight_blocks_a_concurrent_child_insert(pg, tmp_path, monkeypatch):  # noqa: F811
    import pcmrp.migrate_to_postgres as migration

    source = tmp_path / "older-profile.db"
    with sqlite3.connect(source) as conn:
        conn.execute("CREATE TABLE shortage_checklists (id INTEGER PRIMARY KEY, aerial_ids TEXT NOT NULL)")
    with pg.connection() as conn:
        parent = conn.execute(
            "INSERT INTO shortage_checklists (aerial_ids) VALUES ('SYN-UNIT') RETURNING id"
        ).fetchone()["id"]
    check = migration._check_dependency_coverage

    def attempt_insert_after_check(conn, tables):
        check(conn, tables)
        with psycopg.connect(os.environ["PCMRP_PG_TEST_CONNINFO"]) as writer:
            writer.execute("SET LOCAL lock_timeout = '100ms'")
            with pytest.raises(psycopg.errors.LockNotAvailable):
                writer.execute(
                    "INSERT INTO shortage_checklist_items (checklist_id, part_number) VALUES (%s, 'SYN-PART')",
                    (parent,),
                )
            writer.rollback()

    monkeypatch.setattr(migration, "_check_dependency_coverage", attempt_insert_after_check)
    assert (
        migration.migrate(str(source), os.environ["PCMRP_PG_TEST_CONNINFO"], table_names={"shortage_checklists"})[
            "status"
        ]
        == "success"
    )


def test_reconnect_releases_previous_listener_and_pool(pg, tmp_path, monkeypatch):  # noqa: F811
    handler = IPCHandler(db_path=str(tmp_path / "local.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    cs = os.environ["PCMRP_PG_TEST_CONNINFO"]
    try:
        assert handler._connect_postgres_backend(cs)
        previous = handler.db
        listener = handler._listen_thread
        closed = []
        close = previous.close

        def record_close():
            closed.append(True)
            close()

        monkeypatch.setattr(previous, "close", record_close)
        assert handler._connect_postgres_backend(cs)
        assert closed == [True]
        assert not listener.is_alive()
        assert handler._listen_thread is not listener
        assert handler.db.get_config("synthetic-missing") is None
    finally:
        handler.close()
