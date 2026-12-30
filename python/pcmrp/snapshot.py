"""SQLite snapshot of PCMRP .dbf data for instant local queries."""

import hashlib
import json
import logging
import sqlite3
import threading
import time as _time
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

from pcmrp.db import normalize_part_number
from pcmrp.lead_time import resolve_lead_time
from pcmrp.search import SearchQuery

logger = logging.getLogger("sidecar")
PARTMAST_PROJECTION = "partmast-native-revision-v3"


def _nonstandard(column):
    # Built-in SQL only in the index definition. FoxPro stores original spelling.
    # Include all non-printable and non-ASCII keys for Python's Unicode casing.
    return f"({column} <> UPPER(TRIM({column})) OR {column} GLOB '*[^ -~]*')"


def _number_filter(table, column, count):
    """Keep raw equality indexed. Only exceptional spellings need normalization."""
    values = ",".join(["(?)"] * count)
    return f"""{column} IN (
        WITH wanted(number) AS (VALUES {values})
        SELECT number FROM wanted
        UNION ALL
        SELECT {column} FROM {table} WHERE {_nonstandard(column)}
          AND companion_number({column}) IN (SELECT number FROM wanted)
    )"""


_ONE_PART = _number_filter("partmast", "partno", 1)


class SnapshotManager:
    """Manages a local SQLite cache of PCMRP data."""

    STALE_HOURS = 24
    REQUIRED_TABLES = frozenset({"PARTMAST", "BOM", "SALES"})

    def __init__(
        self,
        db_path: str,
        local_db_path: str | None = None,
        *,
        observation_origin: str | None = None,
        readonly: bool = False,
    ):
        if readonly and local_db_path is not None:
            raise ValueError("A read-only source cannot attach mutable local policy")
        self._readonly = readonly
        self.db_path = db_path
        self._local_db_path = local_db_path
        self._conn = None
        self._retained_aliases = {}
        self._lock = threading.Lock()
        # The coordinator supplies the persistent device-profile identity.
        # Standalone storage callers retain a stable file-scoped origin.
        self.observation_origin = (
            observation_origin or hashlib.sha256(str(Path(db_path).resolve()).casefold().encode("utf-8")).hexdigest()
        )

    @property
    def conn(self) -> sqlite3.Connection:
        if self._conn is None:
            target = Path(self.db_path).resolve().as_uri() + "?mode=ro" if self._readonly else self.db_path
            self._conn = sqlite3.connect(target, uri=self._readonly, check_same_thread=False)
            self._retained_aliases.clear()
            self._conn.row_factory = sqlite3.Row
            self._conn.create_function("companion_number", 1, normalize_part_number, deterministic=True)
            if self._readonly:
                self._conn.execute("PRAGMA query_only=ON")
            else:
                self._conn.execute("PRAGMA journal_mode=WAL")
                self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.execute("PRAGMA busy_timeout=5000")
            if self._local_db_path:
                self._conn.execute("ATTACH DATABASE ? AS app", (self._local_db_path,))
                self._create_resolved_view()
        return self._conn

    def _create_resolved_view(self):
        """Create a TEMP VIEW that resolves part types via overrides."""
        available_columns = {row[1] for row in self._conn.execute("PRAGMA main.table_info(partmast)").fetchall()}
        extra_area_columns = ", ".join(
            f"p.area{slot}qty" for slot in range(3, 21) if f"area{slot}qty" in available_columns
        )
        if extra_area_columns:
            extra_area_columns = ", " + extra_area_columns
        raw_parttype = "p.raw_parttype" if "raw_parttype" in available_columns else "NULL AS raw_parttype"
        maxqty = "p.maxqty" if "maxqty" in available_columns else "NULL AS maxqty"
        self._conn.execute("DROP VIEW IF EXISTS partmast_v")
        self._conn.execute(f"""
            CREATE TEMP VIEW partmast_v AS
            SELECT p.partno, p.descript, p.part_assy, p.onhand, p.onorder,
                   p.avail, p.area2qty{extra_area_columns}, p.locate, p.uom, p.minqty, {maxqty},
                   COALESCE(NULLIF(o.ticket_type, ''), p.parttype) AS parttype,
                   p.comment, p.model_no, p.rev_level, p.ltime, p.lead_days, {raw_parttype}
            FROM partmast p
            LEFT JOIN app.overrides o
                ON CASE WHEN {_nonstandard("p.partno")}
                        THEN companion_number(p.partno) ELSE p.partno END = o.part_number
        """)

    @property
    def _parts_table(self) -> str:
        """Return the table/view name for part reads."""
        return "partmast_v" if self._local_db_path else "partmast"

    def init_schema(self):
        """Create snapshot tables if they don't exist."""
        with self._lock:
            self._init_schema_impl()

    def _init_schema_impl(self):
        c = self.conn
        c.executescript("""
            CREATE TABLE IF NOT EXISTS partmast (
                partno TEXT PRIMARY KEY,
                descript TEXT, part_assy TEXT,
                onhand REAL DEFAULT 0, onorder REAL DEFAULT 0, avail REAL DEFAULT 0,
                area2qty REAL DEFAULT 0,
                locate TEXT, uom TEXT, minqty REAL DEFAULT 0, maxqty REAL,
                parttype TEXT, comment TEXT, model_no TEXT, rev_level TEXT,
                ltime REAL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS bom (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                bomno TEXT NOT NULL, partno TEXT NOT NULL,
                qtyper REAL DEFAULT 0, itemno TEXT,
                refdesmemo TEXT, effdte TEXT, effenddte TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_bom_bomno ON bom(bomno);
            CREATE TABLE IF NOT EXISTS sales (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sono TEXT, partno TEXT, dession TEXT, custcorp TEXT, custpo TEXT,
                qtyord REAL DEFAULT 0, qtyfill REAL DEFAULT 0, acctno TEXT,
                datereq TEXT, dateship TEXT, serial TEXT, complete TEXT, orderdate TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_sales_partno ON sales(partno);
            CREATE TABLE IF NOT EXISTS invoices (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sono TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_invoices_sono ON invoices(sono);
            CREATE TABLE IF NOT EXISTS snapshot_meta (
                key TEXT PRIMARY KEY, value TEXT NOT NULL
            );
        """)
        # Match case-insensitive lookups without scanning the complete parts table.
        c.execute("CREATE INDEX IF NOT EXISTS idx_partmast_upper_partno ON partmast(UPPER(partno))")
        # Match atypical source spellings without scanning every BOM line on each
        # lookup. Older read-only generations can run the same SQL without DDL.
        for table, column in (("partmast", "partno"), ("bom", "bomno"), ("bom", "partno")):
            c.execute(
                f"CREATE INDEX IF NOT EXISTS idx_{table}_{column}_aliases "
                f"ON {table}({column}) WHERE {_nonstandard(column)}"
            )
        c.execute("CREATE INDEX IF NOT EXISTS idx_bom_child_lookup ON bom(partno)")
        # Indexes for query_inventory filtering/sorting
        c.execute("CREATE INDEX IF NOT EXISTS idx_partmast_parttype ON partmast(parttype)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_partmast_locate ON partmast(locate)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_partmast_onhand ON partmast(onhand)")
        c.commit()
        self._migrate_v2()
        # Cover the ordered planning scan without fetching BOM rows through a
        # parent-only index in scattered source order. Keep source id tie order.
        c.execute("CREATE INDEX IF NOT EXISTS idx_bom_planning ON bom(bomno, itemno, id, partno, qtyper)")
        c.execute("""CREATE INDEX IF NOT EXISTS idx_sales_open_sono ON sales(sono)
                     WHERE (complete IS NULL OR complete = '' OR UPPER(complete) != 'Y')
                     AND qtyfill < qtyord""")
        c.execute("INSERT OR IGNORE INTO snapshot_meta(key,value) VALUES ('observation_replica_id',?)", (uuid4().hex,))
        c.commit()

    def _observation_publication(self):
        values = dict(
            self.conn.execute(
                "SELECT key,value FROM snapshot_meta WHERE key IN ('observation_replica_id','observation_publication_id')"
            )
        )
        return values.get("observation_replica_id"), values.get("observation_publication_id")

    def _recover_observations(self, backend):
        from pcmrp.inventory_observations import reconcile_observations

        owns_transaction = not self.conn.in_transaction
        try:
            if owns_transaction:
                self.conn.execute("PRAGMA synchronous=FULL")
                self.conn.execute("BEGIN IMMEDIATE")
            pending = self.pending_observation_id()
            if pending:
                batch = backend.get_inventory_observation(pending)
                if not batch or batch["origin_id"] != self.observation_origin:
                    raise RuntimeError(
                        "Reconnect the database holding this snapshot's inventory observation recovery record"
                    )
            reconcile_observations(backend, self.observation_origin, *self._observation_publication())
            if pending:
                batch = backend.get_inventory_observation(pending)
                if batch["state"] != "applied":
                    raise RuntimeError("Published inventory observation has no applied history receipt")
                self.conn.execute("DELETE FROM snapshot_meta WHERE key='observation_pending_batch'")
            if owns_transaction:
                self.conn.commit()
                # Reacquire the writer lock before acknowledging retention:
                # another publisher may have committed a new pending batch.
                self.conn.execute("BEGIN IMMEDIATE")
                if not self.pending_observation_id():
                    replica_id, _ = self._observation_publication()
                    backend.acknowledge_inventory_observations(self.observation_origin, replica_id)
            return {"observation_status": "applied"}
        except Exception as exc:
            return {"observation_status": "pending", "observation_error": str(exc)}
        finally:
            if owns_transaction:
                self.conn.rollback()

    def pending_observation_id(self):
        row = self.conn.execute("SELECT value FROM snapshot_meta WHERE key='observation_pending_batch'").fetchone()
        return row[0] if row else None

    def recover_observations(self, backend):
        """Recover against a stable publication without rereading source files."""
        if self._readonly:
            raise ValueError("A read-only snapshot cannot recover or publish observations")
        with self._lock:
            writer = SnapshotManager(self.db_path, observation_origin=self.observation_origin)
            try:
                return writer._recover_observations(backend)
            finally:
                writer.conn.rollback()
                writer.close()

    def _commit_publication(self):
        self.conn.commit()

    def _migrate_v2(self):
        """Add columns introduced after initial schema."""
        c = self.conn
        # PARTMAST additions
        pm_cols = {row[1] for row in c.execute("PRAGMA table_info(partmast)").fetchall()}
        if "maxqty" not in pm_cols:
            c.execute("ALTER TABLE partmast ADD COLUMN maxqty REAL")
        if "raw_parttype" not in pm_cols:
            # Old replicas contain resolved classifications. Preserve last-good
            # rows, but never advertise them as untouched PCMRP source facts.
            c.execute("ALTER TABLE partmast ADD COLUMN raw_parttype TEXT")
        if "ltime" not in pm_cols:
            c.execute("ALTER TABLE partmast ADD COLUMN ltime REAL DEFAULT 0")
        if "lead_days" not in pm_cols:
            c.execute("ALTER TABLE partmast ADD COLUMN lead_days REAL DEFAULT 5")
        if "area2qty" not in pm_cols:
            c.execute("ALTER TABLE partmast ADD COLUMN area2qty REAL DEFAULT 0")
        for slot in range(3, 21):
            column = f"area{slot}qty"
            if column not in pm_cols:
                c.execute(f"ALTER TABLE partmast ADD COLUMN {column} REAL DEFAULT 0")

        # SALES additions
        sales_cols = {row[1] for row in c.execute("PRAGMA table_info(sales)").fetchall()}
        for col in ("datereq", "dateship", "serial", "complete", "orderdate"):
            if col not in sales_cols:
                c.execute(f"ALTER TABLE sales ADD COLUMN {col} TEXT")

        c.commit()
        if self._local_db_path:
            self._create_resolved_view()

    def full_load(self, reader, progress_cb=None, changes_db=None) -> dict:
        """Bulk load all tables from .dbf via reader._load_table(). Returns row counts.
        progress_cb(table_name, pct) called during load for UI feedback.
        changes_db: optional LocalDB instance for recording inventory quantity changes.

        Thread-safe: acquires internal lock for the entire load operation.
        """
        if self._readonly:
            raise ValueError("A read-only snapshot cannot refresh")
        with self._lock:
            # Pending replacements must be invisible even to callers using this
            # manager's read connection. WAL lets those readers keep the last
            # complete generation while this dedicated connection loads tables.
            writer = SnapshotManager(
                self.db_path, local_db_path=self._local_db_path, observation_origin=self.observation_origin
            )
            try:
                result = writer._full_load_impl(reader, progress_cb, changes_db)
                if hasattr(writer, "_last_load_time"):
                    self._last_load_time = writer._last_load_time
                return result
            except BaseException:
                writer.conn.rollback()
                raise
            finally:
                writer.close()

    def _source_fingerprint(self, reader, dbf_name: str) -> str | None:
        """Identify this source's DBF and companion memo files without reading rows."""
        find_dbf = getattr(reader, "_find_dbf", None)
        if find_dbf is None:
            return None
        dbf_file = find_dbf(dbf_name)
        if not isinstance(dbf_file, Path) or not dbf_file.exists():
            return None
        files = [dbf_file]
        for extension in ("fpt", "dbt"):
            for suffix in (extension, extension.upper()):
                memo = dbf_file.with_suffix(f".{suffix}")
                if memo.exists():
                    files.append(memo)
                    break
        fingerprint = [
            (str(path.resolve()), stat.st_mtime_ns, stat.st_size) for path in files for stat in [path.stat()]
        ]
        # A changed projection needs its source once even if the files have not changed.
        if dbf_name == "PARTMAST":
            return json.dumps([PARTMAST_PROJECTION, fingerprint])
        return json.dumps(["bom-dates-v2", fingerprint] if dbf_name == "BOM" else fingerprint)

    def _saved_fingerprint(self, dbf_name: str) -> str | None:
        """Old numeric mtime values deliberately miss once and upgrade on reload."""
        row = self.conn.execute(
            "SELECT value FROM snapshot_meta WHERE key = ?",
            (f"mtime_{dbf_name}",),
        ).fetchone()
        return row[0] if row else None

    def _save_fingerprint(self, dbf_name: str, fingerprint: str) -> None:
        """Commit source identity with its rows using the existing metadata key."""
        self.conn.execute(
            "INSERT OR REPLACE INTO snapshot_meta (key, value) VALUES (?, ?)",
            (f"mtime_{dbf_name}", fingerprint),
        )

    def _full_load_impl(self, reader, progress_cb=None, changes_db=None) -> dict:
        """Internal implementation of full_load (caller must hold _lock).

        Skip only when the source path, DBF and memo file metadata match.
        """
        # Drop any warm in-memory reader cache so rows are re-read from disk.
        # Otherwise stale cached rows get written under the NEW file mtime and
        # the mtime-equality skip freezes them across all later refreshes.
        # Guarded: some callers pass stub readers without clear_cache.
        clear_cache = getattr(reader, "clear_cache", None)
        if callable(clear_cache):
            clear_cache()

        t0 = _time.time()
        stats = {}
        c = self.conn
        if changes_db is not None:
            # Publication must reach durable storage before durable history can
            # claim it happened; WAL/NORMAL permits rollback after power loss.
            c.execute("PRAGMA synchronous=FULL")
        # Serialize publishers while WAL readers retain the last complete view.
        c.execute("BEGIN IMMEDIATE")
        if changes_db is not None:
            recovery = self._recover_observations(changes_db)
            if recovery["observation_status"] == "pending":
                c.rollback()
                return {**self.record_counts(), **recovery, "publication_state": "blocked", "missing_tables": []}
        elif self.pending_observation_id():
            c.rollback()
            return {
                **self.record_counts(),
                "publication_state": "blocked",
                "observation_status": "pending",
                "observation_error": "The observation database is required to recover this publication",
                "missing_tables": [],
            }
        tables_loaded = 0
        tables_skipped = 0
        source_path = getattr(reader, "pcmrp_path", None)
        source = str(Path(source_path).resolve()) if isinstance(source_path, (str, Path)) else None
        saved_source = c.execute("SELECT value FROM snapshot_meta WHERE key = 'source_directory'").fetchone()
        source_changed = source is not None and (saved_source is None or saved_source[0] != source)
        missing_previous_source = False

        area_columns = [f"area{slot}qty" for slot in range(2, 21)]
        partmast_columns = [
            "partno",
            "descript",
            "part_assy",
            "onhand",
            "onorder",
            "avail",
            *area_columns,
            "locate",
            "uom",
            "minqty",
            "maxqty",
            "parttype",
            "comment",
            "model_no",
            "rev_level",
            "ltime",
            "raw_parttype",
        ]

        missing_onhand = []

        def _map_partmast(p):
            # Keep the established planning projection while preserving blanks for unit reviews.
            if p.get("ONHAND") in (None, ""):
                missing_onhand.append((str(p.get("PARTNO") or "").strip().upper(),))
            return (
                p.get("PARTNO", ""),
                p.get("DESCRIPT", ""),
                p.get("PART_ASSY", ""),
                float(p.get("ONHAND", 0) or 0),
                float(p.get("ONORDER", 0) or 0),
                float(p.get("AVAIL", 0) or 0),
                *(float(p.get(f"AREA{slot}QTY", 0) or 0) for slot in range(2, 21)),
                p.get("LOCATE", ""),
                p.get("UOM", ""),
                float(p.get("MINQTY", 0) or 0),
                float(p["MAXQTY"]) if p.get("MAXQTY") not in (None, "") else None,
                p.get("PARTTYPE") or "",
                p.get("COMMENT", ""),
                p.get("MODELNO") or p.get("MODEL_NO", ""),
                p.get("REVLEVEL", p.get("REV_LEVEL", "")),
                float(p.get("LTIME", 0) or 0),
                p.get("PARTTYPE") or "",
            )

        tables = [
            (
                "PARTMAST",
                "partmast",
                ", ".join(partmast_columns),
                _map_partmast,
            ),
            (
                "BOM",
                "bom",
                "bomno, partno, qtyper, itemno, refdesmemo, effdte, effenddte",
                lambda b: (
                    b.get("BOMNO", ""),
                    b.get("PARTNO", ""),
                    float(b.get("QTY", 0) or b.get("QTYPER", 0) or 0),
                    b.get("ITEMNO", ""),
                    b.get("REFDESMEMO", ""),
                    str(b.get("SDATE") or b.get("EFFDTE") or "") or None,
                    str(b.get("EDATE") or b.get("EFFENDDTE") or "") or None,
                ),
            ),
            (
                "SALES",
                "sales",
                "sono, partno, dession, custcorp, custpo, qtyord, qtyfill, acctno, datereq, dateship, serial, complete, orderdate",
                lambda s: (
                    s.get("SONO", ""),
                    s.get("PARTNO", ""),
                    s.get("DESCRIPT", ""),
                    s.get("CUSTCORP", ""),
                    s.get("CUSTPONO", ""),
                    float(s.get("ORQTYREQ", 0) or 0),
                    float(s.get("QTYSHIP", 0) or 0),
                    s.get("ACCOUNTNO", ""),
                    s.get("DATEREQ", ""),
                    s.get("DATESHIP", ""),
                    s.get("SERIAL", ""),
                    s.get("COMPLETE", ""),
                    s.get("ORDERDATE", ""),
                ),
            ),
            (
                "INVOICE",
                "invoices",
                "sono",
                lambda i: (i.get("SONO", ""),),
            ),
        ]

        pct_weights = {"PARTMAST": 45, "BOM": 25, "SALES": 20, "INVOICE": 10}
        source_fields = {
            "PARTMAST": frozenset(column.upper() for column in partmast_columns if column != "raw_parttype")
            | {"REVLEVEL", "MODELNO"},
            "BOM": frozenset(
                {"BOMNO", "PARTNO", "QTY", "QTYPER", "ITEMNO", "REFDESMEMO", "SDATE", "EDATE", "EFFDTE", "EFFENDDTE"}
            ),
            "SALES": frozenset(
                {
                    "SONO",
                    "PARTNO",
                    "DESCRIPT",
                    "CUSTCORP",
                    "CUSTPONO",
                    "ORQTYREQ",
                    "QTYSHIP",
                    "ACCOUNTNO",
                    "DATEREQ",
                    "DATESHIP",
                    "SERIAL",
                    "COMPLETE",
                    "ORDERDATE",
                }
            ),
            "INVOICE": frozenset({"SONO"}),
        }
        pct_done = 0
        changed_tables = set()
        missing_tables = []

        # Capture current PARTMAST quantities before overwriting (for diff)
        old_quantities = {}
        if changes_db is not None:
            for row in c.execute("SELECT partno, onhand, onorder, avail, area2qty FROM partmast").fetchall():
                old_quantities[row[0]] = {
                    "onhand": float(row[1] or 0),
                    "onorder": float(row[2] or 0),
                    "avail": float(row[3] or 0),
                    "area2qty": float(row[4] or 0),
                }

        for dbf_name, table, cols, mapper in tables:
            fingerprint = self._source_fingerprint(reader, dbf_name)
            saved_fingerprint = self._saved_fingerprint(dbf_name)

            # Skip if mtime unchanged (file hasn't been modified)
            needs_raw_classification = (
                dbf_name == "PARTMAST"
                and c.execute("SELECT 1 FROM partmast WHERE raw_parttype IS NULL LIMIT 1").fetchone() is not None
            )
            if fingerprint is not None and fingerprint == saved_fingerprint and not needs_raw_classification:
                # Report existing count for skipped tables
                row = c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
                stats[table] = row[0] if row else 0
                tables_skipped += 1
                pct_done += pct_weights.get(dbf_name, 0)
                if progress_cb:
                    progress_cb(dbf_name, pct_done)
                continue

            # Table changed — reload. Load BEFORE wiping: if the source has
            # become unreadable, the old snapshot rows are the only remaining
            # copy of the data and must survive the failed refresh.
            try:
                projected_read = getattr(type(reader), "read_table_fields", None)
                rows = (
                    reader.read_table_fields(dbf_name, source_fields[dbf_name])
                    if callable(projected_read)
                    else reader._load_table(dbf_name)
                )
            except OSError as exc:  # covers FileNotFoundError and dbfread's DBFNotFound
                logger.warning("Skipping %s: source not readable (%s)", dbf_name, exc)
                missing_tables.append(dbf_name)
                row = c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
                stats[table] = row[0] if row else 0
                missing_previous_source |= source_changed and stats[table] > 0
                pct_done += pct_weights.get(dbf_name, 0)
                if progress_cb:
                    progress_cb(dbf_name, pct_done)
                continue

            changed_tables.add(dbf_name)
            c.execute(f"DELETE FROM {table}")
            if rows:
                placeholders = ",".join(["?"] * len(cols.split(",")))
                c.executemany(
                    f"INSERT OR REPLACE INTO {table} ({cols}) VALUES ({placeholders})", (mapper(r) for r in rows)
                )
            if table == "partmast":
                c.execute("CREATE TABLE IF NOT EXISTS source_missing_onhand(part_number TEXT PRIMARY KEY)")
                c.execute("DELETE FROM source_missing_onhand")
                c.executemany("INSERT OR IGNORE INTO source_missing_onhand VALUES (?)", missing_onhand)
            stats[table] = len(rows) if rows else 0
            tables_loaded += 1

            if fingerprint is not None:
                self._save_fingerprint(dbf_name, fingerprint)

            pct_done += pct_weights.get(dbf_name, 0)
            if progress_cb:
                progress_cb(dbf_name, pct_done)

        if self.REQUIRED_TABLES.intersection(missing_tables) or missing_previous_source:
            c.rollback()
            # No part of a failed required-table refresh becomes the new
            # snapshot, including its freshness marker and remembered mtimes.
            return {
                **{table: c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] for _, table, _, _ in tables},
                "missing_tables": missing_tables,
                "source_replacement_incomplete": missing_previous_source,
            }

        now = datetime.now().isoformat()
        c.execute("INSERT OR REPLACE INTO snapshot_meta (key, value) VALUES (?, ?)", ("last_full_load", now))
        if source is not None:
            c.execute("INSERT OR REPLACE INTO snapshot_meta (key, value) VALUES ('source_directory', ?)", (source,))
        # Reclassify part types using Python classifier (single source of truth).
        # Only needed when PARTMAST or BOM tables changed.
        if changed_tables & {"PARTMAST", "BOM"}:
            self._reclassify_all_parts(c, changes_db)
        if changes_db is not None:
            self._apply_overrides(changes_db)
            self._apply_lead_times(changes_db)

        # Stage durable intent before publication; history is applied only when
        # the committed source metadata proves which batch was published.
        replica_id, prior_publication_id = self._observation_publication()
        publication_id = uuid4().hex
        c.execute(
            "INSERT OR REPLACE INTO snapshot_meta(key,value) VALUES ('observation_publication_id',?)", (publication_id,)
        )
        changes = []
        if changes_db is not None and old_quantities and "PARTMAST" in changed_tables:
            from pcmrp.inventory_observations import QUANTITY_FIELDS, observed_quantity_changes

            current_quantities = {
                row[0]: {field: float(row[field] or 0) for field in QUANTITY_FIELDS}
                for row in c.execute("SELECT partno, onhand, onorder, avail, area2qty FROM partmast").fetchall()
            }
            changes = observed_quantity_changes(old_quantities, current_quantities, now)
            if changes:
                c.execute(
                    "INSERT OR REPLACE INTO snapshot_meta(key,value) VALUES ('observation_pending_batch',?)",
                    (publication_id,),
                )
                changes_db.stage_inventory_observation(
                    {
                        "batch_id": publication_id,
                        "origin_id": self.observation_origin,
                        "replica_id": replica_id,
                        "prior_publication_id": prior_publication_id,
                        "snapshot_time": now,
                        "changes_json": json.dumps(changes),
                    }
                )

        try:
            self._commit_publication()
        except Exception:
            c.rollback()
            # A commit acknowledgement can be lost after SQLite published it.
            with closing(sqlite3.connect(Path(self.db_path).resolve().as_uri() + "?mode=ro", uri=True)) as verifier:
                observed = verifier.execute(
                    "SELECT value FROM snapshot_meta WHERE key='observation_publication_id'"
                ).fetchone()
            if not observed or observed[0] != publication_id:
                raise

        observation_result = {"observation_status": "applied"}
        if changes_db is not None:
            observation_result = self._recover_observations(changes_db)
            if (
                observation_result["observation_status"] == "applied"
                and old_quantities
                and "PARTMAST" in changed_tables
            ):
                try:
                    changes_db.prune_inventory_changes()
                except Exception as exc:
                    observation_result["observation_maintenance_error"] = str(exc)

        self._last_load_time = _time.time()

        total_rows = sum(stats.values())
        # Added after total_rows: stats must stay numeric-only until summed.
        stats["missing_tables"] = missing_tables
        stats.update(observation_result, publication_state="published", publication_id=publication_id)
        logger.info(
            json.dumps(
                {
                    "event": "snapshot_load",
                    "tables_loaded": tables_loaded,
                    "tables_skipped": tables_skipped,
                    "total_rows": total_rows,
                    "stats": stats,
                    "duration_ms": round((_time.time() - t0) * 1000, 1),
                }
            )
        )

        return stats

    def _lookup(self, table, column, numbers):
        """Keep older retained generations fast without adding indexes to them."""
        if not self._readonly:
            return _number_filter(table, column, len(numbers)), numbers

        # A retained generation is immutable for the lifetime of its lease. Also
        # invalidate for read-only connections to a local replica after a refresh.
        conn = self.conn
        version = conn.execute("PRAGMA data_version").fetchone()[0]
        previous, aliases = self._retained_aliases.get((table, column), (None, None))
        if version != previous:
            aliases = {}
            for (raw,) in conn.execute(f"SELECT DISTINCT {column} FROM {table} WHERE {_nonstandard(column)}"):
                aliases.setdefault(normalize_part_number(raw), []).append(raw)
            self._retained_aliases[table, column] = version, aliases

        keys = dict.fromkeys(numbers)
        for number in numbers:
            keys.update(dict.fromkeys(aliases.get(number, ())))
        if len(keys) > conn.getlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER):
            return _number_filter(table, column, len(numbers)), numbers
        return f"{column} IN ({','.join('?' for _ in keys)})", tuple(keys)

    def get_part(self, partno: str) -> dict | None:
        number = normalize_part_number(partno)
        return self.get_parts_batch([number]).get(number)

    def get_parts_batch(self, partnos: list[str]) -> dict[str, dict]:
        """Key lookups as in a capture. Preserve source values inside each row."""
        numbers = list(dict.fromkeys(n for pn in partnos if (n := normalize_part_number(pn))))
        if not numbers:
            return {}
        match, numbers = self._lookup("partmast", "partno", numbers)
        rows = self.conn.execute(f"SELECT * FROM {self._parts_table} WHERE {match} ORDER BY partno", numbers)
        return {normalize_part_number(row["partno"]): dict(row) for row in rows}

    def get_bom_components(self, bomno: str) -> list[dict]:
        number = normalize_part_number(bomno)
        return self.get_bom_components_batch([number])[number]

    def get_bom_components_batch(self, bomnos: list[str]) -> dict[str, list[dict]]:
        """Match the retained source's parent, item and physical line order."""
        groups = {normalize_part_number(number): [] for number in bomnos}
        if not groups:
            return groups
        match, numbers = self._lookup("bom", "bomno", tuple(groups))
        rows = self.conn.execute(f"SELECT * FROM bom WHERE {match} ORDER BY bomno, itemno, id", numbers)
        for row in rows:
            groups[normalize_part_number(row["bomno"])].append(dict(row))
        return groups

    def get_bom_parents(self, partno: str) -> list[dict]:
        match, numbers = self._lookup("bom", "partno", (normalize_part_number(partno),))
        rows = self.conn.execute(f"SELECT * FROM bom WHERE {match} ORDER BY bomno, itemno, id", numbers)
        return [dict(row) for row in rows]

    def get_open_sales_orders(self) -> list[dict]:
        """Return ALL open (non-complete) sales order lines."""
        sql = "SELECT * FROM sales WHERE (complete IS NULL OR complete = '' OR UPPER(complete) != 'Y') AND qtyfill < qtyord ORDER BY sono"
        rows = self.conn.execute(sql).fetchall()
        return [dict(r) for r in rows]

    def search_assemblies(self, query: str, limit: int = 0) -> list[dict]:
        """Search parts filtered to assemblies only (part_assy = 'A').

        When query is empty, returns all assemblies (up to limit).
        When limit is 0, returns all matching results.
        """
        matcher = SearchQuery(query)
        rows = self.conn.execute(
            f"""SELECT partno, descript, part_assy, parttype, onhand, area2qty
                FROM {self._parts_table} WHERE part_assy = 'A' ORDER BY partno"""
        )
        result = []
        for row in rows:
            if matcher.matches(row["partno"], row["descript"]):
                result.append(dict(row))
                if limit > 0 and len(result) == limit:
                    break
        return result

    def get_where_used(self, part_number: str) -> list[dict]:
        """Find parent assemblies that contain this part in their BOM."""
        parents = dict.fromkeys(normalize_part_number(row["bomno"]) for row in self.get_bom_parents(part_number))
        parts = self.get_parts_batch(list(parents))
        return [
            {"part_number": number, "description": parts[number].get("descript", "")}
            for number in parents
            if number in parts
        ]

    def get_snapshot_time(self) -> str | None:
        row = self.conn.execute("SELECT value FROM snapshot_meta WHERE key = 'last_full_load'").fetchone()
        return row["value"] if row else None

    def is_stale(self) -> bool:
        """Check if snapshot is older than STALE_HOURS."""
        return self.source_is_stale(self.get_snapshot_time())

    @classmethod
    def source_is_stale(cls, ts: str | None) -> bool:
        """Apply the same freshness policy to current or retained source inputs."""
        if not ts:
            return True
        try:
            observed = datetime.fromisoformat(ts)
            return datetime.now(observed.tzinfo) - observed > timedelta(hours=cls.STALE_HOURS)
        except (ValueError, TypeError):
            return True

    def record_counts(self) -> dict:
        """Get row counts for all tables."""
        counts = {}
        for table in ["partmast", "bom", "sales"]:
            row = self.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
            counts[table] = row[0] if row else 0
        return counts

    # --- Server-side query engine ---

    ALLOWED_FIELDS = {
        "partno",
        "descript",
        "parttype",
        "onhand",
        "onorder",
        "avail",
        "area2qty",
        "locate",
        "ltime",
        "lead_days",
    }

    def materialize_overrides(self, db_backend):
        """Apply explicit user overrides into the snapshot.

        Overrides take highest priority — they are applied AFTER
        _reclassify_all_parts so they always win.

        Returns the count of rows updated.
        """
        with self._lock:
            updated = self._apply_overrides(db_backend)
            self.conn.commit()
            return updated

    def _apply_overrides(self, db_backend):
        c = self.conn
        updated = 0
        overrides = db_backend.list_overrides()
        for ov in overrides:
            pn = ov.get("part_number", "")
            tt = ov.get("ticket_type", "")
            if pn and tt:
                result = c.execute(
                    f"UPDATE partmast SET parttype = ? WHERE {_ONE_PART}",
                    (tt.upper(), normalize_part_number(pn)),
                )
                updated += result.rowcount
        return updated

    def materialize_lead_times(self, db_backend, part_number: str | None = None):
        """Compute and store lead_days in partmast for SQL sorting/filtering.

        Lead time cascade: Part override > PCMRP ltime > Type default > 5-day global.
        Must be called AFTER materialize_overrides so parttype is finalized.

        When *part_number* is given, only that single row is updated (fast path).
        """
        with self._lock:
            updated = self._apply_lead_times(db_backend, part_number)
            self.conn.commit()
            return updated

    def _apply_lead_times(self, db_backend, part_number: str | None = None):
        c = self.conn
        overrides = {
            normalize_part_number(o["part_number"]): o["lead_days"] for o in db_backend.list_part_lead_overrides()
        }
        type_defaults = {pt["name"].upper(): pt.get("default_lead_time_days", 0) for pt in db_backend.list_part_types()}

        if part_number:
            where = f"WHERE {_ONE_PART}"
            params = [normalize_part_number(part_number)]
        else:
            where = ""
            params = []

        rows = c.execute(f"SELECT partno, parttype, ltime, lead_days FROM partmast {where}", params).fetchall()
        updates = []
        for row in rows:
            pn = normalize_part_number(row[0] or "")
            pt = (row[1] or "").upper()
            lead, _source = resolve_lead_time(
                part_override=overrides.get(pn), pcmrp_lead=row[2], type_default=type_defaults.get(pt)
            )

            if row[3] != lead:
                updates.append((lead, row[0]))

        c.executemany(
            "UPDATE partmast SET lead_days = ? WHERE partno = ?",
            updates,
        )
        return len(updates)

    def _reclassify_all_parts(self, c, db_backend=None):
        """Reclassify all parts using the Python classifier (single source of truth).

        Uses BOM children for FAB detection (Rule 5) which SQL heuristics
        cannot replicate.  Called during full_load when PARTMAST or BOM change.
        """
        from types import SimpleNamespace

        from pcmrp.classifier import classify

        # Build valid type set from registry
        valid_types: set[str] = set()
        if db_backend is not None:
            try:
                valid_types = {pt["name"].upper() for pt in db_backend.list_part_types()}
            except Exception:
                pass

        # Load all parts
        parts = c.execute(
            "SELECT partno, descript, part_assy, locate, COALESCE(raw_parttype, parttype) FROM partmast"
        ).fetchall()

        # Keep the original spelling for updates and match BOM edges by identity.
        part_info: dict[str, tuple[str, str]] = {}
        for row in parts:
            pn = normalize_part_number(row[0] or "")
            part_info[pn] = (row[1] or "", row[3] or "")

        # Keep every occurrence, including multiple source spellings.
        bom_rows = c.execute("SELECT bomno, partno FROM bom").fetchall()
        children_map: dict[str, list[str]] = {}
        for row in bom_rows:
            bomno = normalize_part_number(row[0] or "")
            child_pn = normalize_part_number(row[1] or "")
            if bomno not in children_map:
                children_map[bomno] = []
            children_map[bomno].append(child_pn)

        # Classify every part.  Priority (inside classify()):
        #   1. Existing PARTTYPE if recognized (custom types always win)
        #   2. Structural heuristics (purchased, sub-assembly, weld)
        #   3. BOM-aware FAB detection (has raw-material children)
        #   4. Default: ASSEMBLY
        # After this method, materialize_overrides applies user overrides
        # from the overrides table — those always take highest priority.
        updates = []
        for row in parts:
            partno = row[0] or ""
            descript = row[1] or ""
            part_assy = row[2] or ""
            locate = row[3] or ""
            existing_type = row[4] or ""

            # Build lightweight child stubs for FAB detection
            child_pns = children_map.get(normalize_part_number(partno), [])
            child_stubs = None
            if child_pns:
                child_stubs = []
                for cpn in child_pns:
                    info = part_info.get(cpn)
                    if info:
                        child_stubs.append(
                            SimpleNamespace(
                                part_number=cpn,
                                description=info[0],
                                locate=info[1],
                            )
                        )

            new_type = str(
                classify(
                    {
                        "PART_ASSY": part_assy,
                        "DESCRIPT": descript,
                        "LOCATE": locate,
                        "PARTTYPE": existing_type,
                    },
                    children=child_stubs,
                    valid_types=valid_types,
                )
            )
            updates.append((new_type, partno))

        if updates:
            c.executemany("UPDATE partmast SET parttype = ? WHERE partno = ?", updates)

    def materialize_single_override(self, partno, new_type):
        """Update a single part's type in the snapshot (after an override is set)."""
        with self._lock:
            self.conn.execute(
                f"UPDATE partmast SET parttype = ? WHERE {_ONE_PART}",
                (new_type.upper() if new_type else "", normalize_part_number(partno or "")),
            )
            self.conn.commit()

    def materialize_bom_classifications(self, classifications: dict[str, str], source_time: str | None = None):
        """Push BOM-aware classifications into the snapshot.

        The BOM exploder's classify() uses child nodes (Rule 5: FAB detection)
        which the SQL inline reclassification cannot replicate.  This method
        writes those richer classifications back so Inventory stays in sync.

        Args:
            classifications: {PARTNO_UPPER: TYPE_UPPER} map from BOM trees.
        """
        if not classifications:
            return
        with self._lock:
            c = self.conn
            for pn, tt in classifications.items():
                c.execute(
                    f"""UPDATE partmast SET parttype = ? WHERE {_ONE_PART} AND parttype IS NOT ?
                       AND (SELECT value FROM snapshot_meta WHERE key = 'last_full_load') IS ?""",
                    (tt, normalize_part_number(pn), tt, source_time),
                )
            c.commit()

    def close(self):
        if self._conn:
            self._conn.close()
            self._conn = None
