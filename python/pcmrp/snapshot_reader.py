"""Read-only PCMRP data access via SQLite snapshot.
Domain queries share a single read-only SQLite snapshot."""

from collections import defaultdict
from contextlib import contextmanager
from contextvars import ContextVar
from functools import cached_property

from pcmrp.models import AERIAL_PREFIXES as _AERIAL_PREFIXES
from pcmrp.search import SearchQuery
from pcmrp.snapshot import SnapshotManager
from pcmrp.source_dates import bom_line_effective
from pcmrp.source_dates import parse_source_date as _parse_date

# Uppercase key mapping: SQLite lowercase -> PCMRP convention
# Pre-computed as tuples of (sqlite_key, pcmrp_key) for fast iteration
_PART_PAIRS = (
    ("partno", "PARTNO"),
    ("descript", "DESCRIPT"),
    ("part_assy", "PART_ASSY"),
    ("onhand", "ONHAND"),
    ("onorder", "ONORDER"),
    ("avail", "AVAIL"),
    ("locate", "LOCATE"),
    ("uom", "UOM"),
    ("minqty", "MINQTY"),
    ("maxqty", "MAXQTY"),
    ("parttype", "PARTTYPE"),
    ("raw_parttype", "RAW_PARTTYPE"),
    ("comment", "COMMENT"),
    ("model_no", "MODEL_NO"),
    ("rev_level", "REV_LEVEL"),
    ("ltime", "LTIME"),
    ("area2qty", "AREA2QTY"),
) + tuple((f"area{slot}qty", f"AREA{slot}QTY") for slot in range(3, 21))
_BOM_PAIRS = (
    ("bomno", "BOMNO"),
    ("partno", "PARTNO"),
    ("qtyper", "QTYPER"),
    ("itemno", "ITEMNO"),
    ("refdesmemo", "REFDESMEMO"),
    ("effdte", "EFFDTE"),
    ("effenddte", "EFFENDDTE"),
)
_BOM_KEYS = tuple(upper for _, upper in _BOM_PAIRS)
_SALES_PAIRS = (
    ("sono", "SONO"),
    ("partno", "PARTNO"),
    ("dession", "DESSION"),
    ("custcorp", "CUSTCORP"),
    ("custpo", "CUSTPO"),
    ("custpo", "CUSTPONO"),  # Alias: book builder expects CUSTPONO
    ("qtyord", "QTYORD"),
    ("qtyfill", "QTYFILL"),
    ("acctno", "ACCTNO"),
    ("acctno", "ACCOUNTNO"),  # Alias: book builder expects ACCOUNTNO
    ("datereq", "DATEREQ"),
    ("dateship", "DATESHIP"),
    ("serial", "SERIAL"),
    ("complete", "COMPLETE"),
    ("orderdate", "ORDERDATE"),
)


def _remap(row: dict, pairs: tuple) -> dict:
    return {uc: row[lc] for lc, uc in pairs if lc in row}


class _BomNavigation:
    """Build lookups only when a consumer actually navigates the retained BOM."""

    def __init__(self, records):
        self.records = records

    @cached_property
    def indexes(self):
        parents, components = defaultdict(list), defaultdict(list)
        for row in self.records:
            parents[row[0].strip().upper()].append(row)
            components[row[1].strip().upper()].append(row)
        return parents, components


class SnapshotReader:
    """Read core parts, BOMs, and Sales Orders from the SQLite snapshot."""

    AERIAL_PREFIXES = _AERIAL_PREFIXES

    def __init__(self, snapshot_db_path: str, local_db_path: str | None = None, *, readonly: bool = False):
        self.snapshot = SnapshotManager(snapshot_db_path, local_db_path=local_db_path, readonly=readonly)
        if not readonly:
            self.snapshot.init_schema()
        self._capture = ContextVar("source_capture", default=None)
        self._bom_index = ContextVar("captured_bom_index", default=None)
        self._indexed_capture = None

    @contextmanager
    def use_capture(self, capture):
        """Serve retained immutable input records without holding a transaction."""
        # The two indexes depend only on the immutable source tuple. A policy
        # change replaces the capture, without replacing 100k+ BOM records.
        # Keep a local reference so concurrent captures cannot swap our index.
        records = capture.bom_records
        index = self._indexed_capture
        if index is None or index.records is not records:
            index = self._indexed_capture = _BomNavigation(records)
        token = self._capture.set(capture)
        index_token = self._bom_index.set(index)
        try:
            yield
        finally:
            self._bom_index.reset(index_token)
            self._capture.reset(token)

    def get_snapshot_time(self):
        captured = self._capture.get()
        return captured.source_time if captured is not None else self.snapshot.get_snapshot_time()

    def is_stale(self):
        return self.snapshot.source_is_stale(self.get_snapshot_time())

    @contextmanager
    def planning_read(self):
        """Pin all source reads in one capture to a committed SQLite generation."""
        if self._capture.get() is not None:
            yield
            return
        conn = self.snapshot.conn
        owns_transaction = not conn.in_transaction
        if owns_transaction:
            conn.execute("BEGIN")
        try:
            yield
        finally:
            if owns_transaction:
                conn.rollback()  # This scope is strictly read-only.

    def cache_token(self) -> tuple:
        """Identify source changes inside the caller's pinned read scope.

        This is a cache invalidation token, not a durable historical version.
        Keep connection-specific SQLite metadata inside the replica adapter.
        """
        return (
            self.snapshot.get_snapshot_time(),
            self.snapshot.conn.total_changes,
            self.snapshot.conn.execute("PRAGMA data_version").fetchone()[0],
        )

    def get_part(self, partno: str) -> dict | None:
        captured = self._capture.get()
        if captured is not None:
            row = captured.part_records.get(partno.strip().upper())
            return dict(row) if row is not None else None
        row = self.snapshot.get_part(partno)
        return _remap(row, _PART_PAIRS) if row else None

    def get_parts_batch(self, partnos: list[str]) -> dict[str, dict]:
        """Batch-load parts from the current read-only snapshot."""
        if self._capture.get() is not None:
            return {pn.strip().upper(): row for pn in partnos if (row := self.get_part(pn)) is not None}
        return {pn: _remap(row, _PART_PAIRS) for pn, row in self.snapshot.get_parts_batch(partnos).items()}

    def get_all_parts(self) -> list[dict]:
        """Read stock facts from the same committed generation as the Sales Order demand."""
        if (captured := self._capture.get()) is not None:
            return [dict(row) for row in captured.part_records.values()]
        pairs = _PART_PAIRS
        # Retained generations are immutable. Preserve the original planning inputs
        # and identity when the older projection did not capture MAXQTY.
        if not self.snapshot.conn.execute("SELECT 1 FROM pragma_table_info('partmast') WHERE name='maxqty'").fetchone():
            pairs = tuple(pair for pair in pairs if pair[0] != "maxqty")
        columns = ", ".join(lc for lc, _ in pairs)
        keys = tuple(uc for _, uc in pairs)
        rows = self.snapshot.conn.execute(
            f"SELECT {columns} FROM {self.snapshot._parts_table} ORDER BY partno"
        ).fetchall()
        return [dict(zip(keys, row, strict=True)) for row in rows if str(row[0] or "").strip()]

    def get_planning_bom_rows(self):
        """Read only the four planning fields, without drawing/effectivity payloads."""
        if (captured := self._capture.get()) is not None:
            return [row[:4] for row in captured.bom_records]
        return self.snapshot.conn.execute(
            "SELECT bomno, partno, qtyper, itemno FROM bom ORDER BY bomno, itemno, id"
        ).fetchall()

    def get_all_bom_rows(self) -> tuple[tuple, ...]:
        """Capture ordered BOM occurrences in _BOM_PAIRS order without per-row dictionaries."""
        if (captured := self._capture.get()) is not None:
            return captured.bom_records
        columns = ", ".join(lower for lower, _ in _BOM_PAIRS)
        cursor = self.snapshot.conn.cursor()
        cursor.row_factory = None
        try:
            return tuple(cursor.execute(f"SELECT {columns} FROM bom ORDER BY bomno, itemno, id"))
        finally:
            cursor.close()

    def get_bom_parents(self, partno: str) -> list[dict]:
        """Return every source BOM occurrence that uses a component."""
        if self._capture.get() is not None:
            return [
                dict(zip(_BOM_KEYS, row, strict=True))
                for row in self._bom_index.get().indexes[1].get(partno.strip().upper(), ())
            ]
        return [_remap(row, _BOM_PAIRS) for row in self.snapshot.get_bom_parents(partno)]

    def get_bom_components(self, bomno: str, ref_date=None) -> list[dict]:
        if self._capture.get() is not None:
            rows = self._bom_index.get().indexes[0].get(bomno.strip().upper(), ())
            mapped = (dict(zip(_BOM_KEYS, row, strict=True)) for row in rows)
            return [row for row in mapped if self._effective(row, ref_date)]
        rows = self.snapshot.get_bom_components(bomno)
        results = []
        for r in rows:
            mapped = _remap(r, _BOM_PAIRS)
            if self._effective(mapped, ref_date):
                results.append(mapped)
        return results

    @staticmethod
    def _effective(row, ref_date):
        if not ref_date or (not row.get("EFFDTE") and not row.get("EFFENDDTE")):
            return True
        reference = _parse_date(ref_date)
        return reference is None or bom_line_effective(row.get("EFFDTE"), row.get("EFFENDDTE"), reference)

    def get_bom_components_batch(self, bomnos: list[str], ref_date=None) -> dict[str, list[dict]]:
        """Batch-load BOM components for multiple parent part numbers.

        Returns a dict mapping bomno -> list of remapped component dicts.
        """
        if self._capture.get() is not None:
            return {number.strip().upper(): self.get_bom_components(number, ref_date) for number in bomnos}
        raw = self.snapshot.get_bom_components_batch(bomnos)
        result: dict[str, list[dict]] = {}
        for bomno, rows in raw.items():
            components = []
            for r in rows:
                mapped = _remap(r, _BOM_PAIRS)
                if self._effective(mapped, ref_date):
                    components.append(mapped)
            result[bomno] = components
        return result

    def get_open_sales_orders(self) -> list[dict]:
        """Return ALL open sales order lines (both aerial and non-aerial)."""
        if (captured := self._capture.get()) is not None:
            return [dict(row) for row in captured.sales_records]
        rows = self.snapshot.get_open_sales_orders()
        return [_remap(r, _SALES_PAIRS) for r in rows]

    def validate_aerial(self, partno: str) -> bool:
        part = self.get_part(partno)
        return bool(part and part.get("PART_ASSY") == "A" and self.get_bom_components(partno))

    def search_assemblies(self, query: str, limit: int = 0) -> list[dict]:
        if self._capture.get() is None:
            return self.snapshot.search_assemblies(query, limit)
        matcher = SearchQuery(query)
        fields = ("partno", "descript", "part_assy", "parttype", "onhand", "area2qty")
        rows = [
            {field: part.get(field.upper()) for field in fields}
            for part in self._capture.get().part_records.values()
            if part.get("PART_ASSY") == "A" and matcher.matches(part.get("PARTNO"), part.get("DESCRIPT"))
        ]
        return rows[:limit] if limit > 0 else rows
