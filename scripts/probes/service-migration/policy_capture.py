"""Bound selected policy values inside an already admitted read transaction."""

from datetime import date, datetime
from uuid import UUID

from inventory_errors import InventoryError
from policy_reconciliation import FIELDS, MAX_ROWS, RETAINED_FIELDS, _capture, _encoded

MAX_BYTES = 16 * 1024 * 1024
PG_TYPES = {
    "uuid",
    "text",
    "integer",
    "bigint",
    "boolean",
    "real",
    "double precision",
    "timestamp with time zone",
    "timestamp without time zone",
}


def capture_policy(query, tables, *, source_id, postgres=False):
    """Read fixed allowlisted fields; no configuration or arbitrary SQL inputs."""
    result = {"schema": "companion-policy-capture-1", "sourceId": source_id, "tables": {}}
    total = 0
    for table, required in FIELDS.items():
        metadata = tables.get(table, {})
        if not metadata.get("present"):
            raise InventoryError("Policy capture requires every selected table")
        columns = [column["name"] for column in metadata["columns"]]
        allowed = set(required) | RETAINED_FIELDS[table]
        if not set(required).issubset(columns) or set(columns) - allowed:
            raise InventoryError("Policy capture schema requires explicit reconciliation")
        if metadata["rows"] > MAX_ROWS:
            raise InventoryError("Policy capture row bound exceeded")
        qualified = f'public."{table}"' if postgres else f'"{table}"'
        if postgres:
            if any(column["type"] not in PG_TYPES for column in metadata["columns"]):
                raise InventoryError("Policy capture column types require explicit reconciliation")
            # Reject oversized text on the server before transferring row
            # values. Selected built-in scalar casts cannot invoke custom types.
            lengths = "+".join(f"pg_catalog.octet_length(COALESCE(\"{column}\"::text,''))" for column in columns)
            size = next(iter(query(f"SELECT COALESCE(pg_catalog.sum({lengths}),0) FROM {qualified}")))[0]
            if size > MAX_BYTES - total:
                raise InventoryError("Policy capture byte bound exceeded")
        selection = ",".join(f'"{column}"' for column in columns)
        rows = query(f'SELECT {selection} FROM {qualified} ORDER BY "{required[0]}" LIMIT {MAX_ROWS + 1}')
        values = []
        for index, row in enumerate(rows):
            if index >= MAX_ROWS:
                raise InventoryError("Policy capture row bound exceeded")
            if len(row) != len(columns):
                raise InventoryError("Policy capture row shape differs from metadata")
            value = {
                key: cell.isoformat()
                if isinstance(cell, (date, datetime))
                else str(cell)
                if isinstance(cell, UUID)
                else cell
                for key, cell in zip(columns, row, strict=True)
            }
            total += len(_encoded(value))
            if total > MAX_BYTES:
                raise InventoryError("Policy capture byte bound exceeded")
            values.append(value)
        if len(values) != metadata["rows"]:
            raise InventoryError("Policy capture count differs from its read view")
        result["tables"][table] = values
    _capture(result)  # Duplicate identities and unsupported scalar shapes fail closed.
    return result
