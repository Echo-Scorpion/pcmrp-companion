"""Company-wide engineering inbox built from immutable submissions and their lifecycle events."""

from pcmrp.production_planning import planning_as_of_date
from pcmrp.search import SearchQuery

from .bom_compare import differences
from .bom_design import assigned_design_type, first_bom_intent
from .bom_editor import source_structure
from .bom_items import approved_lines, proposal_lines
from .bom_revision_history import RevisionLabels, actor_display_name
from .bom_routing import historical_slots, slots
from .bom_workspace import REVIEW, last_event, reject, revision


def _entries(db, q):
    """A newer working save does not erase a submission. A newer approval supersedes it."""
    exact = q.action == "review_detail"
    restrict = "AND (parent_part_number,source_revision,revision)=(%s,%s,%s)" if exact else ""
    args = [list(REVIEW)]
    if exact:
        args.extend((q.parent_part_number, q.source_revision, q.revision))
    return db.execute(
        f"""
        WITH last_state AS (
          SELECT DISTINCT ON (parent_part_number,source_revision,revision)
                 parent_part_number,source_revision,revision,status,details,saved_at
          FROM companion_service.bom_workspace_events
          WHERE action=ANY(%s) {restrict}
          ORDER BY parent_part_number,source_revision,revision,saved_at DESC,event_id DESC
        )
        SELECT e.parent_part_number,e.source_revision,e.revision,e.status,e.details,e.saved_at AS stage_at,
               r.source_fingerprint,r.source->>'description' AS description,
               s.event_id,s.saved_at,s.actor_sid,s.details->>'reason' AS reason,s.details->>'actor_name' AS submitted_name,p.account_name,p.role
        FROM last_state e
        JOIN companion_service.preliminary_bom_revisions r USING(parent_part_number,source_revision,revision)
        JOIN LATERAL (
          SELECT event_id,saved_at,actor_sid,details FROM companion_service.bom_workspace_events
          WHERE (parent_part_number,source_revision,revision)=(e.parent_part_number,e.source_revision,e.revision)
            AND action='submit' ORDER BY saved_at DESC,event_id DESC LIMIT 1
        ) s ON true
        JOIN companion_service.principals p ON p.sid=s.actor_sid
        WHERE e.status IN ('submitted','approved')
          AND NOT EXISTS (
            SELECT 1 FROM companion_service.bom_workspace_events a
            WHERE a.parent_part_number=e.parent_part_number AND a.source_revision=e.source_revision
              AND a.revision>e.revision AND a.action='approve'
          )
        ORDER BY s.saved_at,e.parent_part_number,e.source_revision,e.revision
        """,
        args,
    ).fetchall()


def _entry(r, labels, today):
    parent, series, index = r["parent_part_number"], r["source_revision"], r["revision"]
    scope = r["details"]
    return dict(
        parent_part_number=parent,
        source_revision=series,
        revision=index,
        revision_label=labels.current(parent, series, index),
        description=r["description"] or "",
        status=r["status"],
        submission_id=str(r["event_id"]),
        source_fingerprint=r["source_fingerprint"],
        reason=r["reason"] or "",
        submitted_by=r["submitted_name"] or actor_display_name(r["actor_sid"], r["account_name"], r["role"]),
        submitted_at=r["saved_at"].isoformat(),
        effective_date=scope["effective_date"],
        serial_scope=scope.get("serial_scope", ""),
        release_due=scope["effective_date"] <= today,
    )


def _comparison(db, reader, q, entry, labels):
    from .bom_routine_delivery import delivery_state
    from .ecn_corrections import bom_corrections, occurrences
    from .ecn_declines import reviews_after_decline

    number, series, index = q.parent_part_number, q.source_revision, q.revision
    saved = revision(db, number, series, index)
    source = saved["source"]
    previous = db.execute(
        """
        SELECT r.*,e.details FROM companion_service.bom_workspace_events e
        JOIN companion_service.preliminary_bom_revisions r USING(parent_part_number,source_revision,revision)
        WHERE e.parent_part_number=%s AND e.source_revision=%s AND e.action='approve' AND e.revision<%s
        ORDER BY e.revision DESC,e.saved_at DESC,e.event_id DESC LIMIT 1
        """,
        (number, series, index),
    ).fetchone()
    if previous:
        before, before_note = approved_lines(previous, previous), previous["header_comment"] or ""
        before_routing = historical_slots(db, number, series, previous)
        before_description = previous["source"].get("description", "")
        baseline = "Approved revision " + labels.current(number, series, previous["revision"])
    else:
        before, before_note = source["source_lines"], source.get("source_comment") or ""
        before_routing = slots(source.get("source_routing"))
        before_description = "" if source.get("new_design") else source.get("description", "")
        baseline = "New assembly" if source.get("new_design") else "Saved pc/MRP source"
    if entry["status"] == "approved":
        approval = last_event(db, number, series, index, ("approve",))
        proposed = approved_lines(saved, approval)
    else:
        proposed = proposal_lines(saved, reader.numeric_items)
    live = source_structure(reader, number)
    first = first_bom_intent(db, number, series, index)
    before_kind = first["before"]["part_kind"] if first else None
    before_type = first["before"]["part_type"] if first and first["assigned_type"] else None
    master_changed = False
    if first:
        from .part_ecn import source_master

        master_changed = source_master(reader, number)[1] != first["fingerprint"]
    return dict(
        action="review_detail",
        corrections=bom_corrections(db, saved),
        **({"decline_reviews": check} if (check := reviews_after_decline(db, saved)) else {}),
        occurrences=occurrences(saved) if entry["status"] == "submitted" else [],
        before_part_kind=before_kind if before_kind == "P" else None,
        after_part_kind="A" if before_kind == "P" else None,
        before_part_type=before_type,
        after_part_type=first["assigned_type"] if first and first["assigned_type"] else None,
        entry=entry,
        routine_delivery=delivery_state(db, entry),
        line_count=len(saved["lines"]),
        baseline_label=baseline,
        before_description=before_description,
        after_description=entry["description"],
        new_assembly_unit=source.get("unit") if source.get("new_design") else None,
        new_assembly_part_type=assigned_design_type(db, number) if source.get("new_design") else None,
        source_changed=master_changed
        or not live
        or live[0]["source_revision"] != series
        or live[0]["source_fingerprint"] != saved["source_fingerprint"],
        comparison=dict(
            action="compare",
            rows=differences(before, proposed),
            before_comment=before_note,
            after_comment=saved["header_comment"] or "",
            before_routing=before_routing,
            after_routing=historical_slots(db, number, series, saved),
        ),
    )


def read_queue(db, reader, q):
    rows = _entries(db, q)
    labels = RevisionLabels(db, {r["parent_part_number"] for r in rows})
    today = planning_as_of_date()
    entries = [_entry(r, labels, today) for r in rows]
    if q.action == "review_detail":
        if not entries:
            reject()
        return _comparison(db, reader, q, entries[0], labels)
    submitted = sum(e["status"] == "submitted" for e in entries)
    matcher = SearchQuery(q.query)
    matches = [
        e
        for e in entries
        if e["status"] == q.stage
        and matcher.matches(
            e["parent_part_number"], e["description"], e["reason"], e["submitted_by"], e["serial_scope"]
        )
    ]
    return dict(
        action="review_queue",
        rows=matches[q.offset : q.offset + q.limit],
        total=len(matches),
        submitted_count=submitted,
        approved_count=len(entries) - submitted,
    )
