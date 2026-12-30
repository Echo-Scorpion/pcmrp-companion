"""Tests for PostgreSQL connection manager, migrations, and schema.

Requires a running PostgreSQL server. Set PCMRP_PG_TEST_CONNINFO or
individual PCMRP_PG_* env vars. Tests are skipped when PG is unavailable.

To run with a local PG:
    export PCMRP_PG_TEST_CONNINFO="host=localhost dbname=pcmrp_test user=postgres password=postgres"
    python -m pytest python/tests/test_postgres.py -v
"""

from __future__ import annotations

import json
import os
import threading

import pytest

# ---------------------------------------------------------------
# Skip the entire module when PostgreSQL is not reachable
# ---------------------------------------------------------------
_TEST_CONNINFO = os.environ.get(
    "PCMRP_PG_TEST_CONNINFO",
    os.environ.get("PCMRP_PG_CONNINFO", ""),
)

_pg_available = False
if _TEST_CONNINFO:
    try:
        import psycopg

        with psycopg.connect(_TEST_CONNINFO, connect_timeout=3) as _probe:
            _probe.execute("SELECT 1")
        _pg_available = True
    except Exception:
        pass

pytestmark = pytest.mark.skipif(
    not _pg_available,
    reason="PostgreSQL not available (set PCMRP_PG_TEST_CONNINFO)",
)


def _assert_retired_rename_queue_objects_absent(conn):
    row = conn.execute(
        """
        SELECT
            to_regclass('public.rename_queue') AS queue_table,
            to_regclass('public.idx_rename_queue_status') AS queue_index,
            EXISTS (
                SELECT 1 FROM pg_trigger
                WHERE tgname = 'trg_rename_queue_notify'
                  AND NOT tgisinternal
            ) AS queue_trigger
        """
    ).fetchone()

    assert row == {
        "queue_table": None,
        "queue_index": None,
        "queue_trigger": False,
    }


# ---------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------


@pytest.fixture(scope="module")
def pg():
    """Create a PostgresManager that applies all migrations, then tear down."""
    from pcmrp.postgres import PostgresManager

    mgr = PostgresManager(_TEST_CONNINFO, auto_migrate=True)
    yield mgr

    # Clean up all tables so tests are repeatable
    with mgr.connection() as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
        conn.commit()
    mgr.close()


@pytest.fixture(autouse=True)
def _clean_tables(pg):
    """Truncate data tables before each test (keep schema intact)."""
    tables_to_truncate = [
        "shortage_checklist_items",
        "shortage_checklists",
        "override_history",
        "inventory_adjustment_history",
        "inventory_state",
        "inventory_transactions",
        "purchase_orders",
        "job_transitions",
        "jobs",
        "schedule_task_lead_overrides",
        "schedule_dependencies",
        "schedule_order_items",
        "location_transfers",
        "schedule_tasks",
        "schedule_orders",
        "schedule_batches",
        "aerial_tracking",
        "print_log",
        "users",
        "overrides",
        "shared_config",
    ]
    with pg.connection() as conn:
        for t in tables_to_truncate:
            conn.execute(f"TRUNCATE {t} CASCADE")
        conn.commit()
    yield


# ---------------------------------------------------------------
# Migration runner tests
# ---------------------------------------------------------------


class TestMigrationRunner:
    def test_schedule_generation_timestamps_match_sqlite_contract(self, pg):
        with pg.connection() as conn:
            rows = conn.execute(
                """
                SELECT column_name, data_type, is_nullable, column_default
                FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'schedule_orders'
                  AND column_name IN ('book_generated_at', 'mrp_generated_at')
                """
            ).fetchall()
        assert {row["column_name"] for row in rows} == {"book_generated_at", "mrp_generated_at"}
        assert all(
            row["data_type"] == "text" and row["is_nullable"] == "YES" and row["column_default"] is None for row in rows
        )

    @pytest.mark.parametrize("existing", ["absent", "book_only", "mrp_only", "both"])
    def test_schedule_generation_timestamps_upgrade_preserves_history(self, pg, existing):
        timestamp = "2026-01-02T03:04:05+00:00"
        with pg.connection() as conn:
            conn.execute("ALTER TABLE schedule_orders DROP COLUMN IF EXISTS book_generated_at")
            conn.execute("ALTER TABLE schedule_orders DROP COLUMN IF EXISTS mrp_generated_at")
            conn.execute("DELETE FROM schema_migrations WHERE version = 29")
            conn.execute(
                "INSERT INTO schedule_orders (aerial_id, model, status, notes) VALUES ('AER-TIMESTAMP', 'M1', 'planned', 'preserve existing order')"
            )
            # This fixture changes the SELECT * result type between cases.
            before = conn.execute("SELECT * FROM schedule_orders", prepare=False).fetchone()
            if existing in ("book_only", "both"):
                conn.execute("ALTER TABLE schedule_orders ADD COLUMN book_generated_at TEXT")
                conn.execute("UPDATE schedule_orders SET book_generated_at = %s", (timestamp,))
            if existing in ("mrp_only", "both"):
                conn.execute("ALTER TABLE schedule_orders ADD COLUMN mrp_generated_at TEXT")
                conn.execute("UPDATE schedule_orders SET mrp_generated_at = %s", (timestamp,))
            conn.commit()

        pg.run_migrations()
        with pg.connection() as conn:
            row = conn.execute("SELECT * FROM schedule_orders", prepare=False).fetchone()
            assert {
                key: value for key, value in row.items() if key not in ("book_generated_at", "mrp_generated_at")
            } == before
            assert row["book_generated_at"] == (timestamp if existing in ("book_only", "both") else None)
            assert row["mrp_generated_at"] == (timestamp if existing in ("mrp_only", "both") else None)
            conn.execute(
                "UPDATE schedule_orders SET book_generated_at = %s, mrp_generated_at = %s WHERE id = %s",
                (timestamp, timestamp, row["id"]),
            )
            # Replaying after a missing migration receipt must also preserve values.
            conn.execute("DELETE FROM schema_migrations WHERE version = 29")
            conn.commit()
        pg.run_migrations()
        with pg.connection() as conn:
            row = conn.execute("SELECT * FROM schedule_orders", prepare=False).fetchone()
            assert row["book_generated_at"] == row["mrp_generated_at"] == timestamp
            assert row["status"] == "planned"
            conn.execute("INSERT INTO schedule_orders (aerial_id, model) VALUES ('AER-TIMESTAMP-NEW', 'M1')")
            new = conn.execute(
                "SELECT book_generated_at, mrp_generated_at FROM schedule_orders WHERE aerial_id = 'AER-TIMESTAMP-NEW'"
            ).fetchone()
            assert new == {"book_generated_at": None, "mrp_generated_at": None}
            applied = conn.execute("SELECT name FROM schema_migrations WHERE version = 29").fetchone()
            assert applied["name"] == "029_schedule_generation_timestamps"
            conn.commit()

    def test_schema_migrations_table_exists(self, pg):
        with pg.connection() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM schema_migrations").fetchone()
            assert row["cnt"] >= 2  # 001 + 002

    def test_migrations_are_idempotent(self, pg):
        """Running migrations again should not raise."""
        pg.run_migrations()
        with pg.connection() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM schema_migrations").fetchone()
            assert row["cnt"] >= 2

    def test_all_expected_tables_exist(self, pg):
        expected = {
            "schema_migrations",
            "overrides",
            "shared_config",
            "part_types",
            "schedule_orders",
            "schedule_tasks",
            "schedule_resources",
            "schedule_dependencies",
            "schedule_batches",
            "schedule_order_items",
            "schedule_task_lead_overrides",
            "locations",
            "location_transfers",
            "aerial_tracking",
            "jobs",
            "job_transitions",
            "override_history",
            "shortage_checklists",
            "shortage_checklist_items",
            "users",
            "print_log",
            "inventory_transactions",
            "purchase_orders",
            "inventory_state",
            "inventory_adjustment_history",
        }
        with pg.connection() as conn:
            rows = conn.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'public'").fetchall()
            tables = {r["tablename"] for r in rows}

        assert expected.issubset(tables), f"Missing: {expected - tables}"

    def test_fresh_database_has_no_retired_rename_queue_objects(self, pg):
        with pg.connection() as conn:
            _assert_retired_rename_queue_objects_absent(conn)

    def test_upgrade_drops_existing_rename_queue_objects(self, pg):
        with pg.connection() as conn:
            conn.execute(
                """
                CREATE TABLE rename_queue (
                    id SERIAL PRIMARY KEY,
                    status TEXT NOT NULL DEFAULT 'pending'
                );
                CREATE INDEX idx_rename_queue_status ON rename_queue (status);
                CREATE TRIGGER trg_rename_queue_notify
                    AFTER INSERT OR UPDATE ON rename_queue
                    FOR EACH ROW EXECUTE FUNCTION notify_change('rename_queue_changed');
                DELETE FROM schema_migrations WHERE version = 25;
                """
            )
            conn.commit()

        pg.run_migrations()

        with pg.connection() as conn:
            _assert_retired_rename_queue_objects_absent(conn)
            applied = conn.execute("SELECT name FROM schema_migrations WHERE version = 25").fetchone()

        assert applied["name"] == "025_drop_rename_queue"


# ---------------------------------------------------------------
# CRUD tests for each shared table
# ---------------------------------------------------------------


class TestOverrides:
    def test_insert_and_select(self, pg):
        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES ('PN-001', 'WELD', NOW())"
            )
            conn.commit()
            row = conn.execute("SELECT * FROM overrides WHERE part_number = 'PN-001'").fetchone()
        assert row["ticket_type"] == "WELD"

    def test_update(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES ('PN-002', 'FAB', NOW())")
            conn.execute("UPDATE overrides SET ticket_type = 'ASSEMBLY' WHERE part_number = 'PN-002'")
            conn.commit()
            row = conn.execute("SELECT ticket_type FROM overrides WHERE part_number = 'PN-002'").fetchone()
        assert row["ticket_type"] == "ASSEMBLY"

    def test_delete(self, pg):
        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES ('PN-003', 'WELD', NOW())"
            )
            conn.execute("DELETE FROM overrides WHERE part_number = 'PN-003'")
            conn.commit()
            row = conn.execute("SELECT * FROM overrides WHERE part_number = 'PN-003'").fetchone()
        assert row is None


class TestSharedConfig:
    def test_insert_and_select(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO shared_config (key, value) VALUES ('k1', 'v1')")
            conn.commit()
            row = conn.execute("SELECT value FROM shared_config WHERE key = 'k1'").fetchone()
        assert row["value"] == "v1"

    def test_upsert(self, pg):
        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO shared_config (key, value) VALUES ('k2', 'a') "
                "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
            )
            conn.execute(
                "INSERT INTO shared_config (key, value) VALUES ('k2', 'b') "
                "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
            )
            conn.commit()
            row = conn.execute("SELECT value FROM shared_config WHERE key = 'k2'").fetchone()
        assert row["value"] == "b"


class TestPartTypes:
    @pytest.mark.parametrize(
        "lead_fields, expected", [({"default_lead_time_days": 15}, 15), ({"default_lead_time_days": 0}, 0), ({}, 0)]
    )
    def test_ipc_create_preserves_default_lead_time(self, pg, tmp_path, lead_fields, expected):
        from book_builder.main import IPCHandler
        from pcmrp.postgres import PostgresBackend

        handler = IPCHandler(
            db_path=str(tmp_path / "local.db"),
            snapshot_db_path=str(tmp_path / "snapshot.db"),
            db_connection_string=_TEST_CONNINFO,
        )
        try:
            assert isinstance(handler.db, PostgresBackend)
            assert handler.handle_request("add_part_type", {"name": "SYN-LEAD", **lead_fields}) == {"ok": True}
            created = next(row for row in handler.handle_request("list_part_types", {}) if row["name"] == "SYN-LEAD")
            assert created["default_lead_time_days"] == expected
        finally:
            handler.close()
            with pg.connection() as conn:
                conn.execute("DELETE FROM part_types WHERE name = 'SYN-LEAD'")
                conn.commit()

    def test_seeded_defaults(self, pg):
        with pg.connection() as conn:
            rows = conn.execute("SELECT name FROM part_types ORDER BY sort_order").fetchall()
        names = [r["name"] for r in rows]
        assert "WELD" in names
        assert "PURCHASED" in names
        assert len(names) >= 8

    def test_crud(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO part_types (name, color, description) VALUES ('CUSTOM', '#123456', 'Test type')")
            conn.commit()
            row = conn.execute("SELECT * FROM part_types WHERE name = 'CUSTOM'").fetchone()
            assert row["color"] == "#123456"

            conn.execute("DELETE FROM part_types WHERE name = 'CUSTOM'")
            conn.commit()
            row = conn.execute("SELECT * FROM part_types WHERE name = 'CUSTOM'").fetchone()
            assert row is None


class TestScheduleOrders:
    def test_insert_and_select(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_orders (aerial_id, model, status) VALUES ('AER-100', 'X200', 'planned')")
            conn.commit()
            row = conn.execute("SELECT * FROM schedule_orders WHERE aerial_id = 'AER-100'").fetchone()
        assert row["model"] == "X200"
        assert row["status"] == "planned"

    def test_unique_aerial_id(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_orders (aerial_id, model) VALUES ('AER-DUP', 'M1')")
            conn.commit()
            with pytest.raises(Exception):  # noqa: B017
                conn.execute("INSERT INTO schedule_orders (aerial_id, model) VALUES ('AER-DUP', 'M2')")


class TestScheduleTasks:
    def test_insert_linked_to_order(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_orders (aerial_id, model) VALUES ('AER-T1', 'M1')")
            order = conn.execute("SELECT id FROM schedule_orders WHERE aerial_id = 'AER-T1'").fetchone()
            conn.execute(
                "INSERT INTO schedule_tasks (order_id, name, type) VALUES (%s, 'Cut Steel', 'fab')",
                (order["id"],),
            )
            conn.commit()
            rows = conn.execute(
                "SELECT * FROM schedule_tasks WHERE order_id = %s",
                (order["id"],),
            ).fetchall()
        assert len(rows) == 1
        assert rows[0]["name"] == "Cut Steel"


class TestScheduleResources:
    def test_seeded_defaults(self, pg):
        with pg.connection() as conn:
            rows = conn.execute("SELECT * FROM schedule_resources").fetchall()
        assert len(rows) >= 7


class TestScheduleDependencies:
    def test_insert(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_orders (aerial_id, model) VALUES ('AER-D1', 'M1')")
            oid = conn.execute("SELECT id FROM schedule_orders WHERE aerial_id = 'AER-D1'").fetchone()["id"]
            conn.execute(
                "INSERT INTO schedule_tasks (order_id, name, type) VALUES (%s, 'T1', 'fab')",
                (oid,),
            )
            conn.execute(
                "INSERT INTO schedule_tasks (order_id, name, type) VALUES (%s, 'T2', 'weld')",
                (oid,),
            )
            tasks = conn.execute(
                "SELECT id FROM schedule_tasks WHERE order_id = %s ORDER BY id",
                (oid,),
            ).fetchall()
            conn.execute(
                "INSERT INTO schedule_dependencies (predecessor_id, successor_id) VALUES (%s, %s)",
                (tasks[0]["id"], tasks[1]["id"]),
            )
            conn.commit()
            row = conn.execute(
                "SELECT * FROM schedule_dependencies WHERE predecessor_id = %s",
                (tasks[0]["id"],),
            ).fetchone()
        assert row["type"] == "FS"


class TestScheduleBatches:
    def test_crud(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_batches (name, target_date) VALUES ('Batch A', '2026-03-01')")
            conn.commit()
            row = conn.execute("SELECT * FROM schedule_batches WHERE name = 'Batch A'").fetchone()
            assert row["status"] == "open"

            conn.execute(
                "UPDATE schedule_batches SET status = 'released' WHERE id = %s",
                (row["id"],),
            )
            conn.commit()
            row = conn.execute(
                "SELECT status FROM schedule_batches WHERE id = %s",
                (row["id"],),
            ).fetchone()
            assert row["status"] == "released"


class TestScheduleOrderItems:
    def test_unique_constraint(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_orders (aerial_id, model) VALUES ('AER-OI', 'M1')")
            oid = conn.execute("SELECT id FROM schedule_orders WHERE aerial_id = 'AER-OI'").fetchone()["id"]
            conn.execute(
                "INSERT INTO schedule_order_items (order_id, part_number) VALUES (%s, 'PN-A')",
                (oid,),
            )
            conn.commit()
            with pytest.raises(Exception):  # noqa: B017
                conn.execute(
                    "INSERT INTO schedule_order_items (order_id, part_number) VALUES (%s, 'PN-A')",
                    (oid,),
                )


class TestScheduleTaskLeadOverrides:
    def test_crud(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_orders (aerial_id, model) VALUES ('AER-LO', 'M1')")
            oid = conn.execute("SELECT id FROM schedule_orders WHERE aerial_id = 'AER-LO'").fetchone()["id"]
            conn.execute(
                "INSERT INTO schedule_tasks (order_id, name, type) VALUES (%s, 'T1', 'fab')",
                (oid,),
            )
            tid = conn.execute("SELECT id FROM schedule_tasks WHERE order_id = %s", (oid,)).fetchone()["id"]
            conn.execute(
                "INSERT INTO schedule_task_lead_overrides (task_id, lead_days) VALUES (%s, 5.0)",
                (tid,),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM schedule_task_lead_overrides WHERE task_id = %s", (tid,)).fetchone()
        assert row["lead_days"] == 5.0
        assert row["source"] == "manual"


class TestLocations:
    def test_seeded_defaults(self, pg):
        with pg.connection() as conn:
            rows = conn.execute("SELECT * FROM locations ORDER BY sort_order").fetchall()
        assert len(rows) >= 8
        codes = {r["code"] for r in rows}
        assert "PAINT" in codes
        assert "ASSEMBLY" in codes


class TestLocationTransfers:
    def test_insert_and_query(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_orders (aerial_id, model) VALUES ('AER-XF', 'M1')")
            oid = conn.execute("SELECT id FROM schedule_orders WHERE aerial_id = 'AER-XF'").fetchone()["id"]
            conn.execute(
                "INSERT INTO location_transfers (order_id, part_number, from_location, to_location) "
                "VALUES (%s, 'PN-X', 'STORES', 'PAINT')",
                (oid,),
            )
            conn.commit()
            rows = conn.execute(
                "SELECT * FROM location_transfers WHERE order_id = %s AND status = 'out'",
                (oid,),
            ).fetchall()
        assert len(rows) == 1
        assert rows[0]["to_location"] == "PAINT"


class TestAerialTracking:
    def test_upsert(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO aerial_tracking (part_number, book_generated_at) VALUES ('AER-001', NOW())")
            conn.commit()
            conn.execute(
                "INSERT INTO aerial_tracking (part_number, mrp_generated_at) "
                "VALUES ('AER-001', NOW()) "
                "ON CONFLICT (part_number) DO UPDATE SET mrp_generated_at = NOW()"
            )
            conn.commit()
            row = conn.execute("SELECT * FROM aerial_tracking WHERE part_number = 'AER-001'").fetchone()
        assert row["book_generated_at"] is not None
        assert row["mrp_generated_at"] is not None


class TestJobs:
    def test_for_update_skip_locked(self, pg):
        """Job claiming uses FOR UPDATE SKIP LOCKED instead of BEGIN IMMEDIATE."""
        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO jobs (type, data) VALUES ('print', %s)",
                (json.dumps({"doc": "test.pdf"}),),
            )
            conn.commit()

        # Claim with FOR UPDATE SKIP LOCKED
        with pg.connection() as conn:
            row = conn.execute(
                "SELECT * FROM jobs WHERE status = 'pending' AND type = 'print' "
                "ORDER BY priority DESC, created_at ASC "
                "LIMIT 1 FOR UPDATE SKIP LOCKED"
            ).fetchone()
            assert row is not None
            conn.execute(
                "UPDATE jobs SET status = 'running', started_at = NOW() WHERE id = %s",
                (row["id"],),
            )
            conn.commit()

            claimed = conn.execute("SELECT status FROM jobs WHERE id = %s", (row["id"],)).fetchone()
        assert claimed["status"] == "running"

    def test_job_transitions(self, pg):
        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO jobs (type, data) VALUES ('sync', %s)",
                (json.dumps({"tables": ["overrides"]}),),
            )
            jid = conn.execute("SELECT id FROM jobs WHERE type = 'sync' ORDER BY id DESC LIMIT 1").fetchone()["id"]
            conn.execute(
                "INSERT INTO job_transitions (job_id, to_state) VALUES (%s, 'pending')",
                (jid,),
            )
            conn.execute(
                "INSERT INTO job_transitions (job_id, from_state, to_state) VALUES (%s, 'pending', 'running')",
                (jid,),
            )
            conn.commit()
            rows = conn.execute(
                "SELECT * FROM job_transitions WHERE job_id = %s ORDER BY created_at",
                (jid,),
            ).fetchall()
        assert len(rows) == 2


class TestOverrideHistory:
    def test_insert(self, pg):
        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO override_history (part_number, old_type, new_type, user_id) "
                "VALUES ('PN-H1', 'FAB', 'WELD', 'morgan')"
            )
            conn.commit()
            rows = conn.execute("SELECT * FROM override_history WHERE part_number = 'PN-H1'").fetchall()
        assert len(rows) == 1
        assert rows[0]["new_type"] == "WELD"


class TestShortageChecklists:
    def test_cascade_delete(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO shortage_checklists (aerial_ids) VALUES ('AER-S1,AER-S2')")
            cid = conn.execute("SELECT id FROM shortage_checklists ORDER BY id DESC LIMIT 1").fetchone()["id"]
            conn.execute(
                "INSERT INTO shortage_checklist_items (checklist_id, part_number, net_needed) VALUES (%s, 'PN-1', 5)",
                (cid,),
            )
            conn.commit()
            conn.execute("DELETE FROM shortage_checklists WHERE id = %s", (cid,))
            conn.commit()
            items = conn.execute(
                "SELECT * FROM shortage_checklist_items WHERE checklist_id = %s",
                (cid,),
            ).fetchall()
        assert len(items) == 0


class TestUsers:
    def test_insert_with_uuid(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO users (display_name, role) VALUES ('Morgan', 'admin')")
            conn.commit()
            row = conn.execute("SELECT * FROM users WHERE display_name = 'Morgan'").fetchone()
        assert row["id"] is not None  # auto-generated UUID
        assert row["role"] == "admin"

    def test_print_settings_jsonb(self, pg):
        with pg.connection() as conn:
            settings = json.dumps({"printer": "Ricoh", "staple": True})
            conn.execute(
                "INSERT INTO users (display_name, print_settings) VALUES ('Bob', %s::jsonb)",
                (settings,),
            )
            conn.commit()
            row = conn.execute("SELECT print_settings FROM users WHERE display_name = 'Bob'").fetchone()
        assert row["print_settings"]["printer"] == "Ricoh"


class TestPrintLog:
    def test_insert_with_user_ref(self, pg):
        with pg.connection() as conn:
            conn.execute("INSERT INTO users (display_name) VALUES ('Logger')")
            uid = conn.execute("SELECT id FROM users WHERE display_name = 'Logger'").fetchone()["id"]
            conn.execute(
                "INSERT INTO print_log (user_id, document_type, document_name, printer_name) "
                "VALUES (%s, 'mrp_report', 'MRP-AER100.pdf', 'Ricoh C5503')",
                (uid,),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM print_log WHERE user_id = %s", (uid,)).fetchone()
        assert row["document_type"] == "mrp_report"
        assert row["status"] == "printing"


# ---------------------------------------------------------------
# LISTEN / NOTIFY tests
# ---------------------------------------------------------------


class TestListenNotify:
    def test_schedule_orders_notify(self, pg):
        """INSERT into schedule_orders fires notification on the correct channel."""
        received = []
        ready = threading.Event()

        def listener_thread():
            conn = pg.listen("schedule_orders_changed")
            try:
                ready.set()
                gen = conn.notifies(timeout=5)
                for notify in gen:
                    received.append(notify)
                    break  # only need one
            finally:
                conn.close()

        t = threading.Thread(target=listener_thread, daemon=True)
        t.start()
        assert ready.wait(timeout=10), "LISTEN connection did not become ready"

        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_orders (aerial_id, model) VALUES ('AER-NOTIFY', 'M1')")
            conn.commit()

        t.join(timeout=10)
        assert not t.is_alive(), "Notification listener did not finish"
        assert len(received) == 1
        assert received[0].channel == "schedule_orders_changed"
        payload = json.loads(received[0].payload)
        assert payload["op"] == "insert"
        assert payload["table"] == "schedule_orders"

    def test_overrides_notify(self, pg):
        """UPDATE on overrides fires notification."""
        received = []
        ready = threading.Event()

        def listener_thread():
            conn = pg.listen("overrides_changed")
            try:
                ready.set()
                gen = conn.notifies(timeout=5)
                for notify in gen:
                    received.append(notify)
                    break
            finally:
                conn.close()

        t = threading.Thread(target=listener_thread, daemon=True)
        t.start()
        assert ready.wait(timeout=10), "LISTEN connection did not become ready"

        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES ('PN-NOTIFY', 'WELD', NOW())"
            )
            conn.commit()

        t.join(timeout=10)
        assert not t.is_alive(), "Notification listener did not finish"
        assert len(received) == 1
        payload = json.loads(received[0].payload)
        assert payload["key"] == "PN-NOTIFY"

    def test_part_types_notify(self, pg):
        """INSERT into part_types fires notification."""
        received = []
        ready = threading.Event()

        def listener_thread():
            conn = pg.listen("part_types_changed")
            try:
                ready.set()
                gen = conn.notifies(timeout=5)
                for notify in gen:
                    received.append(notify)
                    break
            finally:
                conn.close()

        t = threading.Thread(target=listener_thread, daemon=True)
        t.start()
        assert ready.wait(timeout=10), "LISTEN connection did not become ready"

        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO part_types (name, color) VALUES ('NOTIFY_TEST', '#000000') "
                "ON CONFLICT (name) DO UPDATE SET color = '#000000'"
            )
            conn.commit()

        t.join(timeout=10)
        assert not t.is_alive(), "Notification listener did not finish"
        assert len(received) == 1
        payload = json.loads(received[0].payload)
        assert payload["table"] == "part_types"


# ---------------------------------------------------------------
# Connection pool tests
# ---------------------------------------------------------------


class TestConnectionPool:
    def test_concurrent_access(self, pg):
        """Multiple threads can use the pool concurrently."""
        results = []

        def worker(n):
            with pg.connection() as conn:
                row = conn.execute("SELECT %s AS val", (n,)).fetchone()
                results.append(row["val"])

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        assert sorted(results) == [0, 1, 2, 3, 4]

    def test_from_env_factory(self, pg):
        """from_env falls back to individual env vars."""
        # Just test that the constructor path works
        import os as _os

        old = _os.environ.get("PCMRP_PG_CONNINFO")
        try:
            _os.environ["PCMRP_PG_CONNINFO"] = _TEST_CONNINFO
            from pcmrp.postgres import PostgresManager

            mgr = PostgresManager.from_env(auto_migrate=False)
            with mgr.connection() as conn:
                row = conn.execute("SELECT 1 AS ok").fetchone()
            assert row["ok"] == 1
            mgr.close()
        finally:
            if old is None:
                _os.environ.pop("PCMRP_PG_CONNINFO", None)
            else:
                _os.environ["PCMRP_PG_CONNINFO"] = old
