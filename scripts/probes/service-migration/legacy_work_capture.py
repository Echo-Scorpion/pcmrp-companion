"""Bounded read-only capture of the unused legacy work-order history.

Preserve source rows and references for later reconciliation. No resource paths
are opened, no status is upgraded to physical-print evidence and nothing is
admitted to an active queue. The caller supplies an already admitted read view.
"""

import json
from datetime import date, datetime
from hashlib import sha256

from inventory_errors import InventoryError

MAX_ROWS = 20000
MAX_BYTES = 16 * 1024 * 1024
MAX_TEXT = 65536
TABLE_FIELDS = {
    "work_order_items": (
        "work_order_id",
        "order_ref",
        "aerial_id",
        "description",
        "qty_requested",
        "qty_queued",
        "qty_printed",
        "handoff_status",
        "bundle_id",
        "sort_order",
        "created_at",
        "updated_at",
        "source_type",
        "unit_part_number",
        "demand_part_number",
        "book_run_id",
    ),
    "work_order_bundles": ("bundle_id", "name", "created_at", "created_by"),
    "work_order_audit": (
        "id",
        "correlation_id",
        "operation",
        "actor",
        "timestamp",
        "work_order_id",
        "bundle_id",
        "before_state",
        "after_state",
    ),
    "work_order_print_jobs": (
        "job_id",
        "printer_name",
        "staple_enabled",
        "status",
        "work_order_ids",
        "correlation_id",
        "created_at",
        "updated_at",
    ),
}
PG_TYPES = {
    "text",
    "integer",
    "bigint",
    "boolean",
    "timestamp with time zone",
    "timestamp without time zone",
    "jsonb",
}


def _key(value):
    if type(value) is int and value >= 0:
        return str(value)
    if isinstance(value, str) and value.strip() and len(value) <= 256:
        return value
    raise InventoryError("Legacy work identity is invalid")


def _cell(value):
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if value is None or type(value) in (bool, int):
        return value
    if isinstance(value, str) and len(value) <= MAX_TEXT:
        return value
    # The sole JSON field is a list of work-order IDs, not arbitrary objects.
    if isinstance(value, list) and len(value) <= MAX_ROWS:
        for item in value:
            _key(item)
        return list(value)
    raise InventoryError("Legacy work cell requires explicit reconciliation")


def _references(source_id, table, row):
    references = []
    for column, target in (
        ("work_order_id", "work_order_items"),
        ("bundle_id", "work_order_bundles"),
    ):
        if column in row and table != target and row[column] not in (None, ""):
            references.append([source_id, target, _key(row[column])])
    if table == "work_order_print_jobs":
        value = row["work_order_ids"]
        try:
            values = json.loads(value) if isinstance(value, str) else value
        except (ValueError, RecursionError) as exc:
            raise InventoryError("Legacy print references are not a bounded ID list") from exc
        if values is None:
            return references, ["print-membership-absent"]
        if not isinstance(values, list) or len(values) > MAX_ROWS:
            raise InventoryError("Legacy print references are not a bounded ID list")
        keys = [_key(key) for key in values]
        if len(set(keys)) != len(keys):
            raise InventoryError("Legacy print membership has ambiguous duplicate identities")
        references.extend([source_id, "work_order_items", key] for key in keys)
    return references, []


def capture_legacy_work(query, tables, *, source_id, read_view_id, postgres=False):
    """Capture only fixed legacy tables, retaining exact cells and missing tables."""
    if not isinstance(source_id, str) or not source_id.strip() or len(source_id) > 128:
        raise InventoryError("Legacy work capture needs a bounded source identity")
    if not isinstance(read_view_id, str) or not read_view_id.strip() or len(read_view_id) > 128:
        raise InventoryError("Legacy work capture needs a bounded read-view identity")
    result = {
        "schema": "companion-legacy-work-capture-2",
        "sourceId": source_id,
        "readViewId": read_view_id,
        "tables": {},
        "disposition": "archive-inactive",
        "transferReady": False,
        "automaticReplayAllowed": False,
        "limitation": "Legacy labels and row references are not physical-print receipts or retained PDF verification",
    }
    total_rows = total_bytes = 0
    for table, fields in TABLE_FIELDS.items():
        metadata = tables.get(table)
        if not isinstance(metadata, dict) or type(metadata.get("present")) is not bool:
            raise InventoryError("Legacy work table presence was not inspected")
        if metadata["present"] is False:
            result["tables"][table] = {"present": False}
            continue
        columns = metadata["columns"]
        names = [column["name"] for column in columns]
        if len(set(names)) != len(names) or set(names) != set(fields):
            raise InventoryError("Legacy work schema requires explicit reconciliation")
        if any(
            column["type"] not in PG_TYPES or column.get("generated")
            if postgres
            else column["type"].upper() not in {"TEXT", "INTEGER"} or column.get("hiddenOrGenerated")
            for column in columns
        ):
            raise InventoryError("Legacy work types require explicit reconciliation")
        count = metadata["rows"]
        if type(count) is not int or count < 0 or total_rows + count > MAX_ROWS:
            raise InventoryError("Legacy work row bound exceeded")
        relation = f'ONLY public."{table}"' if postgres else f'"{table}"'
        if postgres:
            lengths = "+".join(f"pg_catalog.octet_length(COALESCE(\"{column}\"::text,''))" for column in fields)
            size = next(iter(query(f"SELECT COALESCE(pg_catalog.sum({lengths}),0) FROM {relation}")))[0]
            if size > MAX_BYTES - total_bytes:
                raise InventoryError("Legacy work byte bound exceeded")
        selection = ",".join(f'"{column}"' for column in fields)
        json_columns = [column["name"] for column in columns if postgres and column["type"] == "jsonb"]
        # psycopg decodes SQL NULL and JSONB null to None; retain their difference
        # in the same read view without changing the decoded original cell.
        selection += "".join(f',"{column}" IS NULL' for column in json_columns)
        captured, identities = [], set()
        for cells in query(f'SELECT {selection} FROM {relation} ORDER BY "{fields[0]}" LIMIT {MAX_ROWS + 1}'):
            total_rows += 1
            if total_rows > MAX_ROWS or len(cells) != len(fields) + len(json_columns):
                raise InventoryError("Legacy work row bound or shape differs from its read view")
            null_markers = cells[len(fields) :]
            if any(type(marker) is not bool for marker in null_markers):
                raise InventoryError("Legacy work JSON null discriminator is invalid")
            row = {key: _cell(cell) for key, cell in zip(fields, cells[: len(fields)], strict=True)}
            key = _key(row[fields[0]])
            if key in identities:
                raise InventoryError("Legacy work has duplicate source identities")
            identities.add(key)
            references, reference_issues = _references(source_id, table, row)
            record = {
                "identity": [source_id, table, key],
                "values": row,
                "references": references,
                "referenceIssues": reference_issues,
                "sqlNullJsonFields": [key for key, marker in zip(json_columns, null_markers, strict=True) if marker],
            }
            digest = sha256()
            for chunk in json.JSONEncoder(sort_keys=True, separators=(",", ":"), allow_nan=False).iterencode(record):
                total_bytes += len(chunk)  # ASCII escaping makes character and byte counts equal.
                if total_bytes > MAX_BYTES:
                    raise InventoryError("Legacy work byte bound exceeded")
                digest.update(chunk.encode("ascii"))
            captured.append({**record, "sha256": digest.hexdigest()})
        if len(captured) != count:
            raise InventoryError("Legacy work count differs from its read view")
        result["tables"][table] = {"present": True, "records": captured}
    return result
