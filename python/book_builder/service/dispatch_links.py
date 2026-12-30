"""Read-only job facts for Picking, planning and lead times. No movement or employee history is exposed."""

import json
from collections import defaultdict
from datetime import UTC

from .dispatch_repository import clock, restore_ledger
from .dispatch_values import DispatchRoute
from .systems import employee_systems, require_system


def _job(row):
    source = row["snapshot"]["source"]
    route = row["snapshot"]["route"]
    progress = row["progress"]
    timing = progress["timing"]
    accepted = progress["status"] == "approved"
    return {
        "job_id": row["job_id"],
        "version": str(row["version"]),
        "demand_id": source["demand"]["demand_id"],
        "sales_order": source["demand"]["sales_order"],
        "part_number": source["part_number"],
        "quantity": source["quantity"],
        "unit": source["unit"],
        "revision": source["revision"],
        "effective_revision": source["revision"],
        "generation_id": source["generation_id"],
        "bom_fingerprint": source["bom_fingerprint"],
        "policy_revision": source["policy_revision"],
        "build_on": source["build_on"],
        "required_on": source["required_on"],
        "routing_revision": route["revision"],
        "status": progress["status"],
        "released_at": row["released_at"].astimezone(UTC).isoformat().replace("+00:00", "Z"),
        # Only approved jobs qualify as completed samples. Do not include supervisor review time.
        "completed_at": progress["finished_at"] if accepted else None,
        "approved_at": progress["approved_at"] if accepted else None,
        "finished_at": progress["finished_at"],
        **timing,
        # Closed releases may predate whole-second balancing. Use the same
        # residual as the live job view without changing any recorded event.
        "waiting_seconds": timing["elapsed_seconds"] - timing["active_seconds"],
        "components": [
            {field: line[field] for field in ("line_id", "part_number", "quantity", "unit")}
            for line in source["components"]
        ],
        "operations": [
            {
                "operation_id": step["operation_id"],
                "name": plan["name"],
                "work_center": plan["work_center"],
                "depends_on": plan["depends_on"],
                "status": step["status"],
                "good": step["good"],
                "scrap": step["scrap"],
                "rework": step["rework"],
                "finished_at": step["finished_at"],
                "labor_seconds": step["labor_seconds"],
            }
            for plan, step in zip(route["operations"], progress["operations"], strict=True)
        ],
    }


def _released(connection, sid=None):
    where = "WHERE %s=ANY(assigned_sids) " if sid else ""
    rows = list(
        connection.execute(
            "SELECT job_id,version,released_at,snapshot,progress,assigned_sids,active_sids "
            "FROM companion_service.dispatch_current " + where + "ORDER BY required_on,released_at,job_id",
            (sid,) if sid else (),
        )
    )
    # Finished times are already capped at final output. Open work, including a
    # paused job's waiting time, must advance at one server instant per read.
    live = {row["job_id"]: row for row in rows if row["progress"]["finished_at"] is None}
    if live:
        journals = defaultdict(list)
        started = [key for key, row in live.items() if row["version"] > 1]
        if started:
            for event in connection.execute(
                "SELECT job_id,version,actor_sid,actor_name,occurred_at,action "
                "FROM companion_service.dispatch_events WHERE job_id=ANY(%s) AND version>1 ORDER BY job_id,version",
                (started,),
            ):
                key = event["job_id"]
                # A subsequent change cannot enter this read under READ COMMITTED.
                if event["version"] <= live[key]["version"]:
                    journals[key].append(event)
        as_of = clock(connection)
        for key, row in live.items():
            route = DispatchRoute.model_validate_json(json.dumps(row["snapshot"]["route"]))
            ledger = restore_ledger(row, route, journals[key])
            row["progress"] = ledger.progress(as_of).model_dump(mode="json")
    return [_job(row) for row in rows]


def list_released_jobs(connection, actor) -> list[dict]:
    """Within a validated service transaction, return this employee's releases or the supervisor's full list."""
    role = require_system(connection, actor, "dispatch")
    supervisor = "dispatch" in employee_systems(connection, actor, role).supervised
    return _released(connection, None if supervisor else actor.sid)


def released_jobs_for_system(connection) -> list[dict]:
    """Server use ONLY after a validated feature guard in this transaction. Never expose as a public route."""
    return _released(connection)
