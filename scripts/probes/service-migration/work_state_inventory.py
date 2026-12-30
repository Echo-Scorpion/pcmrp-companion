"""Fixed history counts and queue-state aggregates, never replay instructions."""

from inventory_errors import InventoryError

WORK_TABLES = (
    "print_log",
    "work_order_items",
    "work_order_bundles",
    "work_order_audit",
    "work_order_print_jobs",
    "work_order_coverage_ledger",
    "override_history",
    "status_history",
    "inventory_transactions",
    "inventory_state",
    "sync_log",
    "sync_retry",
    "sync_lock",
    "rename_queue",
    "morning_queue_completions",
    "report_schedules",
    "report_run_records",
    "report_schedule_audit",
)
STATE_COLUMNS = {
    "print_log": "status",
    "work_order_items": "handoff_status",
    "work_order_print_jobs": "status",
    "rename_queue": "status",
    "report_run_records": "outcome",
}
# Labels are observations, not an assertion that a spooler completed a job.
# Unrecognized values are counted without exporting arbitrary stored strings.
STATE_LABELS = (
    "pending",
    "queued",
    "running",
    "printing",
    "submitted",
    "sent",
    "printed",
    "completed",
    "failed",
    "cancelled",
    "canceled",
    "blocked",
    "handed_off",
    "in_production",
    "success",
)


def summarize_work_state(execute, tables, *, postgres=False):
    """Use the caller's admitted read view; return only counts and fixed labels."""
    states = {}
    for table, column in STATE_COLUMNS.items():
        metadata = tables[table]
        if not metadata["present"]:
            states[table] = {"available": False, "reason": "table-absent"}
            continue
        columns = {item["name"]: item for item in metadata["columns"]}
        if column not in columns:
            states[table] = {"available": False, "reason": "state-column-absent"}
            continue
        info = columns[column]
        if postgres and (info["type"] not in ("text", "character varying") or info["generated"]):
            raise InventoryError("Work-state column requires separate type reconciliation")
        if not postgres and (info["type"].upper() != "TEXT" or info["hiddenOrGenerated"]):
            raise InventoryError("Work-state column requires separate type reconciliation")
        # Every identifier/label is a fixed module constant. Exact binary/C
        # collation prevents a source's case-insensitive collation hiding drift.
        value = f'"{column}" COLLATE ' + ('"C"' if postgres else "BINARY")
        terms = [f"count(CASE WHEN {value} = '{label}' THEN 1 END)" for label in STATE_LABELS]
        terms.append(f'count(CASE WHEN "{column}" IS NULL THEN 1 END)')
        relation = f'ONLY public."{table}"' if postgres else f'"{table}"'
        counts = execute(f"SELECT {', '.join(terms)} FROM {relation}").fetchone()
        other = metadata["rows"] - sum(counts)
        if other < 0:
            raise InventoryError("Work-state counts disagree with the admitted read view")
        states[table] = {
            "available": True,
            "column": column,
            "counts": dict(zip(STATE_LABELS, counts[:-1], strict=True)),
            "nullCount": counts[-1],
            "otherCount": other,
        }
    return {
        "schema": "companion-work-state-inventory-1",
        "states": states,
        "transferReady": False,
        "automaticReplayAllowed": False,
        "limitation": "Aggregate legacy labels are not submission receipts or complete work/artifact reconciliation",
    }
