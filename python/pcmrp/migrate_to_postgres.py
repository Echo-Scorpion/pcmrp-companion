"""Migrate local SQLite overrides.db to PostgreSQL.

Provides an idempotent, table-by-table migration with:
- Timestamped backup of the local SQLite file before migration
- Progress callbacks for UI display
- Row-count verification with spot-check sampling
- Revert capability (restore from backup)
"""

from __future__ import annotations

import json
import logging
import math
import os
import random
import sqlite3
import tempfile
from collections.abc import Callable
from contextlib import closing
from datetime import date, datetime
from decimal import Decimal

from pcmrp.db import LOCAL_CONFIG_KEYS

logger = logging.getLogger("sidecar")

# Tables to migrate, in dependency order (parents before children).
# Tuple of (sqlite_table, pg_table, has_serial_pk, pk_column).
MIGRATION_TABLES: list[tuple[str, str, bool, str]] = [
    # Text-PK tables first (no sequence to reset)
    ("overrides", "overrides", False, "part_number"),
    ("config", "shared_config", False, "key"),
    ("part_types", "part_types", False, "name"),
    ("part_lead_overrides", "part_lead_overrides", False, "part_number"),
    ("locations", "locations", False, "code"),
    ("aerial_tracking", "aerial_tracking", False, "part_number"),
    ("schedule_config", "schedule_config", False, "key"),
    ("internal_due_dates", "internal_due_dates", False, "sales_order"),
    # Serial-PK tables (order matters for FK references)
    ("schedule_batches", "schedule_batches", True, "id"),
    ("schedule_resources", "schedule_resources", True, "id"),
    ("schedule_orders", "schedule_orders", True, "id"),
    ("schedule_tasks", "schedule_tasks", True, "id"),
    ("schedule_dependencies", "schedule_dependencies", True, "id"),
    ("schedule_order_items", "schedule_order_items", True, "id"),
    ("schedule_task_lead_overrides", "schedule_task_lead_overrides", False, "task_id"),
    ("shortage_checklists", "shortage_checklists", True, "id"),
    ("shortage_checklist_items", "shortage_checklist_items", True, "id"),
    ("sync_log", "sync_log", True, "id"),
    ("inventory_transactions", "inventory_transactions", True, "id"),
    ("purchase_orders", "purchase_orders", True, "id"),
    ("jobs", "jobs", True, "id"),
    ("job_transitions", "job_transitions", True, "id"),
    ("inventory_changes", "inventory_changes", True, "id"),
    ("inventory_observation_batches", "inventory_observation_batches", False, "batch_id"),
    ("inventory_state", "inventory_state", False, "part_number"),
    ("inventory_adjustment_history", "inventory_adjustment_history", False, "history_id"),
    ("mrp_snapshots", "mrp_snapshots", True, "id"),
    ("location_transfers", "location_transfers", True, "id"),
    ("status_history", "status_history", True, "id"),
    ("override_history", "override_history", True, "id"),
]


# Columns that are INTEGER in SQLite but BOOLEAN in PostgreSQL
BOOL_COLUMNS = {
    "overrides": {"has_print", "is_raw_material"},
    "part_types": {"is_work_order", "is_builtin", "show_in_mrp", "show_in_production_orders", "show_in_shipout"},
    "locations": {"is_external"},
    "sync_log": {"success"},
    "inventory_transactions": {"synced_to_pcmrp"},
    "purchase_orders": {"synced_from_pcmrp"},
    "shortage_checklist_items": {"checked"},
}


class MigrationProgress:
    """Tracks migration progress for UI display."""

    def __init__(self):
        self.current_table: str = ""
        self.current_row: int = 0
        self.total_rows: int = 0
        self.tables_done: int = 0
        self.tables_total: int = len(MIGRATION_TABLES)
        self.phase: str = "preparing"  # preparing, backing_up, migrating, verifying, done, failed

    def to_dict(self) -> dict:
        return {
            "phase": self.phase,
            "current_table": self.current_table,
            "current_row": self.current_row,
            "total_rows": self.total_rows,
            "tables_done": self.tables_done,
            "tables_total": self.tables_total,
        }


class MigrationError(Exception):
    """Raised when migration fails."""

    def __init__(self, message: str, *, outcome_unknown: bool = False):
        super().__init__(message)
        self.outcome_unknown = outcome_unknown


class VerificationError(MigrationError):
    """Raised when post-migration verification fails."""

    pass


def backup_sqlite(db_path: str) -> str:
    """Create a timestamped backup of the SQLite database.

    Uses SQLite's built-in backup API to ensure a consistent copy
    (important when WAL mode is active).

    Returns the path to the backup file.
    """
    if not os.path.isfile(db_path):
        raise MigrationError(f"SQLite database not found: {db_path}")
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    fd, backup_path = tempfile.mkstemp(
        prefix=f"{os.path.basename(db_path)}.backup_{timestamp}_", dir=os.path.dirname(db_path) or "."
    )
    os.close(fd)

    with closing(sqlite3.connect(db_path)) as src, closing(sqlite3.connect(backup_path)) as dst:
        src.backup(dst)
    logger.info(f"Created backup: {backup_path}")
    return backup_path


def restore_from_backup(backup_path: str, db_path: str):
    """Restore SQLite database from a backup file."""
    if not os.path.isfile(backup_path):
        raise MigrationError(f"Backup file not found: {backup_path}")
    with closing(sqlite3.connect(backup_path)) as source, closing(sqlite3.connect(db_path)) as destination:
        source.backup(destination)
    logger.info(f"Restored from backup: {backup_path}")


def _get_sqlite_columns(sqlite_conn: sqlite3.Connection, table: str) -> list[str]:
    """Get column names for a SQLite table."""
    cursor = sqlite_conn.execute(f"PRAGMA table_info({table})")
    return [row[1] for row in cursor.fetchall()]


def _get_pg_columns(pg_conn, table: str) -> list[str]:
    """Get column names for a PostgreSQL table."""
    cursor = pg_conn.execute(
        "SELECT column_name FROM information_schema.columns WHERE table_name = %s ORDER BY ordinal_position",
        (table,),
    )
    return [row[0] for row in cursor.fetchall()]


def _convert_row(row: dict, table: str, pg_columns: set[str]) -> dict:
    """Convert a SQLite row dict for PostgreSQL insertion.

    - Maps INTEGER 0/1 to BOOLEAN for known boolean columns
    - Filters out columns not present in PG table
    - Converts JSON text fields if needed
    """
    bool_cols = BOOL_COLUMNS.get(table, set())
    result = {}
    for col, val in row.items():
        if col not in pg_columns:
            continue
        if col in bool_cols and val is not None:
            val = bool(val)
        result[col] = val
    return result


def _migration_values_equal(source, target) -> bool:
    """Compare SQLite values with PostgreSQL's typed representations."""
    if source in (None, "") and target in (None, ""):
        return True
    try:
        if isinstance(target, datetime) and isinstance(source, str):
            source = datetime.fromisoformat(source)
            if source.tzinfo is None:
                target = target.replace(tzinfo=None)
        elif isinstance(target, date) and isinstance(source, str):
            source = date.fromisoformat(source)
        elif isinstance(target, (dict, list)) and isinstance(source, str):
            source = json.loads(source)
        elif isinstance(target, Decimal):
            source = Decimal(str(source))
        elif isinstance(source, float) and isinstance(target, float):
            # Existing REAL columns have single precision, unlike SQLite REAL.
            return math.isclose(source, target, rel_tol=1e-7, abs_tol=0)
    except (ValueError, TypeError):
        return False
    return source == target


def _count_rows(sqlite_conn: sqlite3.Connection, table: str) -> int:
    """Count rows in a SQLite table."""
    cursor = sqlite_conn.execute(f"SELECT COUNT(*) FROM {table}")
    return cursor.fetchone()[0]


def _count_pg_rows(pg_conn, table: str) -> int:
    """Count rows in a PostgreSQL table."""
    cursor = pg_conn.execute(f"SELECT COUNT(*) FROM {table}")
    return cursor.fetchone()[0]


def _reset_sequence(pg_conn, table: str, pk_col: str = "id"):
    """Reset SERIAL with the copied rows, rolling back both on failure."""
    from psycopg import sql

    seq_name = f"{table}_{pk_col}_seq"
    cursor = pg_conn.execute(f"SELECT MAX({pk_col}) FROM {table}")
    max_val = cursor.fetchone()[0]
    if max_val is not None:
        pg_conn.execute(
            sql.SQL("ALTER SEQUENCE {} RESTART WITH {}").format(sql.Identifier(seq_name), sql.Literal(max_val + 1))
        )


def _select_migration_tables(table_names: set[str] | None) -> list[tuple[str, str, bool, str]]:
    """Return migration tables filtered by PostgreSQL table name when requested."""
    if not table_names:
        return MIGRATION_TABLES
    return [table for table in MIGRATION_TABLES if table[1] in table_names]


def _table_exists_sqlite(sqlite_conn: sqlite3.Connection, table: str) -> bool:
    row = sqlite_conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
        (table,),
    ).fetchone()
    return row is not None


def _migration_rows(sqlite_conn: sqlite3.Connection, table: str) -> list:
    rows = sqlite_conn.execute(f"SELECT * FROM {table}").fetchall()
    if table == "config":
        rows = [row for row in rows if row["key"] not in LOCAL_CONFIG_KEYS]
    return rows


def _check_dependency_coverage(pg_conn, replaced_tables: list[str]) -> None:
    """Reject replacement that would change rows outside the migration scope."""
    from psycopg import sql

    dependencies = pg_conn.execute(
        """SELECT child.relname, parent.relname,
                  ARRAY(SELECT attname FROM unnest(fk.conkey) WITH ORDINALITY AS k(num, pos)
                        JOIN pg_attribute a ON a.attrelid = child.oid AND a.attnum = k.num ORDER BY k.pos),
                  ARRAY(SELECT attname FROM unnest(fk.confkey) WITH ORDINALITY AS k(num, pos)
                        JOIN pg_attribute a ON a.attrelid = parent.oid AND a.attnum = k.num ORDER BY k.pos)
           FROM pg_constraint fk
           JOIN pg_class child ON child.oid = fk.conrelid
           JOIN pg_class parent ON parent.oid = fk.confrelid
           JOIN pg_namespace ns ON ns.oid = child.relnamespace
           WHERE fk.contype = 'f' AND ns.nspname = current_schema()
             AND parent.relname = ANY(%s) AND NOT child.relname = ANY(%s)""",
        (replaced_tables, replaced_tables),
    ).fetchall()
    for child, parent, child_columns, parent_columns in dependencies:
        condition = sql.SQL(" AND ").join(
            sql.SQL("c.{} = p.{}").format(sql.Identifier(child_col), sql.Identifier(parent_col))
            for child_col, parent_col in zip(child_columns, parent_columns, strict=True)
        )
        query = sql.SQL("SELECT 1 FROM {} c JOIN {} p ON {} LIMIT 1").format(
            sql.Identifier(child), sql.Identifier(parent), condition
        )
        if pg_conn.execute(query).fetchone():
            raise MigrationError(f"Cannot replace {parent}: related {child} rows are outside the migration source")


def migrate(
    sqlite_path: str,
    pg_connection_string: str,
    progress_callback: Callable[[MigrationProgress], None] | None = None,
    dry_run: bool = False,
    table_names: set[str] | None = None,
    migration_id: str | None = None,
) -> dict:
    """Run the full migration from SQLite to PostgreSQL.

    Args:
        sqlite_path: Path to the local overrides.db SQLite file.
        pg_connection_string: PostgreSQL connection string.
        progress_callback: Optional callback receiving MigrationProgress updates.
        dry_run: If True, performs a read-only check without writing to PG.
        table_names: Optional set of PostgreSQL table names to migrate. When
            omitted, migrates the full table list.

    Returns:
        A dict with migration results including row counts and backup path.

    Raises:
        MigrationError: If migration fails.
        VerificationError: If post-migration verification fails.
    """
    try:
        import psycopg
    except ImportError as exc:
        raise MigrationError(
            "psycopg 3 is required for PostgreSQL migration. Install it with: pip install psycopg[binary]"
        ) from exc

    progress = MigrationProgress()
    selected_tables = _select_migration_tables(table_names)
    progress.tables_total = len(selected_tables)

    def _report(phase: str | None = None):
        if phase:
            progress.phase = phase
        if progress_callback:
            progress_callback(progress)

    # Phase 1: Validate inputs
    _report("preparing")
    if not os.path.isfile(sqlite_path):
        raise MigrationError(f"SQLite database not found: {sqlite_path}")

    # Phase 2: Backup
    _report("backing_up")
    backup_path = backup_sqlite(sqlite_path) if not dry_run else ""

    # Phase 3: Open connections
    # Migrate the exact recoverable version, even if the live profile changes.
    sqlite_conn = sqlite3.connect(backup_path or sqlite_path)
    sqlite_conn.row_factory = sqlite3.Row

    pg_conn = None

    results: dict[str, dict] = {}
    commit_started = False

    try:
        pg_conn = psycopg.connect(pg_connection_string, autocommit=False)
        sqlite_conn.execute("BEGIN")  # Keep source rows/counts/verification on one view.
        present_tables = {table for table, _, _, _ in selected_tables if _table_exists_sqlite(sqlite_conn, table)}
        # Phase 4: Migrate table by table
        _report("migrating")

        if not dry_run:
            from psycopg import sql

            replaced_tables = [pg_table for table, pg_table, _, _ in selected_tables if table in present_tables]
            if replaced_tables:
                locked_tables = set(replaced_tables)
                if {"inventory_changes", "inventory_observation_batches"}.intersection(locked_tables):
                    locked_tables.update({"inventory_changes", "inventory_observation_batches"})
                # EXCLUSIVE allows ordinary readers but blocks FK key-share
                # checks as well as writers until dependency check + replacement commit.
                pg_conn.execute("SET LOCAL lock_timeout = '5s'")
                pg_conn.execute(
                    sql.SQL("LOCK TABLE {} IN EXCLUSIVE MODE").format(
                        sql.SQL(", ").join(sql.Identifier(table) for table in sorted(locked_tables))
                    )
                )
            if (
                "jobs" in replaced_tables
                and pg_conn.execute(
                    "SELECT 1 FROM jobs WHERE type = 'print_document' AND status = 'running' LIMIT 1"
                ).fetchone()
            ):
                raise MigrationError(
                    "A print job is active in the target database. Retry migration after it completes."
                )
            observation_tables = {"inventory_changes", "inventory_observation_batches"}
            if observation_tables.intersection(replaced_tables):
                if (
                    "inventory_observation_batches" in present_tables
                    and sqlite_conn.execute(
                        "SELECT 1 FROM inventory_observation_batches WHERE state='pending' "
                        "OR (state='applied' AND acknowledged_at IS NULL) LIMIT 1"
                    ).fetchone()
                ) or pg_conn.execute(
                    "SELECT 1 FROM inventory_observation_batches WHERE state='pending' "
                    "OR (state='applied' AND acknowledged_at IS NULL) LIMIT 1"
                ).fetchone():
                    raise MigrationError("Recover pending inventory observations before migrating history.")
                if not observation_tables.issubset(replaced_tables) and (
                    pg_conn.execute("SELECT 1 FROM inventory_observation_batches LIMIT 1").fetchone()
                    or (
                        _table_exists_sqlite(sqlite_conn, "inventory_observation_batches")
                        and sqlite_conn.execute("SELECT 1 FROM inventory_observation_batches LIMIT 1").fetchone()
                    )
                ):
                    raise MigrationError("Inventory history and its observation journal must migrate together.")
            _check_dependency_coverage(pg_conn, replaced_tables)
            for sqlite_table, pg_table, _, _ in reversed(selected_tables):
                if sqlite_table in present_tables:
                    pg_conn.execute(f"DELETE FROM {pg_table}")

        for sqlite_table, pg_table, has_serial, pk_col in selected_tables:
            progress.current_table = pg_table
            progress.current_row = 0

            # Check if SQLite table exists
            if sqlite_table not in present_tables:
                logger.info(f"Skipping {sqlite_table} (not found in SQLite)")
                progress.tables_done += 1
                results[pg_table] = {"sqlite_count": 0, "pg_count": 0, "status": "skipped"}
                _report()
                continue

            sqlite_rows = _migration_rows(sqlite_conn, sqlite_table)
            sqlite_count = len(sqlite_rows)
            progress.total_rows = sqlite_count
            _report()

            if dry_run:
                pg_count = _count_pg_rows(pg_conn, pg_table)
                results[pg_table] = {
                    "sqlite_count": sqlite_count,
                    "pg_count": pg_count,
                    "status": "dry_run",
                }
                progress.tables_done += 1
                _report()
                continue

            # Get PG column names for this table
            pg_columns = set(_get_pg_columns(pg_conn, pg_table))

            # Insert rows
            for i, row in enumerate(sqlite_rows):
                row_dict = _convert_row(dict(row), sqlite_table, pg_columns)
                if not row_dict:
                    continue

                cols = list(row_dict.keys())
                placeholders = ", ".join(["%s"] * len(cols))
                col_names = ", ".join(cols)
                values = tuple(row_dict[c] for c in cols)

                pg_conn.execute(
                    f"INSERT INTO {pg_table} ({col_names}) VALUES ({placeholders})",
                    values,
                )

                progress.current_row = i + 1
                if (i + 1) % 100 == 0:
                    _report()

            # Reset sequence for SERIAL tables
            if has_serial:
                _reset_sequence(pg_conn, pg_table, pk_col)

            pg_count = _count_pg_rows(pg_conn, pg_table)
            results[pg_table] = {
                "sqlite_count": sqlite_count,
                "pg_count": pg_count,
                "status": "ok" if pg_count == sqlite_count else "count_mismatch",
            }
            progress.tables_done += 1
            _report()

        # Phase 5: Verify
        _report("verifying")
        mismatches = []
        for pg_table, info in results.items():
            if info["status"] in ("skipped", "dry_run"):
                continue
            if info["sqlite_count"] != info["pg_count"]:
                mismatches.append(f"{pg_table}: SQLite={info['sqlite_count']}, PG={info['pg_count']}")

        # Spot-check: sample rows from each table
        spot_check_failures = []
        if not dry_run:
            for sqlite_table, pg_table, _, pk_col in selected_tables:
                if results.get(pg_table, {}).get("status") in ("skipped", "dry_run"):
                    continue

                pg_columns = set(_get_pg_columns(pg_conn, pg_table))
                sqlite_cols = _get_sqlite_columns(sqlite_conn, sqlite_table)
                # Only compare columns that exist in both
                common_cols = [c for c in sqlite_cols if c in pg_columns]
                if not common_cols:
                    continue

                col_list = ", ".join(common_cols)
                sqlite_rows = _migration_rows(sqlite_conn, sqlite_table)

                if not sqlite_rows:
                    continue

                sample_size = min(100, len(sqlite_rows))
                sample = random.sample(sqlite_rows, sample_size)

                bool_cols = BOOL_COLUMNS.get(sqlite_table, set())

                for srow in sample:
                    srow_dict = dict(srow)
                    pk_val = srow_dict[pk_col]

                    pg_cur = pg_conn.execute(
                        f"SELECT {col_list} FROM {pg_table} WHERE {pk_col} = %s",
                        (pk_val,),
                    )
                    pg_row = pg_cur.fetchone()
                    if pg_row is None:
                        spot_check_failures.append(f"{pg_table}: PK {pk_val} missing in PG")
                        continue

                    if hasattr(pg_row, "keys"):
                        pg_dict = dict(pg_row)
                    else:
                        pg_dict = dict(zip(common_cols, pg_row, strict=False))
                    for col in common_cols:
                        s_val = srow_dict[col]
                        p_val = pg_dict[col]
                        # Normalize booleans
                        if col in bool_cols:
                            s_val = bool(s_val) if s_val is not None else None
                        if not _migration_values_equal(s_val, p_val):
                            spot_check_failures.append(f"{pg_table}.{col} PK={pk_val}: SQLite={s_val!r}, PG={p_val!r}")

        if mismatches:
            _report("failed")
            raise VerificationError(f"Row count mismatches: {'; '.join(mismatches)}")

        if spot_check_failures:
            _report("failed")
            raise VerificationError(f"Spot-check found {len(spot_check_failures)} value mismatches")

        if not dry_run:
            if migration_id:
                pg_conn.execute(
                    "INSERT INTO shared_config (key, value) VALUES (%s, 'complete')",
                    (f"profile_migration:{migration_id}",),
                )
            _report("committing")
            commit_started = True
            pg_conn.commit()  # Publish the replacement only after verification.

        _report("done")

        return {
            "status": "success",
            "backup_path": backup_path,
            "tables": results,
            "total_tables": len(results),
            "spot_check_failures": spot_check_failures,
        }

    except VerificationError:
        if pg_conn is not None:
            pg_conn.rollback()
        raise
    except Exception as e:
        known_rollback = isinstance(
            e, (psycopg.errors.SerializationFailure, psycopg.errors.DeadlockDetected, psycopg.IntegrityError)
        )
        if pg_conn is not None:
            try:
                pg_conn.rollback()
            except psycopg.Error:
                pass  # Preserve the original commit-outcome evidence.
        progress.phase = "failed"
        if progress_callback:
            progress_callback(progress)
        raise MigrationError(f"Migration failed: {e}", outcome_unknown=commit_started and not known_rollback) from e
    finally:
        sqlite_conn.close()
        if pg_conn is not None:
            pg_conn.close()


def check_migration_needed(sqlite_path: str) -> dict:
    """Check if a local SQLite database exists and has data worth migrating.

    Returns a dict with:
        - exists: bool
        - tables: dict of table -> row count
        - total_rows: int
    """
    if not os.path.isfile(sqlite_path):
        return {"exists": False, "tables": {}, "total_rows": 0}

    conn = sqlite3.connect(sqlite_path)
    tables = {}
    total = 0
    try:
        for sqlite_table, pg_table, _, _ in MIGRATION_TABLES:
            check = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
                (sqlite_table,),
            ).fetchone()
            if check:
                count = conn.execute(f"SELECT COUNT(*) FROM {sqlite_table}").fetchone()[0]
                tables[pg_table] = count
                total += count
    finally:
        conn.close()

    return {"exists": True, "tables": tables, "total_rows": total}


def validate_pg_connection(connection_string: str) -> dict:
    """Test PostgreSQL connection and check schema readiness.

    Returns a dict with:
        - connected: bool
        - schema_ready: bool (migrations applied)
        - version: str (PG version)
        - error: str (if connection failed)
    """
    try:
        import psycopg
    except ImportError:
        return {
            "connected": False,
            "schema_ready": False,
            "version": "",
            "error": "psycopg 3 not installed",
        }

    try:
        conn = psycopg.connect(connection_string)
        try:
            # Check PG version
            cur = conn.execute("SELECT version()")
            version = cur.fetchone()[0]

            migrations_dir = os.path.join(os.path.dirname(__file__), "migrations")
            app_version = 0
            if os.path.isdir(migrations_dir):
                for name in os.listdir(migrations_dir):
                    if not name.endswith(".sql"):
                        continue
                    prefix = name.split("_", 1)[0]
                    if prefix.isdigit():
                        app_version = max(app_version, int(prefix))

            # Check if schema_migrations table exists and is current
            cur = conn.execute(
                "SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_name = 'schema_migrations')"
            )
            has_schema = cur.fetchone()[0]
            db_version = 0
            if has_schema:
                cur = conn.execute("SELECT COALESCE(MAX(version), 0) FROM schema_migrations")
                db_version = cur.fetchone()[0] or 0
            schema_ready = has_schema and db_version >= app_version

            return {
                "connected": True,
                "schema_ready": schema_ready,
                "version": version,
                "db_version": db_version,
                "app_version": app_version,
                "error": "",
            }
        finally:
            conn.close()
    except Exception as e:
        return {
            "connected": False,
            "schema_ready": False,
            "version": "",
            "error": str(e),
        }
