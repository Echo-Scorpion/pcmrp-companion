"""Read only the current Companion links verified against a visible, immutable job."""

from itertools import groupby

from .bom_dispatch_evidence import steps_by_line
from .bom_editor import _digest
from .bom_occurrence import active_instructions
from .bom_values import EngineeringBomLine
from .bom_workspace import reject


def routed_records(db, parent, jobs):
    """Batch only the release IDs returned by visible_jobs. Never include typed previews."""
    if not jobs:
        return {}
    rows = db.execute(
        "SELECT details FROM companion_service.bom_workspace_events "
        "WHERE parent_part_number=%s AND revision=0 AND left(action,11)='occurrence_' "
        "AND details->'instruction'->'routing'->>'job_id'=ANY(%s) "
        "ORDER BY details->>'scope_hash',(details->>'sequence')::int LIMIT 2001",
        (parent, [job["job_id"] for job in jobs]),
    ).fetchall()
    if len(rows) > 2000:
        reject(400, "bom_analysis_limit")
    result = {}
    for row in rows:
        details = row["details"]
        result.setdefault(details["instruction"]["routing"]["job_id"], []).append(details)
    return result


def _released_occurrences(job):
    """Rebuild the direct occurrence identity from the release, independent of today's part master."""
    source = job["source"]
    parent = source["part_number"]
    series = source["revision"]
    assigned = steps_by_line(job)
    index = {}
    for position, record in enumerate(source["components"], 1):
        line_id = record["line_id"]
        if not record["unit"] or line_id not in assigned:
            continue
        line = EngineeringBomLine(
            line_id=line_id,
            part_number=record["part_number"],
            item_number=record["item_number"],
            quantity=float(record["per_assembly"]),
            reference=record["instruction"],
            effective_from=record.get("effective_from"),
            effective_to=record.get("effective_to"),
        )
        facts = [(parent, series, 0, source["bom_fingerprint"], line.model_dump())]
        signature = _digest([facts, record["unit"]])
        context = dict(
            path=[parent, line.part_number],
            positions=[position],
            versions=[f"Release {series or 'unconfirmed'}"],
        )
        index[signature] = context, assigned[line_id]
    return index


def job_instructions(job, events):
    if not events:
        return [], False
    occurrences = _released_occurrences(job)
    rows, unresolved = [], False
    for signature, group in groupby(events, key=lambda event: event["scope_hash"]):
        context, options = occurrences.get(signature, (None, []))
        for ref in active_instructions(group).values():
            if ref.get("routing") not in options or ref["operation"] != ref["routing"]["name"]:
                unresolved = True
                continue
            rows.append(context | {"instruction": ref})
    rows.sort(key=lambda row: (row["instruction"]["routing"]["operation_id"], row["positions"]))
    return rows, unresolved
