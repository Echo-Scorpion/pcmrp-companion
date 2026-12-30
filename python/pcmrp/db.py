"""Local SQLite storage for overrides, config, and session history.

Also defines the ``DatabaseBackend`` protocol so that ``LocalDB`` (SQLite) and
``PostgresBackend`` (psycopg 3) can be used interchangeably by the IPC layer.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Protocol, runtime_checkable

from pcmrp.models import canonical_sub_assembly_name
from pcmrp.part_type_order import ranked_types, verify_positions

log = logging.getLogger(__name__)

# Per-machine configuration must not be copied into shared PostgreSQL settings.
LOCAL_CONFIG_KEYS = frozenset(
    {
        "pcmrp_path",
        "snapshot_path",
        "current_user_id",
        "output_path",
        "default_printer",
        "db_host",
        "db_port",
        "db_name",
        "db_user",
        "db_password",
        "db_migration_handoff",
        "inventory_observation_origin",
        "update_endpoint",
    }
)


# ---------------------------------------------------------------------------
# Part number normalization (INV-A1)


def normalize_part_number(pn: str) -> str:
    """Normalize a part number to uppercase with leading/trailing whitespace removed.

    Used by inventory lookup, classification, and planning.

    Args:
        pn: Raw part number string.

    Returns:
        Normalized uppercase part number with no surrounding whitespace.
    """
    return pn.strip().upper()


def _strip_retired_override_fields(row: dict) -> dict:
    """Hide no-longer-supported override fields from callers."""
    return {k: v for k, v in row.items() if k != "force_work_order"}


# ---------------------------------------------------------------------------
# DatabaseBackend protocol


@runtime_checkable
class DatabaseBackend(Protocol):
    """Minimal interface that both SQLite and PostgreSQL backends implement."""

    def execute(self, sql: str, params: tuple = ()) -> list[dict]:
        """Execute SQL and return all rows as dicts."""
        ...

    def capture_planning_inputs(self):
        """Return immutable active-backend inputs from one committed read view."""
        ...


# ---------------------------------------------------------------------------
# Backend detection helper


def create_backend(connection_string: str, **kwargs) -> DatabaseBackend:
    """Detect backend type from *connection_string* and return the right impl.

    * ``sqlite://path/to/file.db`` or a bare filesystem path  -> ``SQLiteBackend``
    * ``postgresql://...`` or ``host=… dbname=…``             -> ``PostgresBackend``

    Any extra *kwargs* are forwarded to the backend constructor.
    """
    cs = connection_string.strip()
    if cs.startswith("postgresql://") or cs.startswith("postgres://") or "dbname=" in cs:
        from pcmrp.postgres import PostgresBackend

        return PostgresBackend(cs, **kwargs)
    # SQLite path (may have sqlite:// prefix)
    path = cs.removeprefix("sqlite://")
    return SQLiteBackend(path)


# Columns that can be added via migration (excluding part_number, updated_at which are original)
_OVERRIDE_COLUMNS = {
    "ticket_type": "TEXT",
    "has_print": "INTEGER",
    "print_file": "TEXT",
    "locate": "TEXT",
    "notes": "TEXT",
    "is_raw_material": "INTEGER",
    "post_process": "TEXT DEFAULT 'none'",
    "post_process_lead_days": "REAL DEFAULT 0",
}


class LocalDB:
    def __init__(self, db_path: str, *, _initialize_schema: bool = True):
        self.db_path = db_path
        self._lock = threading.RLock()
        self._planning_read_lock = threading.RLock()
        self._planning_read_conn = None
        self._closed = False
        self._in_transaction = False
        source = db_path if _initialize_schema else Path(db_path).resolve().as_uri() + "?mode=rw"
        self.conn = sqlite3.connect(source, uri=not _initialize_schema, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript("""
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;
        """)
        if not _initialize_schema:
            return
        self._create_tables()
        self._migrate_overrides()
        self._seed_part_types()
        self._migrate_part_types_v2()
        self._migrate_part_types_v3()
        self._migrate_part_types_v4()
        self._merge_sub_assembly()
        self._migrate_schedule_v2()
        self._migrate_schedule_v3()
        self._migrate_schedule_v4()
        self._migrate_schedule_v5()
        self._migrate_schedule_v6()
        self._migrate_schedule_v7()
        self._migrate_schedule_v8()
        self._migrate_schedule_v9()
        self._migrate_schedule_v10()
        self._migrate_coverage_ledger_v1()
        self._migrate_purchase_order_line_identity()
        self._migrate_production_document_jobs()

    def open_connection(self) -> LocalDB:
        """Open an owned connection to this initialized file without schema writes."""
        if self.db_path == ":memory:":
            raise ValueError("A separate database connection requires file-backed state")
        return LocalDB(self.db_path, _initialize_schema=False)

    def capture_planning_inputs(self):
        """Read committed inputs on an owned connection, without schema writes."""
        from pcmrp.planning_inputs import read_planning_inputs

        if self.db_path == ":memory:":
            # An in-memory database cannot be reopened. Its private read view
            # is serialized with adapter operations and never committed here.
            with self._lock:
                if self.conn.in_transaction:
                    raise RuntimeError("Cannot capture uncommitted in-memory planning inputs")
                self.conn.execute("BEGIN")
                try:
                    return read_planning_inputs(lambda sql: [dict(row) for row in self.conn.execute(sql)])
                finally:
                    self.conn.rollback()
        # Reuse the owned read-only handle and prepared statements, never its
        # transaction. Reopening after each history write reparses the complete
        # schema. This separate lock also permits capture from worker threads.
        with self._planning_read_lock:
            if self._closed:
                raise sqlite3.ProgrammingError("Cannot capture planning inputs from a closed database")
            if self._planning_read_conn is None:
                conn = sqlite3.connect(
                    Path(self.db_path).resolve().as_uri() + "?mode=ro", uri=True, check_same_thread=False
                )
                try:
                    conn.row_factory = sqlite3.Row
                    conn.execute("PRAGMA busy_timeout=5000")
                    conn.execute("PRAGMA query_only=ON")
                except BaseException:
                    conn.close()
                    raise
                self._planning_read_conn = conn
            conn = self._planning_read_conn
            try:
                conn.execute("BEGIN")
                return read_planning_inputs(lambda sql: [dict(row) for row in conn.execute(sql)])
            finally:
                conn.rollback()

    @property
    def path(self) -> str:
        """Alias for db_path used by subsystem DB path helpers."""
        return self.db_path

    def _create_tables(self):
        self.conn.executescript("""
            CREATE TABLE IF NOT EXISTS overrides (
                part_number TEXT PRIMARY KEY,
                ticket_type TEXT,
                has_print INTEGER,
                print_file TEXT,
                locate TEXT,
                notes TEXT,
                is_raw_material INTEGER,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS config (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                aerial_numbers TEXT NOT NULL,
                created_at TEXT NOT NULL,
                output_path TEXT
            );
            CREATE TABLE IF NOT EXISTS part_types (
                name TEXT PRIMARY KEY,
                color TEXT NOT NULL DEFAULT '#9EA7AD',
                description TEXT DEFAULT '',
                sort_order INTEGER DEFAULT 99,
                is_work_order INTEGER DEFAULT 0,
                is_builtin INTEGER DEFAULT 0,
                show_in_mrp INTEGER DEFAULT 1,
                show_in_production_orders INTEGER DEFAULT 0,
                show_in_shipout INTEGER DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS sync_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                records_synced INTEGER DEFAULT 0,
                success INTEGER DEFAULT 1,
                message TEXT DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS aerial_tracking (
                part_number TEXT PRIMARY KEY,
                book_generated_at TEXT,
                mrp_generated_at TEXT
            );
            CREATE TABLE IF NOT EXISTS jobs (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                type        TEXT NOT NULL,
                priority    INTEGER DEFAULT 0,
                status      TEXT DEFAULT 'pending',
                data        TEXT NOT NULL,
                result      TEXT,
                idempotency_key TEXT,
                parent_job_id INTEGER REFERENCES jobs(id),
                retry_count INTEGER DEFAULT 0,
                max_retries INTEGER DEFAULT 3,
                created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
                started_at  DATETIME,
                completed_at DATETIME
            );
            CREATE INDEX IF NOT EXISTS idx_jobs_queue
            ON jobs (status, priority DESC, created_at ASC);
            CREATE TABLE IF NOT EXISTS job_transitions (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                job_id     INTEGER NOT NULL REFERENCES jobs(id),
                from_state TEXT,
                to_state   TEXT NOT NULL,
                metadata   TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_job_transitions_job
            ON job_transitions (job_id, created_at);
            CREATE TABLE IF NOT EXISTS schedule_orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                aerial_id TEXT NOT NULL UNIQUE,
                sales_order TEXT,
                model TEXT NOT NULL,
                description TEXT,
                ship_date TEXT,
                mrp_date TEXT,
                status TEXT DEFAULT 'planned',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS schedule_resources (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                capacity REAL DEFAULT 1.0,
                color TEXT
            );
            CREATE TABLE IF NOT EXISTS schedule_tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id INTEGER NOT NULL REFERENCES schedule_orders(id),
                part_number TEXT,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                resource_id INTEGER REFERENCES schedule_resources(id),
                start_date TEXT,
                end_date TEXT,
                duration REAL,
                progress REAL DEFAULT 0,
                status TEXT DEFAULT 'pending',
                sort_order INTEGER DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS schedule_dependencies (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                predecessor_id INTEGER NOT NULL REFERENCES schedule_tasks(id),
                successor_id INTEGER NOT NULL REFERENCES schedule_tasks(id),
                type TEXT DEFAULT 'FS',
                lag REAL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_schedule_tasks_order_status
            ON schedule_tasks(order_id, status);
            CREATE INDEX IF NOT EXISTS idx_schedule_dependencies_successor
            ON schedule_dependencies(successor_id, predecessor_id);
            CREATE TABLE IF NOT EXISTS inventory_changes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                part_number TEXT NOT NULL,
                field TEXT NOT NULL,
                old_value REAL NOT NULL,
                new_value REAL NOT NULL,
                delta REAL NOT NULL,
                snapshot_time TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_inv_changes_pn ON inventory_changes(part_number);
            CREATE INDEX IF NOT EXISTS idx_inv_changes_time ON inventory_changes(snapshot_time);

            CREATE TABLE IF NOT EXISTS inventory_observation_batches (
                batch_id TEXT PRIMARY KEY,
                origin_id TEXT NOT NULL,
                replica_id TEXT NOT NULL,
                prior_publication_id TEXT,
                snapshot_time TEXT NOT NULL,
                changes_json TEXT NOT NULL,
                state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','applied','abandoned')),
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                finished_at TEXT,
                acknowledged_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_observation_batches_pending
                ON inventory_observation_batches(origin_id,state,created_at);
            CREATE TABLE IF NOT EXISTS schedule_batches (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                name        TEXT NOT NULL,
                target_date TEXT,
                status      TEXT DEFAULT 'open',
                created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
                released_at DATETIME,
                completed_at DATETIME
            );
            CREATE TABLE IF NOT EXISTS schedule_task_lead_overrides (
                task_id     INTEGER PRIMARY KEY REFERENCES schedule_tasks(id),
                lead_days   REAL NOT NULL,
                source      TEXT DEFAULT 'manual',
                updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS part_lead_overrides (
                part_number TEXT PRIMARY KEY,
                lead_days   REAL NOT NULL,
                updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS mrp_snapshots (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                aerial_id   TEXT NOT NULL,
                snapshot_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                data        TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_mrp_snap_aerial ON mrp_snapshots(aerial_id);
            CREATE TABLE IF NOT EXISTS locations (
                code TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                is_external INTEGER DEFAULT 0,
                expected_days INTEGER DEFAULT 0,
                sort_order INTEGER DEFAULT 99,
                color TEXT DEFAULT '#9EA7AD'
            );
            CREATE TABLE IF NOT EXISTS location_transfers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id INTEGER NOT NULL REFERENCES schedule_orders(id),
                part_number TEXT NOT NULL,
                from_location TEXT NOT NULL,
                to_location TEXT NOT NULL,
                quantity REAL NOT NULL DEFAULT 1,
                transferred_by TEXT DEFAULT '',
                notes TEXT DEFAULT '',
                status TEXT DEFAULT 'out',
                transferred_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                expected_return_at DATETIME,
                returned_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_xfer_order ON location_transfers(order_id, status);
            CREATE INDEX IF NOT EXISTS idx_xfer_part ON location_transfers(part_number, status);
            CREATE INDEX IF NOT EXISTS idx_xfer_location ON location_transfers(to_location, status);
            CREATE TABLE IF NOT EXISTS schedule_order_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id INTEGER NOT NULL REFERENCES schedule_orders(id),
                part_number TEXT NOT NULL,
                description TEXT DEFAULT '',
                quantity REAL DEFAULT 1,
                item_type TEXT DEFAULT 'kit',
                lead_days REAL DEFAULT 0,
                status TEXT DEFAULT 'pending',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(order_id, part_number)
            );
            CREATE TABLE IF NOT EXISTS shortage_checklists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                aerial_ids TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS shortage_checklist_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                checklist_id INTEGER NOT NULL REFERENCES shortage_checklists(id) ON DELETE CASCADE,
                part_number TEXT NOT NULL,
                description TEXT DEFAULT '',
                qty_required REAL DEFAULT 0,
                on_hand REAL DEFAULT 0,
                net_needed REAL DEFAULT 0,
                checked INTEGER DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_shortage_cl_aerials ON shortage_checklists(aerial_ids);
            CREATE TABLE IF NOT EXISTS status_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id INTEGER NOT NULL REFERENCES schedule_orders(id),
                from_status TEXT NOT NULL,
                to_status TEXT NOT NULL,
                reason TEXT DEFAULT '',
                reverted_by TEXT DEFAULT '',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_status_history_order ON status_history(order_id, created_at);
            CREATE TABLE IF NOT EXISTS override_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                part_number TEXT NOT NULL,
                old_type TEXT,
                new_type TEXT NOT NULL,
                timestamp TEXT NOT NULL DEFAULT (datetime('now')),
                user_id TEXT DEFAULT 'system'
            );
            CREATE INDEX IF NOT EXISTS idx_override_history_pn ON override_history(part_number, timestamp DESC);
            CREATE TABLE IF NOT EXISTS vendor_lead_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                part_number TEXT NOT NULL,
                expected_days INTEGER NOT NULL,
                actual_days INTEGER NOT NULL,
                recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_vendor_lead_pn ON vendor_lead_history(part_number);
            CREATE TABLE IF NOT EXISTS schedule_order_notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id INTEGER NOT NULL REFERENCES schedule_orders(id) ON DELETE CASCADE,
                content TEXT NOT NULL,
                author TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_order_notes_order ON schedule_order_notes(order_id);
            CREATE TABLE IF NOT EXISTS inventory_transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                part_number TEXT NOT NULL,
                qty_change REAL NOT NULL,
                location TEXT DEFAULT 'STORES',
                source_type TEXT NOT NULL,
                source_task_id INTEGER REFERENCES schedule_tasks(id) ON DELETE SET NULL,
                order_id INTEGER REFERENCES schedule_orders(id) ON DELETE SET NULL,
                actor TEXT,
                notes TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now')),
                synced_to_pcmrp INTEGER DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_inv_txn_part ON inventory_transactions(part_number);
            CREATE INDEX IF NOT EXISTS idx_inv_txn_sync ON inventory_transactions(synced_to_pcmrp, created_at);
            CREATE INDEX IF NOT EXISTS idx_inv_txn_task ON inventory_transactions(source_task_id);
            CREATE TABLE IF NOT EXISTS inventory_state (
                part_number TEXT PRIMARY KEY,
                stores_qty REAL NOT NULL DEFAULT 0,
                paint_qty REAL NOT NULL DEFAULT 0,
                on_order_qty REAL NOT NULL DEFAULT 0,
                updated_by TEXT DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_inventory_state_updated ON inventory_state(updated_at);
            CREATE TABLE IF NOT EXISTS inventory_adjustment_history (
                history_id TEXT PRIMARY KEY,
                type TEXT NOT NULL,
                part_number TEXT NOT NULL,
                actor TEXT NOT NULL,
                reason_code TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                before_state TEXT NOT NULL,
                after_state TEXT NOT NULL,
                field_name TEXT,
                location TEXT,
                correlation_id TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_iah_part ON inventory_adjustment_history(part_number);
            CREATE INDEX IF NOT EXISTS idx_iah_created ON inventory_adjustment_history(created_at);
            CREATE TABLE IF NOT EXISTS purchase_orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                po_number TEXT NOT NULL,
                source_line_id TEXT,
                supplier TEXT NOT NULL,
                part_number TEXT NOT NULL,
                qty_ordered REAL NOT NULL,
                qty_received REAL DEFAULT 0,
                unit_price REAL DEFAULT 0,
                expected_date TEXT,
                actual_date TEXT,
                status TEXT DEFAULT 'draft',
                blanket_po_id INTEGER,
                order_id INTEGER,
                notes TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now')),
                synced_from_pcmrp INTEGER DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_po_part ON purchase_orders(part_number);
            CREATE INDEX IF NOT EXISTS idx_po_status ON purchase_orders(status);
            CREATE INDEX IF NOT EXISTS idx_po_blanket ON purchase_orders(blanket_po_id);
            CREATE TABLE IF NOT EXISTS blanket_pos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                po_number TEXT NOT NULL UNIQUE,
                supplier TEXT NOT NULL,
                part_number TEXT NOT NULL,
                total_qty REAL NOT NULL,
                released_qty REAL DEFAULT 0,
                unit_price REAL DEFAULT 0,
                start_date TEXT,
                end_date TEXT,
                status TEXT DEFAULT 'active',
                notes TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_blanket_part ON blanket_pos(part_number);
            CREATE TABLE IF NOT EXISTS sync_retry (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                part_number TEXT NOT NULL,
                error_message TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now')),
                retry_count INTEGER DEFAULT 0,
                last_retried_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_sync_retry_part ON sync_retry(part_number);

            CREATE TABLE IF NOT EXISTS work_order_bundles (
                bundle_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                created_at TEXT DEFAULT (datetime('now')),
                created_by TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS work_order_items (
                work_order_id TEXT PRIMARY KEY,
                order_ref TEXT,
                aerial_id TEXT,
                unit_part_number TEXT,
                demand_part_number TEXT,
                book_run_id TEXT,
                description TEXT DEFAULT '',
                source_type TEXT DEFAULT 'manual',
                qty_requested INTEGER DEFAULT 1,
                qty_queued INTEGER DEFAULT 1,
                qty_printed INTEGER DEFAULT 0,
                handoff_status TEXT DEFAULT 'queued',
                bundle_id TEXT REFERENCES work_order_bundles(bundle_id),
                sort_order INTEGER DEFAULT 0,
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS work_order_audit (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                correlation_id TEXT,
                operation TEXT NOT NULL,
                actor TEXT DEFAULT '',
                timestamp TEXT DEFAULT (datetime('now')),
                work_order_id TEXT,
                bundle_id TEXT,
                before_state TEXT,
                after_state TEXT
            );

            CREATE TABLE IF NOT EXISTS work_order_print_jobs (
                job_id TEXT PRIMARY KEY,
                printer_name TEXT,
                staple_enabled INTEGER DEFAULT 0,
                status TEXT DEFAULT 'submitted',
                work_order_ids TEXT,
                correlation_id TEXT,
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now'))
            );

            CREATE INDEX IF NOT EXISTS idx_work_order_items_bundle ON work_order_items(bundle_id);
            CREATE INDEX IF NOT EXISTS idx_work_order_items_source ON work_order_items(source_type, handoff_status, sort_order);

            CREATE TABLE IF NOT EXISTS morning_queue_completions (
                item_id TEXT PRIMARY KEY,
                role TEXT NOT NULL,
                completed INTEGER DEFAULT 1,
                completed_at TEXT,
                actor TEXT DEFAULT '',
                updated_at TEXT DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS sync_lock (
                id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
                locked_by TEXT,
                locked_at TEXT,
                lock_type TEXT DEFAULT 'push_overrides'
            );

            CREATE TABLE IF NOT EXISTS cycle_count_configs (
                abc_class TEXT PRIMARY KEY,
                tolerance_pct REAL NOT NULL DEFAULT 2.0,
                count_frequency_days INTEGER NOT NULL DEFAULT 90,
                auto_approve INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS cycle_counts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                method TEXT NOT NULL DEFAULT 'blind',
                location TEXT NOT NULL DEFAULT 'stores',
                status TEXT NOT NULL DEFAULT 'open',
                created_by TEXT DEFAULT '',
                approved_by TEXT,
                approved_at TEXT,
                notes TEXT,
                created_at TEXT DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS cycle_count_lines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                count_id INTEGER NOT NULL REFERENCES cycle_counts(id) ON DELETE CASCADE,
                part_number TEXT NOT NULL,
                location TEXT NOT NULL DEFAULT 'stores',
                expected_qty REAL NOT NULL DEFAULT 0,
                counted_qty REAL,
                variance_qty REAL,
                variance_pct REAL,
                counter TEXT,
                counted_at TEXT,
                approved_by TEXT,
                approved_at TEXT,
                reason_code TEXT,
                adjustment_posted INTEGER DEFAULT 0,
                description TEXT DEFAULT '',
                abc_class TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_cc_lines_count ON cycle_count_lines(count_id);

            CREATE TABLE IF NOT EXISTS cycle_count_reason_codes (
                code TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS cycle_count_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS abc_overrides (
                part_number TEXT PRIMARY KEY,
                abc_class TEXT NOT NULL,
                reason TEXT
            );
        """)
        self.conn.commit()
        # Ensure sync_lock singleton row exists
        row = self.conn.execute("SELECT COUNT(*) AS cnt FROM sync_lock").fetchone()
        if row["cnt"] == 0:
            self.conn.execute("INSERT INTO sync_lock (id) VALUES (1)")
            self.conn.commit()
        self._seed_locations()
        self._seed_cycle_count_configs()
        self._seed_reason_codes()
        self._seed_cycle_count_settings()
        self._migrate_cycle_count_v2()
        self._migrate_cycle_count_v3()
        self._migrate_cycle_count_v4()

    _DEFAULT_LOCATIONS = [
        ("STORES", "Stores", 0, 0, 1, "#9EA7AD"),
        ("PAINT", "Paint Shop", 1, 5, 2, "#17AEEB"),
        ("POWDERCOAT", "Powder Coat", 1, 7, 3, "#A855F7"),
        ("WELD", "Weld Bay", 0, 0, 4, "#ED1C23"),
        ("FAB", "Fab Bench", 0, 0, 5, "#FFB302"),
        ("ASSEMBLY", "Assembly Area", 0, 0, 6, "#22C55E"),
        ("QC", "QC Station", 0, 0, 7, "#2DCCFF"),
        ("SHIPPING", "Shipping", 0, 0, 8, "#EC4899"),
        ("PLATING", "Plating", 1, 10, 9, "#F59E0B"),
    ]

    def _seed_locations(self):
        """Insert default locations only on first run (table empty)."""
        row = self.conn.execute("SELECT COUNT(*) AS cnt FROM locations").fetchone()
        if row["cnt"] > 0:
            return
        for code, display_name, is_ext, exp_days, sort, color in self._DEFAULT_LOCATIONS:
            self.conn.execute(
                "INSERT OR IGNORE INTO locations (code, display_name, is_external, expected_days, sort_order, color) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (code, display_name, is_ext, exp_days, sort, color),
            )
        self.conn.commit()

    def _seed_cycle_count_configs(self):
        """Insert default ABC cycle count configs on first run."""
        row = self.conn.execute("SELECT COUNT(*) AS cnt FROM cycle_count_configs").fetchone()
        if row["cnt"] > 0:
            return
        defaults = [
            ("A", 1.0, 30, 1),
            ("B", 2.0, 60, 1),
            ("C", 5.0, 90, 0),
        ]
        for abc_class, tol, freq, auto in defaults:
            self.conn.execute(
                "INSERT OR IGNORE INTO cycle_count_configs (abc_class, tolerance_pct, count_frequency_days, auto_approve) "
                "VALUES (?, ?, ?, ?)",
                (abc_class, tol, freq, auto),
            )
        self.conn.commit()

    def _seed_reason_codes(self):
        """Insert default reason codes only if table is empty."""
        row = self.conn.execute("SELECT COUNT(*) AS cnt FROM cycle_count_reason_codes").fetchone()
        if row["cnt"] > 0:
            return
        defaults = [
            ("count_error", "Count Error", 1),
            ("damaged", "Damaged", 2),
            ("misplaced", "Misplaced", 3),
            ("unit_of_measure", "Unit of Measure", 4),
            ("system_error", "System Error", 5),
            ("theft", "Theft / Shrinkage", 6),
            ("other", "Other", 7),
        ]
        for code, display_name, sort_order in defaults:
            self.conn.execute(
                "INSERT OR IGNORE INTO cycle_count_reason_codes (code, display_name, sort_order) VALUES (?, ?, ?)",
                (code, display_name, sort_order),
            )
        self.conn.commit()

    def _seed_cycle_count_settings(self):
        """Insert default cycle count settings only if table is empty."""
        row = self.conn.execute("SELECT COUNT(*) AS cnt FROM cycle_count_settings").fetchone()
        if row["cnt"] > 0:
            return
        defaults = [
            ("abc_a_threshold", "0.80"),
            ("abc_b_threshold", "0.95"),
            ("ira_good_pct", "95"),
            ("ira_warn_pct", "85"),
        ]
        for key, value in defaults:
            self.conn.execute(
                "INSERT OR IGNORE INTO cycle_count_settings (key, value) VALUES (?, ?)",
                (key, value),
            )
        self.conn.commit()

    def _migrate_cycle_count_v2(self):
        """Add description and abc_class columns to cycle_count_lines for existing DBs."""
        try:
            self.conn.execute("ALTER TABLE cycle_count_lines ADD COLUMN description TEXT DEFAULT ''")
            self.conn.commit()
        except Exception:
            pass  # Column already exists
        try:
            self.conn.execute("ALTER TABLE cycle_count_lines ADD COLUMN abc_class TEXT")
            self.conn.commit()
        except Exception:
            pass  # Column already exists

    def _migrate_cycle_count_v3(self):
        """Phase 3: dollar tolerances, variance_dollar, snapshot_qty, recount columns."""
        migrations = [
            "ALTER TABLE cycle_count_configs ADD COLUMN tolerance_dollar REAL",
            "ALTER TABLE cycle_count_lines ADD COLUMN variance_dollar REAL",
            "ALTER TABLE cycle_count_lines ADD COLUMN snapshot_qty REAL",
            "ALTER TABLE cycle_count_lines ADD COLUMN recount_qty REAL",
            "ALTER TABLE cycle_count_lines ADD COLUMN recounted_by TEXT",
            "ALTER TABLE cycle_count_lines ADD COLUMN recount_requested INTEGER DEFAULT 0",
            "ALTER TABLE cycle_count_lines ADD COLUMN recounted_at TEXT",
            "ALTER TABLE cycle_counts ADD COLUMN cancelled_by TEXT",
            "ALTER TABLE cycle_counts ADD COLUMN cancelled_at TEXT",
        ]
        for sql in migrations:
            try:
                self.conn.execute(sql)
                self.conn.commit()
            except Exception:
                pass  # Column already exists

    def _migrate_cycle_count_v4(self):
        """Phase 5: assigned_counter, trigger_type, audit log table."""
        migrations = [
            "ALTER TABLE cycle_count_lines ADD COLUMN assigned_counter TEXT",
            "ALTER TABLE cycle_counts ADD COLUMN trigger_type TEXT",
        ]
        for sql in migrations:
            try:
                self.conn.execute(sql)
                self.conn.commit()
            except Exception:
                pass  # Column already exists
        # Create audit log table (SQLite syntax)
        try:
            self.conn.execute("""
                CREATE TABLE IF NOT EXISTS cycle_count_audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    count_id INTEGER NOT NULL,
                    line_id INTEGER NOT NULL,
                    part_number TEXT NOT NULL,
                    field_written TEXT NOT NULL,
                    old_value REAL,
                    new_value REAL,
                    written_at TEXT DEFAULT (datetime('now'))
                )
            """)
            self.conn.commit()
        except Exception:
            pass

    # --- Reason Code CRUD ---

    def _migrate_overrides(self):
        """Add any missing columns to the overrides table (for existing DBs)."""
        cursor = self.conn.execute("PRAGMA table_info(overrides)")
        existing = {row["name"] for row in cursor.fetchall()}

        for col_name, col_type in _OVERRIDE_COLUMNS.items():
            if col_name not in existing:
                self.conn.execute(f"ALTER TABLE overrides ADD COLUMN {col_name} {col_type}")

        # If the old schema had ticket_type as NOT NULL, we can't change that
        # constraint in SQLite, but new inserts will work fine with NULL values
        # for other columns.
        self.conn.commit()

    def _migrate_part_types_v2(self):
        """Add show_in_mrp and show_in_production_orders columns to part_types (for existing DBs)."""
        cursor = self.conn.execute("PRAGMA table_info(part_types)")
        existing = {row["name"] for row in cursor.fetchall()}

        if "show_in_mrp" not in existing:
            self.conn.execute("ALTER TABLE part_types ADD COLUMN show_in_mrp INTEGER DEFAULT 1")
        if "show_in_production_orders" not in existing:
            self.conn.execute("ALTER TABLE part_types ADD COLUMN show_in_production_orders INTEGER DEFAULT 0")

        # Set smart defaults only once (tracked via user_version bit 0)
        version = self.conn.execute("PRAGMA user_version").fetchone()[0]
        if not (version & 1):
            self.conn.execute("UPDATE part_types SET show_in_mrp = 0 WHERE is_work_order = 1")
            self.conn.execute("UPDATE part_types SET show_in_production_orders = 1 WHERE is_work_order = 1")
            self.conn.execute("UPDATE part_types SET show_in_production_orders = 0 WHERE is_work_order = 0")
            self.conn.execute(f"PRAGMA user_version = {version | 1}")
        self.conn.commit()

    def _migrate_part_types_v3(self):
        """Add show_in_shipout column to part_types (for existing DBs)."""
        cursor = self.conn.execute("PRAGMA table_info(part_types)")
        existing = {row["name"] for row in cursor.fetchall()}
        if "show_in_shipout" not in existing:
            self.conn.execute("ALTER TABLE part_types ADD COLUMN show_in_shipout INTEGER DEFAULT 0")
            self.conn.execute("UPDATE part_types SET show_in_shipout = 1 WHERE name = 'SHIPOUT'")
            self.conn.commit()

    def _migrate_part_types_v4(self):
        """Add default_lead_time_days column to part_types."""
        cursor = self.conn.execute("PRAGMA table_info(part_types)")
        existing = {row["name"] for row in cursor.fetchall()}
        if "default_lead_time_days" not in existing:
            self.conn.execute("ALTER TABLE part_types ADD COLUMN default_lead_time_days INTEGER DEFAULT 0")
            self.conn.execute("UPDATE part_types SET default_lead_time_days = 10 WHERE name = 'FAB'")
            self.conn.execute("UPDATE part_types SET default_lead_time_days = 15 WHERE name = 'WELD'")
            self.conn.execute("UPDATE part_types SET default_lead_time_days = 5 WHERE name = 'ASSEMBLY'")
            self.conn.execute("UPDATE part_types SET default_lead_time_days = 14 WHERE name = 'PURCHASED'")
            self.conn.execute("UPDATE part_types SET default_lead_time_days = 2 WHERE name = 'SHIPOUT'")
            self.conn.execute(
                "UPDATE part_types SET default_lead_time_days = 3 WHERE upper(trim(name)) IN ('SUB_ASSEMBLY','SUB ASSEMBLY')"
            )
            self.conn.execute("UPDATE part_types SET default_lead_time_days = 7 WHERE name = 'RAW_MATERIAL'")
            self.conn.execute("UPDATE part_types SET default_lead_time_days = 5 WHERE name = 'KIT'")
            self.conn.commit()
        # Seed default resources if table is empty
        row = self.conn.execute("SELECT COUNT(*) AS cnt FROM schedule_resources").fetchone()
        if row["cnt"] == 0:
            DEFAULT_RESOURCES = [
                ("Plasma Table", "machine", 1.0, "#FF3838"),
                ("Weld Bay 1", "station", 1.0, "#FFB302"),
                ("Weld Bay 2", "station", 1.0, "#FFB302"),
                ("Fab Bench", "station", 2.0, "#2DCCFF"),
                ("Assembly Bay", "station", 1.0, "#22C55E"),
                ("Paint Booth", "station", 1.0, "#17AEEB"),
                ("QC Station", "station", 1.0, "#9EA7AD"),
            ]
            for name, rtype, capacity, color in DEFAULT_RESOURCES:
                self.conn.execute(
                    "INSERT INTO schedule_resources (name, type, capacity, color) VALUES (?, ?, ?, ?)",
                    (name, rtype, capacity, color),
                )
            self.conn.commit()

    def _migrate_schedule_v2(self):
        """Add batch_id, priority, notes, issued_at, completed_at to schedule_orders."""
        cursor = self.conn.execute("PRAGMA table_info(schedule_orders)")
        existing = {row["name"] for row in cursor.fetchall()}

        if "batch_id" not in existing:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN batch_id INTEGER REFERENCES schedule_batches(id)")
        if "priority" not in existing:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN priority INTEGER DEFAULT 0")
        if "notes" not in existing:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN notes TEXT DEFAULT ''")
        if "issued_at" not in existing:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN issued_at TEXT")
        if "completed_at" not in existing:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN completed_at TEXT")
        self.conn.commit()

    def _migrate_schedule_v3(self):
        """Add order-level book/mrp timestamps to schedule_orders."""
        cur = self.conn.execute("PRAGMA table_info(schedule_orders)")
        cols = {row[1] for row in cur.fetchall()}
        if "book_generated_at" not in cols:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN book_generated_at TEXT")
        if "mrp_generated_at" not in cols:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN mrp_generated_at TEXT")
        self.conn.commit()

    def _migrate_schedule_v4(self):
        """Add order_type to schedule_orders."""
        cur = self.conn.execute("PRAGMA table_info(schedule_orders)")
        cols = {row[1] for row in cur.fetchall()}
        if "order_type" not in cols:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN order_type TEXT DEFAULT 'aerial'")
            self.conn.commit()

    def _migrate_schedule_v5(self):
        """Add parent_order_id for kit linking."""
        cur = self.conn.execute("PRAGMA table_info(schedule_orders)")
        cols = {row[1] for row in cur.fetchall()}
        if "parent_order_id" not in cols:
            self.conn.execute(
                "ALTER TABLE schedule_orders ADD COLUMN parent_order_id INTEGER REFERENCES schedule_orders(id)"
            )
            self.conn.commit()

    def _migrate_schedule_v6(self):
        """Add hold/rework columns to schedule_orders."""
        cur = self.conn.execute("PRAGMA table_info(schedule_orders)")
        cols = {row[1] for row in cur.fetchall()}
        if "hold_reason" not in cols:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN hold_reason TEXT")
        if "rework_days" not in cols:
            self.conn.execute("ALTER TABLE schedule_orders ADD COLUMN rework_days INTEGER DEFAULT 0")
        self.conn.commit()

    def _migrate_schedule_v7(self):
        """Add schedule_config key-value table."""
        self.conn.execute("""
            CREATE TABLE IF NOT EXISTS schedule_config (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT DEFAULT (datetime('now'))
            )
        """)
        self.conn.execute("INSERT OR IGNORE INTO schedule_config (key, value) VALUES ('max_wip', '12')")
        self.conn.commit()

    def _migrate_schedule_v8(self):
        """Create schedule_tasks_v VIEW that resolves part types via overrides."""
        # NOTE: v9 now owns the final VIEW definition; v8 only adds columns
        # that existed before v9.  The DROP + CREATE is in v9 to include
        # qty_required / qty_completed.
        pass

    def _migrate_schedule_v9(self):
        """Add qty tracking columns and rebuild the tasks view."""
        for col, definition in [
            ("qty_required", "REAL DEFAULT 1"),
            ("qty_completed", "REAL DEFAULT 0"),
        ]:
            try:
                self.conn.execute(f"ALTER TABLE schedule_tasks ADD COLUMN {col} {definition}")
            except Exception:
                pass  # Column already exists

        # Rebuild schedule_tasks_v VIEW to include new qty columns
        self.conn.execute("DROP VIEW IF EXISTS schedule_tasks_v")
        self.conn.execute("""
            CREATE VIEW IF NOT EXISTS schedule_tasks_v AS
            SELECT t.id, t.order_id, t.part_number, t.name,
                   COALESCE(NULLIF(o.ticket_type, ''), t.type) AS type,
                   t.resource_id, t.start_date, t.end_date, t.duration,
                   t.progress, t.status, t.sort_order, t.created_at,
                   t.qty_required, t.qty_completed
            FROM schedule_tasks t
            LEFT JOIN overrides o ON t.part_number = o.part_number
        """)

        # A6: Seed schedule_config defaults
        for key, value in [
            ("release_window_days", "7"),
            ("purchasing_horizon_weeks", "4"),
            ("release_queue_engine", "v2"),
            ("purchase_queue_engine", "v2"),
            ("auto_generate_tasks", "true"),
            ("refresh_interval_seconds", "60"),
            ("paint_default_lead_days", "5"),
            ("powdercoat_default_lead_days", "7"),
            ("plating_default_lead_days", "10"),
        ]:
            self.conn.execute(
                "INSERT OR IGNORE INTO schedule_config (key, value) VALUES (?, ?)",
                (key, value),
            )
        self.conn.commit()

    def _migrate_schedule_v10(self):
        """Create internal_due_dates table for unscheduled SO timing."""
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS internal_due_dates (
                sales_order TEXT PRIMARY KEY,
                due_date TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'auto',
                notes TEXT DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
            """
        )
        self.conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_internal_due_dates_due_date
            ON internal_due_dates(due_date)
            """
        )
        self.conn.commit()

    def _migrate_coverage_ledger_v1(self):
        """Create work_order_coverage_ledger table for anti-overproduction tracking."""
        self.conn.execute("""
            CREATE TABLE IF NOT EXISTS work_order_coverage_ledger (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                part_number TEXT NOT NULL,
                source_type TEXT NOT NULL CHECK(source_type IN ('book', 'dispatch', 'manual')),
                source_id TEXT NOT NULL,
                qty_open INTEGER NOT NULL DEFAULT 0,
                qty_completed INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'open'
                    CHECK(status IN ('open', 'partial', 'completed', 'cancelled')),
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
        """)
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_coverage_part ON work_order_coverage_ledger(part_number, status)"
        )
        self.conn.commit()

    def _migrate_purchase_order_line_identity(self):
        """Preserve distinct PCMRP PO lines while keeping local PO uniqueness."""
        columns = {row["name"] for row in self.conn.execute("PRAGMA table_info(purchase_orders)")}
        if "source_line_id" not in columns:
            self.conn.executescript(
                """
                BEGIN IMMEDIATE;
                ALTER TABLE purchase_orders RENAME TO purchase_orders_legacy;
                DROP INDEX IF EXISTS idx_po_part;
                DROP INDEX IF EXISTS idx_po_status;
                DROP INDEX IF EXISTS idx_po_blanket;
                CREATE TABLE purchase_orders (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    po_number TEXT NOT NULL,
                    source_line_id TEXT,
                    supplier TEXT NOT NULL,
                    part_number TEXT NOT NULL,
                    qty_ordered REAL NOT NULL,
                    qty_received REAL DEFAULT 0,
                    unit_price REAL DEFAULT 0,
                    expected_date TEXT,
                    actual_date TEXT,
                    status TEXT DEFAULT 'draft',
                    blanket_po_id INTEGER,
                    order_id INTEGER,
                    notes TEXT DEFAULT '',
                    created_at TEXT DEFAULT (datetime('now')),
                    updated_at TEXT DEFAULT (datetime('now')),
                    synced_from_pcmrp INTEGER DEFAULT 0
                );
                INSERT INTO purchase_orders (
                    id, po_number, supplier, part_number, qty_ordered, qty_received,
                    unit_price, expected_date, actual_date, status, blanket_po_id,
                    order_id, notes, created_at, updated_at, synced_from_pcmrp
                )
                SELECT
                    id, po_number, supplier, part_number, qty_ordered, qty_received,
                    unit_price, expected_date, actual_date, status, blanket_po_id,
                    order_id, notes, created_at, updated_at, synced_from_pcmrp
                FROM purchase_orders_legacy;
                DROP TABLE purchase_orders_legacy;
                COMMIT;
                """
            )
        self.conn.executescript(
            """
            CREATE INDEX IF NOT EXISTS idx_po_part ON purchase_orders(part_number);
            CREATE INDEX IF NOT EXISTS idx_po_status ON purchase_orders(status);
            CREATE INDEX IF NOT EXISTS idx_po_blanket ON purchase_orders(blanket_po_id);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_po_local_identity
                ON purchase_orders(po_number, part_number)
                WHERE source_line_id IS NULL;
            CREATE UNIQUE INDEX IF NOT EXISTS idx_po_source_identity
                ON purchase_orders(po_number, source_line_id)
                WHERE source_line_id IS NOT NULL;
            """
        )
        self.conn.commit()

    def _migrate_production_document_jobs(self):
        """Add durable delivery identity and parent/child job relationships."""
        columns = {row["name"] for row in self.conn.execute("PRAGMA table_info(jobs)")}
        if "idempotency_key" not in columns:
            self.conn.execute("ALTER TABLE jobs ADD COLUMN idempotency_key TEXT")
        if "parent_job_id" not in columns:
            self.conn.execute("ALTER TABLE jobs ADD COLUMN parent_job_id INTEGER REFERENCES jobs(id)")
        self.conn.executescript(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_idempotency
                ON jobs (idempotency_key) WHERE idempotency_key IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_jobs_parent
                ON jobs (parent_job_id, created_at);
            """
        )
        self.conn.commit()

    def set_override(self, part_number: str, **fields):
        """Set or update an override. Merges with existing override if present.

        Accepted fields: any key in ``_OVERRIDE_COLUMNS``.
        When ticket_type changes, a row is inserted into override_history.
        """
        pn = part_number.upper()

        # Load existing override to merge
        existing = self._get_override_row(pn)
        merged = dict(existing) if existing else {}
        old_type = merged.get("ticket_type")
        if isinstance(fields.get("ticket_type"), str):
            fields["ticket_type"] = canonical_sub_assembly_name(fields["ticket_type"])
        merged.update({k: v for k, v in fields.items() if k in _OVERRIDE_COLUMNS})
        new_type = merged.get("ticket_type")

        # Build INSERT OR REPLACE dynamically from _OVERRIDE_COLUMNS
        col_names = ["part_number"] + list(_OVERRIDE_COLUMNS.keys()) + ["updated_at"]
        placeholders = ", ".join("?" for _ in col_names)
        col_clause = ", ".join(col_names)
        values = [pn] + [merged.get(c) for c in _OVERRIDE_COLUMNS] + [datetime.now().isoformat()]

        self.conn.execute(
            f"INSERT OR REPLACE INTO overrides ({col_clause}) VALUES ({placeholders})",
            values,
        )

        # Record audit trail when ticket_type changes
        if "ticket_type" in fields and new_type != old_type:
            self.conn.execute(
                "INSERT INTO override_history (part_number, old_type, new_type) VALUES (?, ?, ?)",
                (pn, old_type, new_type),
            )

        self.conn.commit()

    def _get_override_row(self, part_number: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM overrides WHERE part_number = ?",
            (part_number.upper(),),
        ).fetchone()
        return dict(row) if row else None

    def list_overrides(self) -> list[dict]:
        rows = self.conn.execute("SELECT * FROM overrides ORDER BY part_number").fetchall()
        return [_strip_retired_override_fields(dict(r)) for r in rows]

    # --- Override History ---

    def get_override_history(self, part_number: str, limit: int = 10) -> list[dict]:
        """Return override history for a part, newest first."""
        rows = self.conn.execute(
            "SELECT * FROM override_history WHERE part_number = ? ORDER BY timestamp DESC LIMIT ?",
            (part_number.upper(), limit),
        ).fetchall()
        return [dict(r) for r in rows]

    def get_override_history_all(self, part_number: str) -> list[dict]:
        """Return full override history for a part, newest first."""
        rows = self.conn.execute(
            "SELECT * FROM override_history WHERE part_number = ? ORDER BY timestamp DESC",
            (part_number.upper(),),
        ).fetchall()
        return [dict(r) for r in rows]

    def set_config(self, key: str, value: str):
        self.conn.execute("INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)", (key, value))
        self.conn.commit()

    def get_config(self, key: str, default: str | None = None) -> str | None:
        row = self.conn.execute("SELECT value FROM config WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default

    def has_unmigrated_settings(self, target: DatabaseBackend) -> bool:
        """Detect meaningful local settings that an empty shared backend lacks."""
        for row in self.conn.execute("SELECT key, value FROM config"):
            if row["key"] not in LOCAL_CONFIG_KEYS and target.get_config(row["key"]) != row["value"]:
                return True
        baseline = LocalDB(":memory:")
        try:
            local_types = {row["name"]: row for row in self.list_part_types()}
            default_types = {row["name"]: row for row in baseline.list_part_types()}
        finally:
            baseline.close()
        if local_types == default_types:
            return False
        target_types = {row["name"]: row for row in target.list_part_types()}
        return local_types.keys() != target_types.keys() or any(
            any(target_types[name].get(key) != value for key, value in row.items()) for name, row in local_types.items()
        )

    # --- Part Type Registry ---

    _DEFAULT_PART_TYPES = [
        ("WELD", "#ED1C23", "Weldment work orders", 1, 1, 1),
        ("FAB", "#17AEEB", "Fabrication work orders", 2, 1, 1),
        ("ASSEMBLY", "#22C55E", "Assembly work orders", 3, 1, 1),
        ("SUB ASSEMBLY", "#A855F7", "Sub-assembly work orders", 4, 1, 1),
        ("PURCHASED", "#9EA7AD", "Purchased parts", 5, 0, 1),
        ("RAW_MATERIAL", "#F59E0B", "Raw material / steel stock", 6, 0, 1),
        ("SHIPOUT", "#EC4899", "Ship-out items", 7, 0, 1),
        ("KIT", "#17AEEB", "Kit sales orders", 8, 0, 1),
    ]

    def _seed_part_types(self):
        """Insert default part types only on first run (table empty)."""
        row = self.conn.execute("SELECT COUNT(*) AS cnt FROM part_types").fetchone()
        if row["cnt"] > 0:
            return
        for name, color, desc, order, is_wo, is_builtin in self._DEFAULT_PART_TYPES:
            self.conn.execute(
                """INSERT OR IGNORE INTO part_types (name, color, description, sort_order, is_work_order, is_builtin)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (name, color, desc, order, is_wo, is_builtin),
            )
        self.conn.commit()

    def _merge_sub_assembly(self):
        with self.conn:
            rows = self.conn.execute(
                "SELECT name FROM part_types WHERE upper(trim(name)) IN ('SUB ASSEMBLY','SUB_ASSEMBLY') "
                "ORDER BY CASE WHEN name='SUB ASSEMBLY' THEN 0 WHEN upper(trim(name))='SUB ASSEMBLY' THEN 1 ELSE 2 END, name"
            ).fetchall()
            if rows:
                keep = rows[0]["name"]
                self.conn.executemany("DELETE FROM part_types WHERE name=?", [(row["name"],) for row in rows[1:]])
                if keep != "SUB ASSEMBLY":
                    self.conn.execute("UPDATE part_types SET name='SUB ASSEMBLY' WHERE name=?", (keep,))
                self.conn.execute(
                    "UPDATE overrides SET ticket_type='SUB ASSEMBLY' WHERE ticket_type<>'SUB ASSEMBLY' "
                    "AND upper(trim(ticket_type)) IN ('SUB ASSEMBLY','SUB_ASSEMBLY')"
                )

    def list_part_types(self) -> list[dict]:
        with self._lock:
            rows = self.conn.execute("SELECT * FROM part_types ORDER BY sort_order, name").fetchall()
        return [dict(r) for r in rows]

    def add_part_type(
        self,
        name: str,
        color: str = "#9EA7AD",
        description: str = "",
        sort_order: int = 99,
        is_work_order: bool = False,
        show_in_production_orders: bool = False,
        show_in_shipout: bool = False,
        default_lead_time_days: int = 0,
    ):
        self.conn.execute(
            """INSERT INTO part_types (name, color, description, sort_order, is_work_order, is_builtin,
               show_in_production_orders, show_in_shipout, default_lead_time_days)
               VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)""",
            (
                canonical_sub_assembly_name(name),
                color,
                description,
                sort_order,
                int(is_work_order),
                int(show_in_production_orders),
                int(show_in_shipout),
                default_lead_time_days,
            ),
        )
        self.conn.commit()

    def reorder_part_types(self, expected: list[str], ordered: list[str]) -> None:
        """Compare and verify the complete order before committing a move."""
        with self._lock:
            if self._in_transaction or self.conn.in_transaction:
                raise RuntimeError("Finish the current transaction before moving a part type.")
            # Keep the transaction private even if a background operation
            # commits a separate change on the shared file-backed adapter.
            file = self.conn.execute("PRAGMA database_list").fetchone()[2]
            if not file:
                self._write_type_positions(self.conn, expected, ordered)
            else:
                path = Path(file).resolve().as_uri() + "?mode=rw"
                with closing(sqlite3.connect(path, uri=True, timeout=0.15)) as writer:
                    self._write_type_positions(writer, expected, ordered)

    @staticmethod
    def _write_type_positions(writer, expected: list[str], ordered: list[str]) -> None:
        read_positions = "SELECT sort_order, name FROM part_types ORDER BY sort_order, name"
        with writer:
            writer.execute("BEGIN IMMEDIATE")
            current = [name for _, name in writer.execute(read_positions)]
            positions = ranked_types(current, expected, ordered)
            writer.executemany("UPDATE part_types SET sort_order = ? WHERE name = ?", positions)
            verify_positions([tuple(row) for row in writer.execute(read_positions)], positions)

    def update_part_type(self, name: str, **fields):
        allowed = {
            "color",
            "description",
            "sort_order",
            "is_work_order",
            "show_in_production_orders",
            "show_in_shipout",
            "default_lead_time_days",
        }
        new_name = fields.pop("new_name", None)
        updates = {k: v for k, v in fields.items() if k in allowed}
        if new_name:
            new_name = canonical_sub_assembly_name(new_name)
            updates["name"] = new_name
        if not updates:
            return
        set_clause = ", ".join(f"{k} = ?" for k in updates)
        values = list(updates.values()) + [name]
        self.conn.execute(f"UPDATE part_types SET {set_clause} WHERE name = ?", values)
        # If renamed, update any overrides referencing the old name
        if new_name and new_name != name:
            self.conn.execute(
                "UPDATE overrides SET ticket_type = ? WHERE ticket_type = ?",
                (new_name, name),
            )
        self.conn.commit()

    def delete_part_type(self, name: str):
        self.conn.execute("DELETE FROM part_types WHERE name = ?", (name,))
        self.conn.commit()

    # --- Job Queue ---

    RETRY_DELAYS = [30, 120, 600]  # seconds: 30s, 2min, 10min

    def create_job(
        self,
        job_type: str,
        data: dict,
        priority: int = 0,
        max_retries: int = 3,
        *,
        idempotency_key: str | None = None,
        parent_job_id: int | None = None,
    ) -> int:
        """Create a durable job, returning the existing ID for an idempotent replay."""
        with self._lock:
            if idempotency_key:
                existing = self.get_job_by_idempotency_key(idempotency_key)
                if existing:
                    return int(existing["id"])
            try:
                cursor = self.conn.execute(
                    """INSERT INTO jobs
                       (type, priority, data, max_retries, idempotency_key, parent_job_id)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                    (
                        job_type,
                        priority,
                        json.dumps(data),
                        max_retries,
                        idempotency_key,
                        parent_job_id,
                    ),
                )
            except sqlite3.IntegrityError:
                if not idempotency_key:
                    raise
                existing = self.get_job_by_idempotency_key(idempotency_key)
                if not existing:
                    raise
                return int(existing["id"])
            job_id = int(cursor.lastrowid)
            self.conn.execute(
                "INSERT INTO job_transitions (job_id, to_state) VALUES (?, 'pending')",
                (job_id,),
            )
            self.conn.commit()
            return job_id

    def get_job(self, job_id: int) -> dict | None:
        row = self.conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        return dict(row) if row else None

    def get_job_by_idempotency_key(self, idempotency_key: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM jobs WHERE idempotency_key = ?",
            (idempotency_key,),
        ).fetchone()
        return dict(row) if row else None

    def get_child_jobs(self, parent_job_id: int) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM jobs WHERE parent_job_id = ? ORDER BY id",
            (parent_job_id,),
        ).fetchall()
        return [dict(row) for row in rows]

    def get_job_transitions(self, job_id: int) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM job_transitions WHERE job_id = ? ORDER BY id",
            (job_id,),
        ).fetchall()
        return [dict(row) for row in rows]

    def start_job(self, job_id: int) -> dict | None:
        """Move one pending job to running and record the transition."""
        with self._lock, self.conn:
            claimed = self.conn.execute(
                """UPDATE jobs SET status = 'running', started_at = CURRENT_TIMESTAMP,
                   updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'""",
                (job_id,),
            )
            if claimed.rowcount != 1:
                return None
            self.conn.execute(
                """INSERT INTO job_transitions (job_id, from_state, to_state)
                   VALUES (?, 'pending', 'running')""",
                (job_id,),
            )
            return self.get_job(job_id)

    def claim_next_job(self, job_type: str) -> dict | None:
        """Atomically claim the next pending job. Uses BEGIN IMMEDIATE for write lock.

        Thread-safe via internal lock.
        """
        with self._lock:
            self.conn.execute("BEGIN IMMEDIATE")
            try:
                row = self.conn.execute(
                    """SELECT candidate.* FROM jobs AS candidate
                       WHERE candidate.status = 'pending' AND candidate.type = ?
                         AND (
                           candidate.type != 'print_document'
                           OR candidate.parent_job_id IS NULL
                           OR EXISTS (
                             SELECT 1 FROM jobs AS delivery
                             WHERE delivery.id = candidate.parent_job_id
                               AND (
                                 delivery.type != 'production_document_delivery'
                                 OR delivery.status = 'completed'
                                 OR EXISTS (
                                   SELECT 1 FROM jobs AS original
                                   WHERE original.id = json_extract(candidate.data, '$.reprint_of')
                                     AND original.parent_job_id = delivery.id
                                     AND original.type = candidate.type
                                     AND (
                                       (original.status = 'completed' AND
                                        json_extract(candidate.data, '$.reprint_reason') = 'operator_requested_copy')
                                       OR (original.status = 'failed' AND
                                           json_extract(original.result, '$.submission_state') = 'unknown' AND
                                           json_extract(original.result, '$.retry_safe') = 0 AND
                                           json_extract(candidate.data, '$.reprint_reason') =
                                             'operator_confirmed_after_queue_check')
                                     )
                                 )
                               )
                           )
                         )
                         AND (
                           candidate.parent_job_id IS NULL
                           OR COALESCE(
                             json_extract(candidate.data, '$.document_type'), ''
                           ) != 'full_production_book'
                           OR NOT EXISTS (
                             SELECT 1 FROM jobs AS predecessor
                             WHERE predecessor.parent_job_id = candidate.parent_job_id
                               AND predecessor.type = candidate.type
                               AND CAST(
                                 json_extract(predecessor.data, '$.sequence') AS INTEGER
                               ) < CAST(
                                 json_extract(candidate.data, '$.sequence') AS INTEGER
                               )
                               AND NOT EXISTS (
                                 SELECT 1 FROM jobs AS completed_attempt
                                 WHERE completed_attempt.parent_job_id = candidate.parent_job_id
                                   AND completed_attempt.type = candidate.type
                                   AND completed_attempt.status = 'completed'
                                   AND CAST(
                                     json_extract(completed_attempt.data, '$.sequence') AS INTEGER
                                   ) = CAST(
                                     json_extract(predecessor.data, '$.sequence') AS INTEGER
                                   )
                               )
                           )
                         )
                       ORDER BY candidate.priority DESC, candidate.created_at ASC,
                                candidate.id ASC
                       LIMIT 1""",
                    (job_type,),
                ).fetchone()
                if not row:
                    self.conn.execute("COMMIT")
                    return None
                self.conn.execute(
                    "UPDATE jobs SET status = 'running', started_at = CURRENT_TIMESTAMP, "
                    "updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (row["id"],),
                )
                self.conn.execute(
                    "INSERT INTO job_transitions (job_id, from_state, to_state) VALUES (?, 'pending', 'running')",
                    (row["id"],),
                )
                self.conn.execute("COMMIT")
                return dict(row)
            except Exception:
                self.conn.execute("ROLLBACK")
                raise

    def complete_job(self, job_id: int, result: dict | None = None):
        """Mark a job as completed with optional result data."""
        with self._lock, self.conn:
            job = self.get_job(job_id)
            previous = job["status"] if job else "running"
            self.conn.execute(
                "UPDATE jobs SET status = 'completed', result = ?, "
                "completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (json.dumps(result) if result else None, job_id),
            )
            self.conn.execute(
                "INSERT INTO job_transitions (job_id, from_state, to_state) VALUES (?, ?, 'completed')",
                (job_id, previous),
            )

    def fail_job(self, job_id: int, error: str, details: dict | None = None):
        """Mark a job as failed with error message."""
        with self._lock, self.conn:
            job = self.get_job(job_id)
            previous = job["status"] if job else "running"
            result = {"error": error, **(details or {})}
            self.conn.execute(
                "UPDATE jobs SET status = 'failed', result = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (json.dumps(result), job_id),
            )
            self.conn.execute(
                "INSERT INTO job_transitions (job_id, from_state, to_state, metadata) VALUES (?, ?, 'failed', ?)",
                (job_id, previous, json.dumps(result)),
            )

    def requeue_job(self, job_id: int):
        """Re-queue a failed job for retry (increment retry_count, set pending)."""
        self.conn.execute(
            "UPDATE jobs SET status = 'pending', retry_count = retry_count + 1, "
            "updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (job_id,),
        )
        self.conn.commit()

    def retry_job(self, job_id: int, *, requested_by: str = "system") -> dict | None:
        """Retry the same failed job identity and retain transition evidence."""
        with self._lock:
            job = self.get_job(job_id)
            if not job or job["status"] != "failed":
                return None
            self.conn.execute(
                """UPDATE jobs SET status = 'pending', retry_count = retry_count + 1,
                   result = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?""",
                (job_id,),
            )
            self.conn.execute(
                """INSERT INTO job_transitions (job_id, from_state, to_state, metadata)
                   VALUES (?, 'failed', 'pending', ?)""",
                (job_id, json.dumps({"requested_by": requested_by, "reason": "manual_retry"})),
            )
            self.conn.commit()
            return self.get_job(job_id)

    def cancel_job(self, job_id: int, *, requested_by: str = "system") -> dict | None:
        """Cancel a pending job before the spool worker claims it."""
        with self._lock:
            job = self.get_job(job_id)
            if not job or job["status"] != "pending":
                return None
            self.conn.execute(
                """UPDATE jobs SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
                   WHERE id = ?""",
                (job_id,),
            )
            self.conn.execute(
                """INSERT INTO job_transitions (job_id, from_state, to_state, metadata)
                   VALUES (?, 'pending', 'cancelled', ?)""",
                (job_id, json.dumps({"requested_by": requested_by})),
            )
            self.conn.commit()
            return self.get_job(job_id)

    def create_cancelled_book_reprint(self, job_id: int, data: dict, *, idempotency_key: str) -> dict | None:
        """Create at most one replacement per cancelled attempt, across connections."""
        with self._lock:
            self.conn.execute("BEGIN IMMEDIATE")
            try:
                original = self.conn.execute(
                    """SELECT child.* FROM jobs child JOIN jobs parent ON parent.id = child.parent_job_id
                       WHERE child.id = ? AND child.type = 'print_document' AND child.status = 'cancelled'
                         AND parent.type = 'production_document_delivery' AND parent.status = 'completed'
                         AND json_extract(parent.data, '$.document_type') = 'full_production_book'
                         AND json_extract(parent.data, '$.delivery_mode') = 'print'""",
                    (job_id,),
                ).fetchone()
                result = None
                if original:
                    existing = self.conn.execute(
                        """SELECT * FROM jobs WHERE idempotency_key = ? OR
                           (parent_job_id = ? AND type = 'print_document' AND
                            json_extract(data, '$.supersedes_job_id') = ?) ORDER BY id LIMIT 1""",
                        (idempotency_key, original["parent_job_id"], job_id),
                    ).fetchone()
                    if existing:
                        result = {**dict(existing), "replayed": True}
                    else:
                        cursor = self.conn.execute(
                            """INSERT INTO jobs (type, priority, data, max_retries, idempotency_key, parent_job_id)
                               VALUES ('print_document', ?, ?, ?, ?, ?)""",
                            (
                                original["priority"],
                                json.dumps(data),
                                original["max_retries"],
                                idempotency_key,
                                original["parent_job_id"],
                            ),
                        )
                        self.conn.execute(
                            "INSERT INTO job_transitions (job_id, to_state) VALUES (?, 'pending')",
                            (cursor.lastrowid,),
                        )
                        result = {**self.get_job(cursor.lastrowid), "replayed": False}
                self.conn.commit()
                return result
            except Exception:
                self.conn.rollback()
                raise

    def cancel_book_print_jobs(self, delivery_id: int, *, requested_by: str) -> bool:
        """Serialize the whole pending remainder with claims from other connections."""
        with self._lock:
            self.conn.execute("BEGIN IMMEDIATE")
            try:
                parent = self.conn.execute(
                    """SELECT id FROM jobs WHERE id = ? AND type = 'production_document_delivery'
                       AND status = 'completed' AND json_extract(data, '$.document_type') = 'full_production_book'
                       AND json_extract(data, '$.delivery_mode') = 'print'""",
                    (delivery_id,),
                ).fetchone()
                if parent:
                    rows = self.conn.execute(
                        """UPDATE jobs SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
                           WHERE parent_job_id = ? AND type = 'print_document' AND status = 'pending'
                           RETURNING id""",
                        (delivery_id,),
                    ).fetchall()
                    metadata = json.dumps({"requested_by": requested_by, "reason": "cancel_book_remaining"})
                    self.conn.executemany(
                        """INSERT INTO job_transitions (job_id, from_state, to_state, metadata)
                           VALUES (?, 'pending', 'cancelled', ?)""",
                        [(row["id"], metadata) for row in rows],
                    )
                self.conn.commit()
                return parent is not None
            except Exception:
                self.conn.rollback()
                raise

    def recover_stale_print_jobs(self) -> dict[str, int]:
        """An interrupted print has no proof of non-submission, even for legacy jobs."""
        needs_attention = 0
        with self._lock, self.conn:
            rows = self.conn.execute(
                """SELECT * FROM jobs WHERE status = 'running'
                   AND type = 'print_document'
                   AND updated_at < datetime('now', '-5 minutes')"""
            ).fetchall()
            for row in rows:
                result = {
                    "error": "Interrupted spool submission has no confirmed final receipt; check the printer queue.",
                    "submission_state": "unknown",
                    "retry_safe": False,
                }
                self.conn.execute(
                    """UPDATE jobs SET status = 'failed', result = ?,
                       updated_at = CURRENT_TIMESTAMP WHERE id = ?""",
                    (json.dumps(result), row["id"]),
                )
                self.conn.execute(
                    """INSERT INTO job_transitions
                       (job_id, from_state, to_state, metadata)
                       VALUES (?, 'running', 'failed', ?)""",
                    (row["id"], json.dumps(result)),
                )
                needs_attention += 1
        return {"recovered": 0, "needs_attention": needs_attention}

    def list_jobs(self, job_type: str | None = None, status: str | None = None, limit: int = 50) -> list[dict]:
        """List jobs with optional filters."""
        query = "SELECT * FROM jobs WHERE 1=1"
        params = []
        if job_type:
            query += " AND type = ?"
            params.append(job_type)
        if status:
            query += " AND status = ?"
            params.append(status)
        query += " ORDER BY created_at DESC, id DESC LIMIT ?"
        params.append(limit)
        rows = self.conn.execute(query, params).fetchall()
        return [dict(r) for r in rows]

    # --- Aerial Tracking ---

    def _write_inventory_observation(self, operation, *args, **kwargs):
        with self._lock:
            if self.conn.in_transaction:
                raise RuntimeError("Observation recording requires an owned transaction")
            synchronous = self.conn.execute("PRAGMA synchronous").fetchone()[0]
            try:
                self.conn.execute("PRAGMA synchronous=FULL")
                self.conn.execute("BEGIN IMMEDIATE")
                operation(self.conn, *args, **kwargs)
                self.conn.commit()
            except BaseException:
                self.conn.rollback()
                raise
            finally:
                self.conn.execute(f"PRAGMA synchronous={synchronous}")

    def stage_inventory_observation(self, batch):
        from pcmrp.inventory_observations import stage_observation

        self._write_inventory_observation(stage_observation, batch)

    def finish_inventory_observation(self, batch_id, *, published):
        from pcmrp.inventory_observations import finish_observation

        self._write_inventory_observation(finish_observation, batch_id, published=published)

    def pending_inventory_observations(self, origin_id):
        from pcmrp.inventory_observations import pending_observations

        with self._lock:
            return pending_observations(self.conn, origin_id)

    def get_inventory_observation(self, batch_id):
        with self._lock:
            row = self.conn.execute(
                "SELECT * FROM inventory_observation_batches WHERE batch_id=?", (batch_id,)
            ).fetchone()
            return dict(row) if row else None

    def acknowledge_inventory_observations(self, origin_id, replica_id):
        from pcmrp.inventory_observations import acknowledge_observations

        self._write_inventory_observation(acknowledge_observations, origin_id, replica_id)

    def record_inventory_changes_batch(self, changes: list[tuple]):
        """Bulk insert inventory changes. Each tuple: (part_number, field, old_value, new_value, delta, snapshot_time)."""
        self.conn.executemany(
            "INSERT INTO inventory_changes (part_number, field, old_value, new_value, delta, snapshot_time) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            changes,
        )
        self.conn.commit()

    def get_inventory_history(self, part_number: str, limit: int = 200) -> list[dict]:
        """Return inventory change history for a part, newest first."""
        rows = self.conn.execute(
            "SELECT * FROM inventory_changes WHERE part_number = ? ORDER BY created_at DESC LIMIT ?",
            (part_number, limit),
        ).fetchall()
        return [dict(r) for r in rows]

    def prune_inventory_changes(self, retention_days: int = 90):
        """Delete inventory changes older than retention_days."""
        with self._lock, self.conn:
            self.conn.execute(
                "DELETE FROM inventory_changes WHERE created_at < datetime('now', ?)", (f"-{retention_days} days",)
            )
            self.conn.execute(
                "DELETE FROM inventory_observation_batches WHERE state != 'pending' "
                "AND (state = 'abandoned' OR acknowledged_at IS NOT NULL) "
                "AND datetime(COALESCE(acknowledged_at,finished_at)) < datetime('now', ?)",
                (f"-{retention_days} days",),
            )

    # --- Part Lead Overrides ---

    def set_part_lead_override(self, part_number: str, lead_days: float) -> None:
        """Set or replace a part-level lead time override."""
        self.conn.execute(
            "INSERT OR REPLACE INTO part_lead_overrides (part_number, lead_days, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
            (part_number, lead_days),
        )
        self.conn.commit()

    def list_part_lead_overrides(self) -> list[dict]:
        """List all part-level lead time overrides."""
        rows = self.conn.execute("SELECT * FROM part_lead_overrides ORDER BY part_number").fetchall()
        return [dict(r) for r in rows]

    def delete_part_lead_override(self, part_number: str) -> None:
        """Delete a part-level lead time override."""
        self.conn.execute("DELETE FROM part_lead_overrides WHERE part_number = ?", (part_number,))
        self.conn.commit()

    # --- User Stubs (PostgreSQL required for real user management) ---

    def list_users(self) -> list[dict]:
        return []

    def add_user(self, name: str, initials: str = "") -> dict:
        raise NotImplementedError("User management requires PostgreSQL")

    def close(self):
        with self._planning_read_lock:
            self._closed = True
            if self._planning_read_conn is not None:
                self._planning_read_conn.close()
                self._planning_read_conn = None
        self.conn.close()

    # --- DatabaseBackend protocol methods ---

    def execute(self, sql: str, params: tuple = ()) -> list[dict]:
        """Return every row and commit writes outside a caller's transaction."""
        with self._lock:
            caller_transaction = self._in_transaction or self.conn.in_transaction
            cursor = self.conn.execute(sql, params)
            # Fetch RETURNING rows before SQLite finalizes the write and rowcount.
            rows = cursor.fetchall() if cursor.description is not None else []
            if not caller_transaction and cursor.rowcount >= 0 and self.conn.in_transaction:
                self.conn.commit()
            return [dict(r) for r in rows]


# Alias for code that wants a type-annotated backend
SQLiteBackend = LocalDB
