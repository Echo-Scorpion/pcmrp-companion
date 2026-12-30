"""Compare explicit policy captures without choosing authority or writing data.

Captures and results may contain operational identifiers and belong in private
evidence. This pure comparison does not open a database, resolve a filesystem
reference, repair a row, infer defaults, or grant migration acceptance.
"""

from __future__ import annotations

import hashlib
import json

from inventory_errors import InventoryError

MAX_ROWS = 20000
FIELDS = {
    "overrides": ("part_number", "ticket_type", "has_print", "print_file", "locate", "notes", "is_raw_material"),
    "part_types": (
        "name",
        "color",
        "description",
        "sort_order",
        "is_work_order",
        "is_builtin",
        "show_in_production_orders",
        "show_in_shipout",
        "default_lead_time_days",
    ),
    "part_lead_overrides": ("part_number", "lead_days"),
}
# These still enter the full capture hash and are reported for disposition.
# Their absence/difference must not make timestamps choose business authority.
RETAINED_FIELDS = {
    "overrides": {"updated_at", "updated_by", "version", "post_process", "post_process_lead_days"},
    "part_types": {"show_in_mrp"},
    "part_lead_overrides": {"updated_at"},
}
BOOLEAN_FIELDS = {
    "has_print",
    "is_raw_material",
    "is_work_order",
    "is_builtin",
    "show_in_production_orders",
    "show_in_shipout",
}
TEXT_FIELDS = {"ticket_type", "print_file", "locate", "notes", "color", "description"}


def _encoded(value):
    try:
        return json.dumps(value, sort_keys=True, ensure_ascii=True, separators=(",", ":"), allow_nan=False).encode()
    except (TypeError, ValueError) as exc:
        raise InventoryError("Policy capture must contain finite JSON values") from exc


def _hash(value):
    return hashlib.sha256(_encoded(value)).hexdigest()


def _capture(capture):
    if not isinstance(capture, dict) or set(capture) != {"schema", "sourceId", "tables"}:
        raise InventoryError("Policy capture envelope is invalid")
    if capture["schema"] != "companion-policy-capture-1":
        raise InventoryError("Policy capture schema is unsupported")
    source = capture["sourceId"]
    if not isinstance(source, str) or not source.strip() or len(source) > 128:
        raise InventoryError("Policy capture requires a bounded source identity")
    tables = capture["tables"]
    if not isinstance(tables, dict) or set(tables) != set(FIELDS):
        raise InventoryError("Every policy table must be explicitly captured")
    indexed, findings, retained = {}, [], {}
    for table, fields in FIELDS.items():
        rows = tables[table]
        if not isinstance(rows, list) or len(rows) > MAX_ROWS:
            raise InventoryError("Policy capture row bound exceeded")
        indexed[table], retained[table] = {}, set()
        for row in rows:
            if not isinstance(row, dict) or not set(fields).issubset(row):
                raise InventoryError("Policy row omits required fields")
            identity = row[fields[0]]
            if not isinstance(identity, str) or not identity.strip() or len(identity) > 256:
                raise InventoryError("Policy row identity is invalid")
            # Match current part-number identity; preserve exact Part Type labels
            # in values and detect ambiguous case/space spellings independently.
            key = identity.strip().upper()
            if key in indexed[table]:
                raise InventoryError("Policy capture has duplicate normalized identities")
            unknown = set(row) - set(fields) - RETAINED_FIELDS[table]
            if unknown:
                raise InventoryError("Policy row contains unclassified fields")
            retained[table].update(set(row) & RETAINED_FIELDS[table])
            values = {field: row[field] for field in fields}
            if table != "part_types":
                values[fields[0]] = key
            for field in TEXT_FIELDS & set(fields):
                if values[field] is not None and not isinstance(values[field], str):
                    raise InventoryError("Policy text field is invalid")
            if table == "part_types" and type(values["sort_order"]) is not int:
                raise InventoryError("Policy sort order is invalid")
            for field in BOOLEAN_FIELDS & set(fields):
                value = values[field]
                if value is not None:
                    if type(value) not in (int, bool) or value not in (0, 1):
                        raise InventoryError("Policy boolean is invalid")
                    values[field] = bool(value)
            _encoded(row)
            indexed[table][key] = values
    type_names = {row["name"] for row in tables["part_types"]}
    for key, row in indexed["overrides"].items():
        if row["ticket_type"] is not None and row["ticket_type"] not in type_names:
            findings.append({"table": "overrides", "key": key, "reason": "unknown-part-type"})
    for table, field in (("part_lead_overrides", "lead_days"), ("part_types", "default_lead_time_days")):
        for key, row in indexed[table].items():
            # Existing part overrides are REAL and Planning selects only
            # positive values. Preserve fractions and nonpositive values here;
            # a comparison must not replace them with integer pilot policy.
            numeric_types = (int, float) if table == "part_lead_overrides" else (int,)
            if type(row[field]) not in numeric_types:
                findings.append({"table": table, "key": key, "reason": "invalid-lead-days"})
    return indexed, findings, {table: sorted(fields) for table, fields in retained.items()}


def compare_policy(shared, local):
    """Return comparisons with source-qualified identity; never pick a winner."""
    shared_rows, shared_findings, shared_retained = _capture(shared)
    local_rows, local_findings, local_retained = _capture(local)
    if shared["sourceId"] == local["sourceId"]:
        raise InventoryError("Policy captures require distinct source identities")
    comparisons = []
    for table in FIELDS:
        for key in sorted(shared_rows[table].keys() | local_rows[table].keys()):
            left, right = shared_rows[table].get(key), local_rows[table].get(key)
            if left is None:
                state, differences = "local-only", []
            elif right is None:
                state, differences = "shared-only", []
            else:
                differences = [
                    field
                    for field in FIELDS[table]
                    if isinstance(left[field], bool) != isinstance(right[field], bool) or left[field] != right[field]
                ]
                state = "conflict" if differences else "same-business-values"
            comparisons.append(
                {
                    "table": table,
                    "key": key,
                    "state": state,
                    "differentFields": differences,
                    "sharedIdentity": [shared["sourceId"], table, key] if left is not None else None,
                    "localIdentity": [local["sourceId"], table, key] if right is not None else None,
                }
            )
    return {
        "schema": "companion-policy-comparison-1",
        "captures": {"shared": _hash(shared), "local": _hash(local)},
        "comparisons": comparisons,
        "findings": {"shared": shared_findings, "local": local_findings},
        "retainedFields": {"shared": shared_retained, "local": local_retained},
        "transferReady": False,
        "limitation": "Policy values only; authority, retained fields/history, resources, jobs and source cut remain unreconciled",
    }
