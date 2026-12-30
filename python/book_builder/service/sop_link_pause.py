"""Hold exact releases whose saved child no longer matches the last approval."""

from .lean_values import LeanConflict

# The read index contains releases only. Keep historic ones in the check too.
# A task or an unfinished run can still point at an older approval.
_CHANGES = """
    SELECT DISTINCT a.procedure_id,a.revision,step->'link'->>'procedure_id' AS child,live.latest
    FROM companion_service.sop_read_subjects a
    JOIN companion_service.lean_procedures p USING(procedure_id,revision)
    CROSS JOIN LATERAL jsonb_array_elements(p.content->'steps') step
    CROSS JOIN LATERAL (
        SELECT max(b.revision) AS latest FROM companion_service.sop_read_subjects b
        WHERE b.procedure_id=step->'link'->>'procedure_id'
    ) live
    WHERE cardinality(a.children)>0 AND step->'link'->>'procedure_id' IS NOT NULL
      AND live.latest::text IS DISTINCT FROM step->'link'->>'revision'
"""


def paused(db, revisions):
    from .sop_access import approval_policy

    if not revisions or not approval_policy(db).pause_changed_links:
        return set()
    rows = db.execute(
        _CHANGES
        + """
        AND (a.procedure_id,a.revision) IN (SELECT * FROM unnest(%s::text[],%s::bigint[]))
        """,
        ([key for key, _ in revisions], [int(version) for _, version in revisions]),
    )
    return {(r["procedure_id"], str(r["revision"])) for r in rows}


def require_current(db, key, revision):
    if paused(db, [(key, revision)]):
        raise LeanConflict("sop_link")


def impact(db):
    """Bind the review to each changed child and open job, without returning any names."""
    rows = db.execute(_CHANGES + " ORDER BY a.procedure_id,a.revision,child").fetchall()
    versions = sorted({(row["procedure_id"], row["revision"]) for row in rows})
    if not versions:
        return {}, []
    args = ([key for key, _ in versions], [revision for _, revision in versions])
    starts = db.execute(
        """
        SELECT s.start_id FROM companion_service.sop_starts s
        WHERE (s.procedure_id,s.revision) IN (SELECT * FROM unnest(%s::text[],%s::bigint[]))
          AND NOT EXISTS (
            SELECT 1 FROM companion_service.lean_records r WHERE r.details ? 'start_id'
              AND r.details->>'start_id'=s.start_id
          )
        ORDER BY s.start_id
        """,
        args,
    ).fetchall()
    tasks = db.execute(
        """
        SELECT p.task_id,d.due_on::text AS due,e.event
        FROM companion_service.lean_task_plans p JOIN companion_service.lean_task_dates d USING(task_id)
        LEFT JOIN LATERAL (
            SELECT event,action FROM companion_service.lean_task_events
            WHERE task_id=d.task_id AND due_on=d.due_on ORDER BY event DESC LIMIT 1
        ) e ON true
        WHERE (p.procedure_id,p.revision) IN (SELECT * FROM unnest(%s::text[],%s::bigint[]))
          AND coalesce(e.action,'') NOT IN ('done','cancelled')
        ORDER BY p.task_id,d.due_on
        """,
        args,
    ).fetchall()
    counts = {"link_revisions": len(versions), "linked_starts": len(starts), "linked_tasks": len(tasks)}
    return counts, [rows, starts, tasks]
