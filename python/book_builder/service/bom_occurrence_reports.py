"""Recheck the exact occurrence chain for a dated operation preview or shortage lookup."""

import json
from itertools import groupby

from .bom_dispatch_evidence import operation_options, routed_jobs
from .bom_editor import source_structure
from .bom_occurrence import active_instructions, resolve_occurrence, visible_events
from .bom_occurrence_values import OccurrenceScope
from .bom_substitutes import substitute_rows
from .bom_workspace import BomProblem, reject, revision


def _scope_groups(db, query):
    if query.action == "operation_sheet":
        where = "parent_part_number=%s AND source_revision=%s AND revision=%s AND details->'instruction' IS NOT NULL"
        params = (query.parent_part_number, query.source_revision, query.revision)
    else:
        where = "revision=0 AND details->'scope'->>'component'=%s AND details->'alternative' IS NOT NULL"
        params = (query.part_number,)
    rows = db.execute(
        "SELECT details FROM companion_service.bom_workspace_events WHERE left(action,11)='occurrence_' AND "
        + where
        + " ORDER BY details->>'scope_hash',(details->>'sequence')::int LIMIT 2001",
        params,
    ).fetchall()
    if len(rows) > 2000:
        reject(400, "bom_analysis_limit")
    for digest, group in groupby((r["details"] for r in rows), key=lambda d: d["scope_hash"]):
        records_for_path = list(group)
        scope = OccurrenceScope.model_validate_json(json.dumps(records_for_path[0]["scope"]))
        yield digest, scope, records_for_path


def read_applicable(db, reader, query, actor=None):
    sheet = query.action == "operation_sheet"
    choices = {}
    if sheet:
        source = source_structure(reader, query.parent_part_number, analysis_only=True)
        if (
            not source
            or source[0]["source_fingerprint"] != query.source_fingerprint
            or source[0]["source_revision"] != query.source_revision
        ):
            reject()
        if query.revision:
            root = revision(db, query.parent_part_number, query.source_revision)
            if not root or root["revision"] != query.revision or root["source_fingerprint"] != query.source_fingerprint:
                reject()
        choices = {c.occurrence_path: c for c in query.branch_choices}
        if len(choices) != len(query.branch_choices):
            reject(400, "invalid")
    rows, unresolved = [], 0
    groups = list(_scope_groups(db, query))
    job_ids = {
        routing["job_id"]
        for _, _, events in groups
        for event in events
        if sheet and (routing := event["instruction"].get("routing"))
    }
    jobs = routed_jobs(db, actor, query, job_ids=job_ids) if job_ids else []
    visible = {job["job_id"] for job in jobs}
    for digest, scope, events in groups:
        if job_ids:
            events = [
                event
                for event in events
                if not event["instruction"].get("routing") or event["instruction"]["routing"]["job_id"] in visible
            ]
            if not events:
                continue
        # A shortage lookup may only present applicable captured alternatives. A sheet may
        # include an explicitly chosen Preliminary child, never borrow another branch's choice.
        selected = [choices.get(scope.occurrence_path[:i]) for i in range(1, len(scope.occurrence_path))]
        if tuple(c.revision if c else 0 for c in selected) != scope.branch_revisions:
            continue
        try:
            occurrence = resolve_occurrence(db, reader, scope)
        except BomProblem:
            unresolved += 1
            continue
        if occurrence.scope_hash != digest or any(
            c and c.part_number != occurrence.path[i] for i, c in enumerate(selected, 1)
        ):
            unresolved += 1
            continue
        if not occurrence.applies(query.as_of):
            continue
        context = dict(path=occurrence.path, positions=occurrence.positions, versions=occurrence.versions)
        if sheet:
            if jobs and any(event["instruction"].get("routing") for event in events):
                events = visible_events(events, operation_options(jobs, scope, occurrence))
            rows.extend(context | {"instruction": ref} for ref in active_instructions(events).values())
        else:
            for item in substitute_rows(db, reader, occurrence, events, query.as_of):
                if item["applies"]:
                    rows.append(context | {"alternative": item})
                elif item["status"] == "approved" and item["effective_from"] <= query.as_of.isoformat() <= (
                    item["effective_to"] or "9999-12-31"
                ):
                    unresolved += 1
    rows.sort(key=lambda row: (row["path"][0], row["positions"]))
    return dict(action=query.action, rows=rows, unresolved=unresolved)
