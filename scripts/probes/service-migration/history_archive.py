"""Archive selected schedule and observation records without creating live work."""

from collections import Counter
from dataclasses import dataclass
from hashlib import sha256

from inventory_errors import InventoryError
from legacy_work_capture import _key
from policy_reconciliation import _encoded

# The first field is the stable identity. Source schema additions require review
# even when the table has no rows.
FIELDS = {
    "schedule_orders": (
        "id aerial_id sales_order model description ship_date mrp_date status created_at batch_id priority notes "
        "issued_at completed_at book_generated_at mrp_generated_at order_type parent_order_id hold_reason rework_days"
    ),
    "schedule_batches": "id name target_date status created_at released_at completed_at",
    "schedule_dependencies": "id predecessor_id successor_id type lag",
    "schedule_order_items": "id order_id part_number description quantity item_type lead_days status created_at",
    "schedule_order_notes": "id order_id content author created_at",
    "schedule_resources": "id name type capacity color",
    "schedule_task_lead_overrides": "task_id lead_days source updated_at",
    "schedule_tasks": (
        "id order_id part_number name type resource_id start_date end_date duration progress status sort_order "
        "created_at qty_required qty_completed"
    ),
    "schedule_config": "key value updated_at",
    "internal_due_dates": "sales_order due_date source notes updated_at",
    "inventory_changes": "id part_number field old_value new_value delta snapshot_time created_at",
    "inventory_observation_batches": (
        "batch_id origin_id replica_id prior_publication_id snapshot_time changes_json state "
        "created_at finished_at acknowledged_at"
    ),
    "report_schedules": "schedule_id template_ref frequency destinations recipients owner active created_at updated_at",
    "report_run_records": (
        "run_id schedule_id started_at completed_at outcome actor correlation_id data_snapshot_ref policy_hits failure_reason"
    ),
    "report_schedule_audit": "id schedule_id operation actor timestamp before_state after_state",
    "jobs": "id type priority status data result retry_count max_retries created_at updated_at started_at completed_at",
    "job_transitions": "id job_id from_state to_state metadata created_at",
    "purchase_orders": (
        "id po_number supplier part_number qty_ordered qty_received unit_price expected_date actual_date status "
        "blanket_po_id order_id notes created_at updated_at synced_from_pcmrp"
    ),
}
OPTIONAL = {
    "schedule_orders": {"updated_by", "version", "invoiced_at"},
    "jobs": {"idempotency_key", "parent_job_id"},
    "purchase_orders": {"source_line_id"},
}
LINKS = {
    "schedule_orders": {
        "batch_id": "schedule_batches",
        "parent_order_id": "schedule_orders",
    },
    "schedule_tasks": {
        "order_id": "schedule_orders",
        "resource_id": "schedule_resources",
    },
    "schedule_dependencies": {
        "predecessor_id": "schedule_tasks",
        "successor_id": "schedule_tasks",
    },
    "schedule_order_items": {"order_id": "schedule_orders"},
    "schedule_order_notes": {"order_id": "schedule_orders"},
    "schedule_task_lead_overrides": {"task_id": "schedule_tasks"},
    "report_run_records": {"schedule_id": "report_schedules"},
    "report_schedule_audit": {"schedule_id": "report_schedules"},
    "job_transitions": {"job_id": "jobs"},
    "purchase_orders": {
        "order_id": "schedule_orders",
        "blanket_po_id": "purchase_orders",
    },
}
MAX_ROWS = 40000
MAX_BYTES = 32 * 1024 * 1024
MAX_TEXT = 65_536
MAX_OBSERVATION_CHANGES_TEXT = 4 * 1024 * 1024


@dataclass(frozen=True)
class HistoryArchive:
    source_id: str
    read_view_id: str
    records: dict[tuple[str, str, str], bytes]
    findings: dict[str, int]


def _observation(row, snapshot):
    if row["state"] not in {"pending", "applied", "abandoned"}:
        raise InventoryError("Unknown legacy observation state")
    if row["state"] != "pending":
        return "retained-" + row["state"]
    if not snapshot or any(row[field] != snapshot[field] for field in ("origin_id", "replica_id")):
        return "unresolved-publication"
    if snapshot["publication_id"] == row["batch_id"]:
        return "published-on-retained-replica"
    if snapshot["publication_id"] == row["prior_publication_id"]:
        return "prior-publication-on-retained-replica"
    return "unresolved-publication"


def archive_history(source_id, read_view_id, tables, *, snapshot=None):
    """Retain scoped history, original keys and any missing links or outcomes.

    Missing tables are explicit and pending records never become instructions.
    Callers supply only records from their verified immutable read view.
    """
    if not isinstance(source_id, str) or not isinstance(read_view_id, str):
        raise InventoryError("Legacy history requires distinct source and read-view identities")
    _key(source_id)
    _key(read_view_id)
    if type(tables) is not dict or tables.keys() != FIELDS.keys():
        raise InventoryError("Legacy history table coverage differs")
    if snapshot is not None and (
        type(snapshot) is not dict
        or set(snapshot) != {"origin_id", "replica_id", "publication_id"}
        or any(
            type(value) is not str or not value or len(value) > 128
            for key, value in snapshot.items()
            if key != "publication_id" or value is not None
        )
    ):
        raise InventoryError("Invalid retained observation replica evidence")
    index = {}
    presence = {}
    for table, captured in tables.items():
        if captured is None:
            presence[table] = None
            continue
        if type(captured) is not dict or set(captured) != {"columns", "rows"}:
            raise InventoryError("Legacy history needs explicit field and row evidence")
        columns, rows = captured["columns"], captured["rows"]
        key, *fields = FIELDS[table].split()
        required = {key, *fields}
        if type(columns) is not list or any(type(field) is not str for field in columns):
            raise InventoryError("Legacy history fields require review")
        names = set(columns)
        if len(columns) != len(names) or not required <= names <= required | OPTIONAL.get(table, set()):
            raise InventoryError("Legacy history fields require review: " + table)
        if type(rows) is not list or len(index) + len(rows) > MAX_ROWS:
            raise InventoryError("Legacy history exceeds its row limit")
        if rows and table in {"jobs", "job_transitions"}:
            raise InventoryError("Legacy generic jobs require document and device reconciliation")
        presence[table] = sorted(names)
        for row in rows:
            if (
                type(row) is not dict
                or row.keys() != names
                or any(value is not None and type(value) not in (str, int, float, bool) for value in row.values())
            ):
                raise InventoryError("Legacy history row differs from its declared fields")
            if any(
                isinstance(value, str)
                and len(value) > (MAX_OBSERVATION_CHANGES_TEXT if field == "changes_json" else MAX_TEXT)
                for field, value in row.items()
            ):
                raise InventoryError("Legacy history cell exceeds its text limit")
            identity = (source_id, table, _key(row[key]))
            if identity in index:
                raise InventoryError("Duplicate legacy history identity")
            index[identity] = row
    records = {}
    findings = Counter()
    total = 0
    for identity, row in sorted(index.items()):
        table = identity[1]
        links = [
            (source_id, target, _key(row[field]))
            for field, target in LINKS.get(table, {}).items()
            if row[field] is not None and row[field] != ""
        ]
        missing = [link for link in links if link not in index]
        findings["missing-history-links"] += len(missing)
        observations = _observation(row, snapshot) if table == "inventory_observation_batches" else None
        if observations == "unresolved-publication":
            findings["unresolved-observation-publication"] += 1
        payload = _encoded(
            {
                "identity": identity,
                "values": row,
                "references": links,
                "missingReferences": missing,
                "observationEvidence": observations,
                "disposition": "archive-inactive",
            }
        )
        total += len(payload)
        if total > MAX_BYTES:
            raise InventoryError("Legacy history exceeds its byte limit")
        records[identity] = payload
    result = {name: count for name, count in findings.items() if count}
    records[source_id, "history_capture", "capture"] = _encoded(
        {
            "schema": "companion-legacy-history-capture-1",
            "sourceId": source_id,
            "readViewId": read_view_id,
            "tables": presence,
            "snapshotReplica": snapshot,
            "records": len(index),
            "findings": result,
            "recordsSha256": sha256(
                _encoded([(key, sha256(value).hexdigest()) for key, value in records.items()])
            ).hexdigest(),
            "automaticReplayAllowed": False,
        }
    )
    return HistoryArchive(source_id, read_view_id, records, result)
