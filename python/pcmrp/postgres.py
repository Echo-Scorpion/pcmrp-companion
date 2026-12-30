"""PostgreSQL connection manager, migration runner, and DatabaseBackend.

Provides:
    ``PostgresManager``  – connection pool + migration runner (E10-S1).
    ``PostgresBackend``  – full ``DatabaseBackend`` implementation that mirrors
                           every public method on ``LocalDB`` so the IPC layer
                           can swap backends transparently (E10-S2).

Connection pool sizing:
    min_size=1, max_size=3 per process.
    With 3 user processes: 9 pool connections + 3 LISTEN threads + headroom.
    Server should have max_connections >= 30.

Isolation level: READ COMMITTED (PostgreSQL default).
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from contextlib import ExitStack, contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

import psycopg
from psycopg import sql
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from pcmrp.models import canonical_sub_assembly_name
from pcmrp.part_type_order import ranked_types, verify_positions

log = logging.getLogger(__name__)

_MIGRATIONS_DIR = Path(__file__).parent / "migrations"


def _strip_retired_override_fields(row: dict[str, Any]) -> dict[str, Any]:
    """Hide no-longer-supported override fields from callers."""
    return {k: v for k, v in row.items() if k != "force_work_order"}


# Threshold for logging long-held connections (seconds).
_CONN_HOLD_WARN_SECS = 60


class PostgresManager:
    """Manages a PostgreSQL connection pool and schema migrations."""

    def __init__(self, conninfo: str, *, auto_migrate: bool = True):
        """Initialise the pool and optionally run pending migrations.

        Parameters
        ----------
        conninfo:
            PostgreSQL connection string, e.g.
            ``host=192.0.2.42 port=5432 dbname=pcmrp user=pcmrp password=secret``
            or a ``postgresql://`` URI.
        auto_migrate:
            If *True* (default), pending SQL migrations are applied on startup.
        """
        self._conninfo = conninfo

        self._pool = ConnectionPool(
            conninfo=conninfo,
            min_size=1,
            max_size=3,
            kwargs={"row_factory": dict_row},
            max_idle=300,  # 5 min idle timeout
            timeout=10,  # 10 s acquisition timeout
            open=True,
        )
        log.info("PostgreSQL pool opened")

        try:
            if auto_migrate:
                self.run_migrations()
        except BaseException:
            self._pool.close()
            raise

    # ------------------------------------------------------------------
    # Pool access
    # ------------------------------------------------------------------

    @contextmanager
    def connection(self):
        """Return a context-managed connection from the pool.

        Usage::

            with pg.connection() as conn:
                conn.execute("SELECT 1")

        On pool exhaustion or connection failure, retries with exponential
        backoff (100ms, 500ms, 2s, 5s) per E10-S5.
        """
        from pcmrp.write_queue import _BACKOFF_DELAYS

        for attempt in range(len(_BACKOFF_DELAYS) + 1):
            stack = ExitStack()
            try:
                conn = stack.enter_context(self._pool.connection())
            except (psycopg.OperationalError, psycopg.InterfaceError) as exc:
                stack.close()
                if attempt == len(_BACKOFF_DELAYS):
                    raise
                delay = _BACKOFF_DELAYS[attempt]
                log.warning(
                    "Connection attempt %d/%d failed (retry in %.1fs): %s",
                    attempt + 1,
                    len(_BACKOFF_DELAYS),
                    delay,
                    exc,
                )
                time.sleep(delay)
                continue
            # Retry acquisition only. A body/commit error may have an unknown
            # write outcome and must never replay the caller's transaction.
            with stack:
                yield conn
            return

    def close(self):
        """Shut down the connection pool."""
        self._pool.close()
        log.info("PostgreSQL pool closed")

    # ------------------------------------------------------------------
    # Migration runner
    # ------------------------------------------------------------------

    def run_migrations(self):
        """Apply any pending SQL migrations from the ``migrations/`` directory.

        Each file must be named ``NNN_description.sql`` where *NNN* is a
        unique integer version.  The ``schema_migrations`` table is created
        automatically if it does not exist.

        Idempotent: already-applied versions are skipped.
        """
        migration_files = sorted(f for f in _MIGRATIONS_DIR.iterdir() if f.suffix == ".sql" and f.name != "__init__.py")
        if not migration_files:
            return

        with self._pool.connection() as conn:
            # Ensure the tracking table exists
            conn.execute("""
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version     INTEGER PRIMARY KEY,
                    name        TEXT NOT NULL,
                    applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            conn.commit()

            applied = {row["version"] for row in conn.execute("SELECT version FROM schema_migrations").fetchall()}

            for path in migration_files:
                match = re.match(r"^(\d+)", path.name)
                if not match:
                    continue
                version = int(match.group(1))
                if version in applied:
                    continue

                log.info("Applying migration %03d: %s", version, path.name)
                sql = path.read_text(encoding="utf-8")
                conn.execute(sql)
                conn.execute(
                    "INSERT INTO schema_migrations (version, name) VALUES (%s, %s)",
                    (version, path.stem),
                )
                conn.commit()
                log.info("Migration %03d applied", version)

    # ------------------------------------------------------------------
    # LISTEN helper
    # ------------------------------------------------------------------

    def listen(self, *channels: str):
        """Return a dedicated (non-pooled) connection set to LISTEN.

        The caller owns this connection and must close it when done.  Use
        ``conn.notifies()`` to iterate over incoming notifications::

            conn = pg.listen("schedule_orders_changed", "overrides_changed")
            for notify in conn.notifies():
                print(notify.channel, notify.payload)
        """
        conn = psycopg.connect(self._conninfo, autocommit=True, row_factory=dict_row, connect_timeout=3)
        for ch in channels:
            conn.execute(sql.SQL("LISTEN {}").format(sql.Identifier(ch)))
        return conn

    # ------------------------------------------------------------------
    # Convenience: conninfo from environment
    # ------------------------------------------------------------------

    @classmethod
    def from_env(cls, *, auto_migrate: bool = True) -> PostgresManager:
        """Create a manager from the ``PCMRP_PG_CONNINFO`` env variable.

        Falls back to ``PCMRP_PG_*`` individual vars:
            PCMRP_PG_HOST, PCMRP_PG_PORT, PCMRP_PG_DBNAME,
            PCMRP_PG_USER, PCMRP_PG_PASSWORD
        """
        conninfo = os.environ.get("PCMRP_PG_CONNINFO")
        if conninfo:
            return cls(conninfo, auto_migrate=auto_migrate)

        parts = []
        for key, default in [
            ("PCMRP_PG_HOST", "localhost"),
            ("PCMRP_PG_PORT", "5432"),
            ("PCMRP_PG_DBNAME", "pcmrp"),
            ("PCMRP_PG_USER", "pcmrp"),
        ]:
            val = os.environ.get(key, default)
            parts.append(f"{key.replace('PCMRP_PG_', '').lower()}={val}")

        password = os.environ.get("PCMRP_PG_PASSWORD", "")
        if password:
            parts.append(f"password={password}")

        return cls(" ".join(parts), auto_migrate=auto_migrate)


# ======================================================================
# PostgresBackend — DatabaseBackend implementation (E10-S2)


class PostgresBackend:
    """Full ``DatabaseBackend`` implementation backed by PostgreSQL.

    Mirrors every public method on ``LocalDB`` so that ``main.py`` can use
    either backend via ``self.db``.  SQL uses ``%s`` placeholders (psycopg 3).

    The ``db_path`` attribute is set to ``":postgresql:"`` for code that
    checks it (e.g. ``BookAssembler``).
    """

    db_path: str = ":postgresql:"

    def __init__(self, conninfo: str, *, auto_migrate: bool = True):
        self._mgr = PostgresManager(conninfo, auto_migrate=auto_migrate)
        # Track checkout times per thread for the >60 s warning.
        self._checkout_times: dict[int, float] = {}
        self._lock = threading.Lock()

    # ------------------------------------------------------------------
    # DatabaseBackend protocol
    # ------------------------------------------------------------------

    def execute(self, sql: str, params: tuple = ()) -> list[dict]:
        # Translate SQLite-style ? placeholders to PostgreSQL %s
        sql = sql.replace("?", "%s")
        with self._mgr.connection() as conn:
            cur = conn.execute(sql, params)
            # Use the result metadata even for writes and commented statements.
            rows = cur.fetchall() if cur.description is not None else []
            conn.commit()
            return [dict(r) for r in rows]

    def capture_planning_inputs(self):
        """Return inputs from one repeatable read without retaining pool resources."""
        from pcmrp.planning_inputs import read_planning_inputs

        with self._mgr.connection() as conn:
            with conn.transaction():
                conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                return read_planning_inputs(lambda query: [dict(row) for row in conn.execute(query).fetchall()])

    # ------------------------------------------------------------------
    # Underlying pool access (for PostgresManager features)
    # ------------------------------------------------------------------

    @property
    def manager(self) -> PostgresManager:
        return self._mgr

    def close(self):
        self._mgr.close()

    # ------------------------------------------------------------------
    # Override CRUD (mirrors LocalDB)
    # ------------------------------------------------------------------

    def set_override(self, part_number: str, **fields):
        pn = part_number.upper()
        version = fields.pop("version", None)
        existing = self._get_override_row(pn)
        merged = dict(existing) if existing else {}
        old_type = merged.get("ticket_type")

        if isinstance(fields.get("ticket_type"), str):
            fields["ticket_type"] = canonical_sub_assembly_name(fields["ticket_type"])
        _ALLOWED = {
            "ticket_type",
            "has_print",
            "print_file",
            "locate",
            "notes",
            "is_raw_material",
        }
        merged.update({k: v for k, v in fields.items() if k in _ALLOWED})
        new_type = merged.get("ticket_type")
        user_id = fields.get("user_id")

        now = datetime.now().isoformat()

        with self._mgr.connection() as conn:
            if existing and version is not None:
                # Optimistic locking: update only if version matches (E12-S1)
                row = conn.execute(
                    """UPDATE overrides SET
                           ticket_type = %s, has_print = %s, print_file = %s,
                           locate = %s, notes = %s, is_raw_material = %s,
                           updated_at = %s, version = version + 1
                       WHERE part_number = %s AND version = %s
                       RETURNING version""",
                    (
                        new_type,
                        merged.get("has_print"),
                        merged.get("print_file"),
                        merged.get("locate"),
                        merged.get("notes"),
                        merged.get("is_raw_material"),
                        now,
                        pn,
                        version,
                    ),
                ).fetchone()
                if not row:
                    current = conn.execute(
                        "SELECT o.version, o.updated_by, u.display_name "
                        "FROM overrides o LEFT JOIN users u ON o.updated_by = u.id "
                        "WHERE o.part_number = %s",
                        (pn,),
                    ).fetchone()
                    conn.commit()
                    return {
                        "conflict": True,
                        "table": "overrides",
                        "row_id": pn,
                        "expected_version": version,
                        "current_version": current["version"] if current else None,
                        "updated_by": current["display_name"] if current else None,
                        "updated_at": None,
                    }
            else:
                # No version check -- upsert as before
                conn.execute(
                    """INSERT INTO overrides
                           (part_number, ticket_type, has_print, print_file, locate, notes, is_raw_material, updated_at, version)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 1)
                       ON CONFLICT (part_number) DO UPDATE SET
                           ticket_type = EXCLUDED.ticket_type,
                           has_print = EXCLUDED.has_print,
                           print_file = EXCLUDED.print_file,
                           locate = EXCLUDED.locate,
                           notes = EXCLUDED.notes,
                           is_raw_material = EXCLUDED.is_raw_material,
                           updated_at = EXCLUDED.updated_at,
                           version = overrides.version + 1""",
                    (
                        pn,
                        new_type,
                        merged.get("has_print"),
                        merged.get("print_file"),
                        merged.get("locate"),
                        merged.get("notes"),
                        merged.get("is_raw_material"),
                        now,
                    ),
                )

            if "ticket_type" in fields and new_type != old_type:
                if user_id:
                    conn.execute(
                        "INSERT INTO override_history (part_number, old_type, new_type, updated_by) "
                        "VALUES (%s, %s, %s, %s)",
                        (pn, old_type, new_type, user_id),
                    )
                else:
                    conn.execute(
                        "INSERT INTO override_history (part_number, old_type, new_type) VALUES (%s, %s, %s)",
                        (pn, old_type, new_type),
                    )
            conn.commit()
        return {"ok": True}

    def _get_override_row(self, part_number: str) -> dict | None:
        with self._mgr.connection() as conn:
            row = conn.execute("SELECT * FROM overrides WHERE part_number = %s", (part_number.upper(),)).fetchone()
            return dict(row) if row else None

    def list_overrides(self) -> list[dict]:
        with self._mgr.connection() as conn:
            rows = conn.execute("SELECT * FROM overrides ORDER BY part_number").fetchall()
            return [_strip_retired_override_fields(dict(r)) for r in rows]

    # --- Override History ---

    def get_override_history(self, part_number: str, limit: int = 10) -> list[dict]:
        with self._mgr.connection() as conn:
            rows = conn.execute(
                "SELECT * FROM override_history WHERE part_number = %s ORDER BY timestamp DESC LIMIT %s",
                (part_number.upper(), limit),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_override_history_all(self, part_number: str) -> list[dict]:
        with self._mgr.connection() as conn:
            rows = conn.execute(
                "SELECT * FROM override_history WHERE part_number = %s ORDER BY timestamp DESC",
                (part_number.upper(),),
            ).fetchall()
            return [dict(r) for r in rows]

    # --- Config ---

    def set_config(self, key: str, value: str):
        with self._mgr.connection() as conn:
            conn.execute(
                "INSERT INTO shared_config (key, value) VALUES (%s, %s) "
                "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                (key, value),
            )
            conn.commit()

    def get_config(self, key: str, default: str | None = None) -> str | None:
        with self._mgr.connection() as conn:
            row = conn.execute("SELECT value FROM shared_config WHERE key = %s", (key,)).fetchone()
            return row["value"] if row else default

    # --- Part Type Registry ---

    def list_part_types(self) -> list[dict]:
        with self._mgr.connection() as conn:
            rows = conn.execute("SELECT * FROM part_types ORDER BY sort_order, name").fetchall()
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
        with self._mgr.connection() as conn:
            conn.execute(
                """INSERT INTO part_types
                   (name, color, description, sort_order, is_work_order, is_builtin,
                    show_in_production_orders, show_in_shipout, default_lead_time_days)
                   VALUES (%s, %s, %s, %s, %s, FALSE, %s, %s, %s)""",
                (
                    canonical_sub_assembly_name(name),
                    color,
                    description,
                    sort_order,
                    is_work_order,
                    show_in_production_orders,
                    show_in_shipout,
                    default_lead_time_days,
                ),
            )
            conn.commit()

    def reorder_part_types(self, expected: list[str], ordered: list[str]) -> None:
        """Keep inserts, removals and other moves outside the compare-and-write step."""
        with self._mgr.connection() as conn, conn.transaction():
            conn.execute("LOCK TABLE part_types IN SHARE ROW EXCLUSIVE MODE NOWAIT")
            current = [
                row["name"] for row in conn.execute("SELECT name FROM part_types ORDER BY sort_order, name").fetchall()
            ]
            positions = ranked_types(current, expected, ordered)
            with conn.cursor() as cursor:
                cursor.executemany("UPDATE part_types SET sort_order = %s WHERE name = %s", positions)
            saved = conn.execute("SELECT sort_order, name FROM part_types ORDER BY sort_order, name")
            verify_positions([(row["sort_order"], row["name"]) for row in saved.fetchall()], positions)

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
        set_parts = []
        values = []
        for k, v in updates.items():
            set_parts.append(f"{k} = %s")
            values.append(v)
        values.append(name)
        with self._mgr.connection() as conn:
            conn.execute(
                f"UPDATE part_types SET {', '.join(set_parts)} WHERE name = %s",
                tuple(values),
            )
            if new_name and new_name != name:
                conn.execute(
                    "UPDATE overrides SET ticket_type = %s WHERE ticket_type = %s",
                    (new_name, name),
                )
            conn.commit()

    def delete_part_type(self, name: str):
        with self._mgr.connection() as conn:
            conn.execute("DELETE FROM part_types WHERE name = %s", (name,))
            conn.commit()

    # --- Job Queue ---

    RETRY_DELAYS = [30, 120, 600]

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
        with self._mgr.connection() as conn:
            row = conn.execute(
                """INSERT INTO jobs
                   (type, priority, data, max_retries, idempotency_key, parent_job_id)
                   VALUES (%s, %s, %s, %s, %s, %s)
                   ON CONFLICT DO NOTHING RETURNING id""",
                (
                    job_type,
                    priority,
                    json.dumps(data),
                    max_retries,
                    idempotency_key,
                    parent_job_id,
                ),
            ).fetchone()
            if row is None and idempotency_key:
                row = conn.execute(
                    "SELECT id FROM jobs WHERE idempotency_key = %s",
                    (idempotency_key,),
                ).fetchone()
            if row is None:
                raise RuntimeError("Unable to create durable job")
            job_id = row["id"]
            existing_transition = conn.execute(
                "SELECT 1 FROM job_transitions WHERE job_id = %s LIMIT 1",
                (job_id,),
            ).fetchone()
            if not existing_transition:
                conn.execute(
                    "INSERT INTO job_transitions (job_id, to_state) VALUES (%s, 'pending')",
                    (job_id,),
                )
            conn.commit()
            return job_id

    def get_job(self, job_id: int) -> dict | None:
        with self._mgr.connection() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = %s", (job_id,)).fetchone()
            return dict(row) if row else None

    def get_job_by_idempotency_key(self, idempotency_key: str) -> dict | None:
        with self._mgr.connection() as conn:
            row = conn.execute(
                "SELECT * FROM jobs WHERE idempotency_key = %s",
                (idempotency_key,),
            ).fetchone()
            return dict(row) if row else None

    def get_child_jobs(self, parent_job_id: int) -> list[dict]:
        with self._mgr.connection() as conn:
            rows = conn.execute(
                "SELECT * FROM jobs WHERE parent_job_id = %s ORDER BY id",
                (parent_job_id,),
            ).fetchall()
            return [dict(row) for row in rows]

    def get_job_transitions(self, job_id: int) -> list[dict]:
        with self._mgr.connection() as conn:
            rows = conn.execute(
                "SELECT * FROM job_transitions WHERE job_id = %s ORDER BY id",
                (job_id,),
            ).fetchall()
            return [dict(row) for row in rows]

    def start_job(self, job_id: int) -> dict | None:
        with self._mgr.connection() as conn:
            row = conn.execute(
                """UPDATE jobs SET status = 'running', started_at = NOW(), updated_at = NOW()
                   WHERE id = %s AND status = 'pending' RETURNING *""",
                (job_id,),
            ).fetchone()
            if not row:
                conn.commit()
                return None
            conn.execute(
                """INSERT INTO job_transitions (job_id, from_state, to_state)
                   VALUES (%s, 'pending', 'running')""",
                (job_id,),
            )
            conn.commit()
            return dict(row)

    def claim_next_job(self, job_type: str) -> dict | None:
        with self._mgr.connection() as conn:
            row = conn.execute(
                """SELECT candidate.* FROM jobs AS candidate
                   WHERE candidate.status = 'pending' AND candidate.type = %s
                     AND (
                       candidate.type <> 'print_document'
                       OR candidate.parent_job_id IS NULL
                       OR EXISTS (
                         SELECT 1 FROM jobs AS delivery
                         WHERE delivery.id = candidate.parent_job_id
                           AND (
                             delivery.type <> 'production_document_delivery'
                             OR delivery.status = 'completed'
                             OR EXISTS (
                               SELECT 1 FROM jobs AS original
                               WHERE original.id = NULLIF(candidate.data ->> 'reprint_of', '')::BIGINT
                                 AND original.parent_job_id = delivery.id
                                 AND original.type = candidate.type
                                 AND (
                                   (original.status = 'completed' AND
                                    candidate.data ->> 'reprint_reason' = 'operator_requested_copy')
                                   OR (original.status = 'failed' AND
                                       original.result ->> 'submission_state' = 'unknown' AND
                                       original.result ->> 'retry_safe' = 'false' AND
                                       candidate.data ->> 'reprint_reason' =
                                         'operator_confirmed_after_queue_check')
                                 )
                             )
                           )
                       )
                     )
                     AND (
                       candidate.parent_job_id IS NULL
                       OR COALESCE(candidate.data ->> 'document_type', '')
                          <> 'full_production_book'
                       OR NOT EXISTS (
                         SELECT 1 FROM jobs AS predecessor
                         WHERE predecessor.parent_job_id = candidate.parent_job_id
                           AND predecessor.type = candidate.type
                           AND NULLIF(predecessor.data ->> 'sequence', '')::INTEGER
                               < NULLIF(candidate.data ->> 'sequence', '')::INTEGER
                           AND NOT EXISTS (
                             SELECT 1 FROM jobs AS completed_attempt
                             WHERE completed_attempt.parent_job_id = candidate.parent_job_id
                               AND completed_attempt.type = candidate.type
                               AND completed_attempt.status = 'completed'
                               AND NULLIF(completed_attempt.data ->> 'sequence', '')::INTEGER
                                   = NULLIF(predecessor.data ->> 'sequence', '')::INTEGER
                           )
                       )
                     )
                   ORDER BY candidate.priority DESC, candidate.created_at ASC,
                            candidate.id ASC
                   LIMIT 1 FOR UPDATE OF candidate SKIP LOCKED""",
                (job_type,),
            ).fetchone()
            if not row:
                conn.commit()
                return None
            conn.execute(
                "UPDATE jobs SET status = 'running', started_at = NOW(), updated_at = NOW() WHERE id = %s",
                (row["id"],),
            )
            conn.execute(
                "INSERT INTO job_transitions (job_id, from_state, to_state) VALUES (%s, 'pending', 'running')",
                (row["id"],),
            )
            conn.commit()
            return dict(row)

    def complete_job(self, job_id: int, result: dict | None = None):
        with self._mgr.connection() as conn:
            current = conn.execute("SELECT status FROM jobs WHERE id = %s", (job_id,)).fetchone()
            previous = current["status"] if current else "running"
            conn.execute(
                "UPDATE jobs SET status = 'completed', result = %s, "
                "completed_at = NOW(), updated_at = NOW() WHERE id = %s",
                (json.dumps(result) if result else None, job_id),
            )
            conn.execute(
                "INSERT INTO job_transitions (job_id, from_state, to_state) VALUES (%s, %s, 'completed')",
                (job_id, previous),
            )
            conn.commit()

    def fail_job(self, job_id: int, error: str, details: dict | None = None):
        with self._mgr.connection() as conn:
            current = conn.execute("SELECT status FROM jobs WHERE id = %s", (job_id,)).fetchone()
            previous = current["status"] if current else "running"
            result = {"error": error, **(details or {})}
            conn.execute(
                "UPDATE jobs SET status = 'failed', result = %s, updated_at = NOW() WHERE id = %s",
                (json.dumps(result), job_id),
            )
            conn.execute(
                "INSERT INTO job_transitions (job_id, from_state, to_state, metadata) VALUES (%s, %s, 'failed', %s)",
                (job_id, previous, json.dumps(result)),
            )
            conn.commit()

    def requeue_job(self, job_id: int):
        with self._mgr.connection() as conn:
            conn.execute(
                "UPDATE jobs SET status = 'pending', retry_count = retry_count + 1, updated_at = NOW() WHERE id = %s",
                (job_id,),
            )
            conn.commit()

    def retry_job(self, job_id: int, *, requested_by: str = "system") -> dict | None:
        with self._mgr.connection() as conn:
            row = conn.execute(
                """UPDATE jobs SET status = 'pending', retry_count = retry_count + 1,
                   result = NULL, updated_at = NOW()
                   WHERE id = %s AND status = 'failed' RETURNING *""",
                (job_id,),
            ).fetchone()
            if not row:
                conn.commit()
                return None
            conn.execute(
                """INSERT INTO job_transitions (job_id, from_state, to_state, metadata)
                   VALUES (%s, 'failed', 'pending', %s)""",
                (job_id, json.dumps({"requested_by": requested_by, "reason": "manual_retry"})),
            )
            conn.commit()
            return dict(row)

    def cancel_job(self, job_id: int, *, requested_by: str = "system") -> dict | None:
        with self._mgr.connection() as conn:
            row = conn.execute(
                """UPDATE jobs SET status = 'cancelled', updated_at = NOW()
                   WHERE id = %s AND status = 'pending' RETURNING *""",
                (job_id,),
            ).fetchone()
            if not row:
                conn.commit()
                return None
            conn.execute(
                """INSERT INTO job_transitions (job_id, from_state, to_state, metadata)
                   VALUES (%s, 'pending', 'cancelled', %s)""",
                (job_id, json.dumps({"requested_by": requested_by})),
            )
            conn.commit()
            return dict(row)

    def create_cancelled_book_reprint(self, job_id: int, data: dict, *, idempotency_key: str) -> dict | None:
        """Serialize continuations on the parent, including concurrent cancellation."""
        with self._mgr.connection() as conn:
            original = conn.execute(
                """SELECT child.* FROM jobs child JOIN jobs parent ON parent.id = child.parent_job_id
                   WHERE child.id = %s AND child.type = 'print_document' AND child.status = 'cancelled'
                     AND parent.type = 'production_document_delivery' AND parent.status = 'completed'
                     AND parent.data ->> 'document_type' = 'full_production_book'
                     AND parent.data ->> 'delivery_mode' = 'print' FOR UPDATE OF parent""",
                (job_id,),
            ).fetchone()
            result = None
            if original:
                existing = conn.execute(
                    """SELECT * FROM jobs WHERE idempotency_key = %s OR
                       (parent_job_id = %s AND type = 'print_document' AND
                        (data ->> 'supersedes_job_id')::BIGINT = %s) ORDER BY id LIMIT 1""",
                    (idempotency_key, original["parent_job_id"], job_id),
                ).fetchone()
                if existing:
                    result = {**dict(existing), "replayed": True}
                else:
                    created = conn.execute(
                        """INSERT INTO jobs (type, priority, data, max_retries, idempotency_key, parent_job_id)
                           VALUES ('print_document', %s, %s, %s, %s, %s)
                           ON CONFLICT DO NOTHING RETURNING *""",
                        (
                            original["priority"],
                            json.dumps(data),
                            original["max_retries"],
                            idempotency_key,
                            original["parent_job_id"],
                        ),
                    ).fetchone()
                    if created:
                        conn.execute(
                            "INSERT INTO job_transitions (job_id, to_state) VALUES (%s, 'pending')",
                            (created["id"],),
                        )
                        result = {**dict(created), "replayed": False}
                    else:
                        existing = conn.execute(
                            "SELECT * FROM jobs WHERE idempotency_key = %s",
                            (idempotency_key,),
                        ).fetchone()
                        result = {**dict(existing), "replayed": True}
            conn.commit()
            return result

    def cancel_book_print_jobs(self, delivery_id: int, *, requested_by: str) -> bool:
        """Lock the delivery against new continuations and cancel pending claims only."""
        with self._mgr.connection() as conn:
            parent = conn.execute(
                """SELECT id FROM jobs WHERE id = %s AND type = 'production_document_delivery'
                   AND status = 'completed' AND data ->> 'document_type' = 'full_production_book'
                   AND data ->> 'delivery_mode' = 'print' FOR UPDATE""",
                (delivery_id,),
            ).fetchone()
            if parent:
                rows = conn.execute(
                    """UPDATE jobs SET status = 'cancelled', updated_at = NOW()
                       WHERE parent_job_id = %s AND type = 'print_document' AND status = 'pending'
                       RETURNING id""",
                    (delivery_id,),
                ).fetchall()
                metadata = json.dumps({"requested_by": requested_by, "reason": "cancel_book_remaining"})
                for row in rows:
                    conn.execute(
                        """INSERT INTO job_transitions (job_id, from_state, to_state, metadata)
                           VALUES (%s, 'pending', 'cancelled', %s)""",
                        (row["id"], metadata),
                    )
            conn.commit()
            return parent is not None

    def recover_stale_print_jobs(self) -> dict[str, int]:
        """An interrupted print has no proof of non-submission, even for legacy jobs."""
        needs_attention = 0
        with self._mgr.connection() as conn:
            rows = conn.execute(
                """SELECT * FROM jobs WHERE status = 'running'
                   AND type = 'print_document'
                   AND updated_at < NOW() - INTERVAL '5 minutes'
                   FOR UPDATE"""
            ).fetchall()
            for row in rows:
                result = {
                    "error": "Interrupted spool submission has no confirmed final receipt; check the printer queue.",
                    "submission_state": "unknown",
                    "retry_safe": False,
                }
                conn.execute(
                    """UPDATE jobs SET status = 'failed', result = %s,
                       updated_at = NOW() WHERE id = %s""",
                    (json.dumps(result), row["id"]),
                )
                conn.execute(
                    """INSERT INTO job_transitions
                       (job_id, from_state, to_state, metadata)
                       VALUES (%s, 'running', 'failed', %s)""",
                    (row["id"], json.dumps(result)),
                )
                needs_attention += 1
            conn.commit()
        return {"recovered": 0, "needs_attention": needs_attention}

    def list_jobs(self, job_type: str | None = None, status: str | None = None, limit: int = 50) -> list[dict]:
        query = "SELECT * FROM jobs WHERE TRUE"
        params: list = []
        if job_type:
            query += " AND type = %s"
            params.append(job_type)
        if status:
            query += " AND status = %s"
            params.append(status)
        query += " ORDER BY created_at DESC, id DESC LIMIT %s"
        params.append(limit)
        with self._mgr.connection() as conn:
            rows = conn.execute(query, tuple(params)).fetchall()
            return [dict(r) for r in rows]

    # --- Aerial Tracking ---

    def stage_inventory_observation(self, batch):
        from pcmrp.inventory_observations import stage_observation

        with self._mgr.connection() as conn, conn.transaction():
            conn.execute("SET LOCAL synchronous_commit = on")
            stage_observation(conn, batch, postgres=True)

    def finish_inventory_observation(self, batch_id, *, published):
        from pcmrp.inventory_observations import finish_observation

        with self._mgr.connection() as conn, conn.transaction():
            conn.execute("SET LOCAL synchronous_commit = on")
            finish_observation(conn, batch_id, published=published, postgres=True)

    def pending_inventory_observations(self, origin_id):
        from pcmrp.inventory_observations import pending_observations

        with self._mgr.connection() as conn:
            return pending_observations(conn, origin_id, postgres=True)

    def get_inventory_observation(self, batch_id):
        with self._mgr.connection() as conn:
            row = conn.execute("SELECT * FROM inventory_observation_batches WHERE batch_id=%s", (batch_id,)).fetchone()
            return dict(row) if row else None

    def acknowledge_inventory_observations(self, origin_id, replica_id):
        from pcmrp.inventory_observations import acknowledge_observations

        with self._mgr.connection() as conn, conn.transaction():
            conn.execute("SET LOCAL synchronous_commit = on")
            acknowledge_observations(conn, origin_id, replica_id, postgres=True)

    def record_inventory_changes_batch(self, changes: list[tuple]):
        with self._mgr.connection() as conn:
            for ch in changes:
                conn.execute(
                    "INSERT INTO inventory_changes (part_number, field, old_value, new_value, delta, snapshot_time) "
                    "VALUES (%s, %s, %s, %s, %s, %s)",
                    ch,
                )
            conn.commit()

    def get_inventory_history(self, part_number: str, limit: int = 200) -> list[dict]:
        with self._mgr.connection() as conn:
            rows = conn.execute(
                "SELECT * FROM inventory_changes WHERE part_number = %s ORDER BY created_at DESC LIMIT %s",
                (part_number, limit),
            ).fetchall()
            return [dict(r) for r in rows]

    def prune_inventory_changes(self, retention_days: int = 90):
        with self._mgr.connection() as conn:
            conn.execute(
                "DELETE FROM inventory_changes WHERE created_at < NOW() - %s * INTERVAL '1 day'",
                (retention_days,),
            )
            conn.execute(
                "DELETE FROM inventory_observation_batches WHERE state != 'pending' "
                "AND (state = 'abandoned' OR acknowledged_at IS NOT NULL) "
                "AND CAST(COALESCE(acknowledged_at,finished_at) AS TIMESTAMPTZ) < NOW() - %s * INTERVAL '1 day'",
                (retention_days,),
            )
            conn.commit()

    # --- Part Lead Time Overrides ---

    def set_part_lead_override(self, part_number: str, lead_days: float) -> None:
        with self._mgr.connection() as conn:
            conn.execute(
                """INSERT INTO part_lead_overrides (part_number, lead_days, updated_at)
                   VALUES (%s, %s, NOW())
                   ON CONFLICT (part_number) DO UPDATE SET
                       lead_days = EXCLUDED.lead_days,
                       updated_at = NOW()""",
                (part_number, lead_days),
            )
            conn.commit()

    def list_part_lead_overrides(self) -> list[dict]:
        with self._mgr.connection() as conn:
            rows = conn.execute("SELECT * FROM part_lead_overrides ORDER BY part_number").fetchall()
            return [dict(r) for r in rows]

    def delete_part_lead_override(self, part_number: str) -> None:
        with self._mgr.connection() as conn:
            conn.execute("DELETE FROM part_lead_overrides WHERE part_number = %s", (part_number,))
            conn.commit()

    # --- User Management (E11-S1/S2/S3/S4/S5) ---

    def list_users(self, include_inactive: bool = False) -> list[dict]:
        with self._mgr.connection() as conn:
            if include_inactive:
                rows = conn.execute("SELECT * FROM users ORDER BY display_name").fetchall()
            else:
                rows = conn.execute("SELECT * FROM users WHERE is_active = TRUE ORDER BY display_name").fetchall()
            results = []
            for r in rows:
                d = dict(r)
                # Serialize UUID to string
                d["id"] = str(d["id"])
                # Parse JSONB fields
                d["print_settings"] = d.get("print_settings") or {}
                d["preferences"] = d.get("preferences") or {}
                results.append(d)
            return results

    def get_user(self, user_id: str) -> dict | None:
        with self._mgr.connection() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = %s", (user_id,)).fetchone()
            if not row:
                return None
            d = dict(row)
            d["id"] = str(d["id"])
            d["print_settings"] = d.get("print_settings") or {}
            d["preferences"] = d.get("preferences") or {}
            return d

    def add_user(self, display_name: str, role: str = "operator") -> dict:
        with self._mgr.connection() as conn:
            row = conn.execute(
                "INSERT INTO users (display_name, role) VALUES (%s, %s) RETURNING *",
                (display_name, role),
            ).fetchone()
            conn.commit()
            d = dict(row)
            d["id"] = str(d["id"])
            d["print_settings"] = d.get("print_settings") or {}
            d["preferences"] = d.get("preferences") or {}
            return d

    def update_user(self, user_id: str, **fields) -> dict:
        allowed = {"display_name", "role", "default_module", "print_settings", "preferences", "is_active"}
        updates = {}
        for k, v in fields.items():
            if k in allowed:
                if k in ("print_settings", "preferences") and isinstance(v, dict):
                    updates[k] = json.dumps(v)
                else:
                    updates[k] = v
        if not updates:
            return self.get_user(user_id) or {}

        set_parts = [f"{k} = %s" for k in updates]
        values = list(updates.values()) + [user_id]
        with self._mgr.connection() as conn:
            conn.execute(
                f"UPDATE users SET {', '.join(set_parts)} WHERE id = %s",
                tuple(values),
            )
            conn.commit()
        return self.get_user(user_id) or {}

    def deactivate_user(self, user_id: str) -> dict:
        return self.update_user(user_id, is_active=False)

    def reactivate_user(self, user_id: str) -> dict:
        return self.update_user(user_id, is_active=True)

    def update_user_preferences(self, user_id: str, key: str, value: Any):
        """Set a single key in the user's preferences JSONB."""
        with self._mgr.connection() as conn:
            conn.execute(
                "UPDATE users SET preferences = jsonb_set(COALESCE(preferences, '{}'), %s, %s) WHERE id = %s",
                ([key], json.dumps(value), user_id),
            )
            conn.commit()

    def get_user_preferences(self, user_id: str) -> dict:
        with self._mgr.connection() as conn:
            row = conn.execute("SELECT preferences FROM users WHERE id = %s", (user_id,)).fetchone()
            if not row:
                return {}
            return row["preferences"] or {}

    def update_user_print_settings(self, user_id: str, print_settings: dict):
        """Replace the user's print_settings JSONB."""
        with self._mgr.connection() as conn:
            conn.execute(
                "UPDATE users SET print_settings = %s WHERE id = %s",
                (json.dumps(print_settings), user_id),
            )
            conn.commit()

    def get_user_print_settings(self, user_id: str) -> dict:
        with self._mgr.connection() as conn:
            row = conn.execute("SELECT print_settings FROM users WHERE id = %s", (user_id,)).fetchone()
            if not row:
                return {}
            return row["print_settings"] or {}


# ======================================================================
# Internal helpers
