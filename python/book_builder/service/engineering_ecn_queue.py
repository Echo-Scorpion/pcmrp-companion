"""List the original BOM submissions and part-master proposals in one Engineering inbox."""

from collections import Counter
from datetime import UTC, datetime

from pcmrp.production_planning import planning_as_of_date
from pcmrp.search import SearchQuery

from .bom_review_queue import _entries, _entry
from .bom_revision_history import RevisionLabels, actor_display_name
from .ecn_waiting import order_queue, waiting_boms, waiting_role


def _bom_items(db, query):
    pending = _entries(db, query)
    completed = db.execute(
        """
        SELECT v.parent_part_number,v.source_revision,v.revision,v.saved_at AS verified_at,
               r.source->>'description' AS description,s.event_id,s.saved_at,s.actor_sid,s.details,
               p.account_name,p.role,
               (SELECT a.details->'corrections' FROM companion_service.bom_workspace_events a
                WHERE (a.parent_part_number,a.source_revision,a.revision)=(v.parent_part_number,v.source_revision,v.revision)
                  AND a.action='approve' AND a.saved_at<=v.saved_at ORDER BY a.saved_at DESC LIMIT 1) AS corrections
          FROM companion_service.bom_workspace_events v
          JOIN companion_service.preliminary_bom_revisions r
            USING(parent_part_number,source_revision,revision)
          JOIN LATERAL (
            SELECT event_id,saved_at,actor_sid,details FROM companion_service.bom_workspace_events
             WHERE (parent_part_number,source_revision,revision)=(v.parent_part_number,v.source_revision,v.revision)
               AND action='submit' AND (saved_at,event_id) <= (v.saved_at,v.event_id)
             ORDER BY saved_at DESC,event_id DESC LIMIT 1
          ) s ON true
          JOIN companion_service.principals p ON p.sid=s.actor_sid
         WHERE v.action='verify' AND v.status='verified'
        """
    ).fetchall()
    labels = RevisionLabels(db, {row["parent_part_number"] for row in (*pending, *completed)})
    today = planning_as_of_date()
    for row in pending:
        entry = _entry(row, labels, today)
        yield dict(
            kind="bom",
            part_number=entry["parent_part_number"],
            waiting_since=row["stage_at"].isoformat(),
            proposal_id=entry["submission_id"],
            **{
                k: entry[k]
                for k in (
                    "source_revision",
                    "revision",
                    "revision_label",
                    "status",
                    "description",
                    "reason",
                    "submitted_by",
                    "submitted_at",
                    "effective_date",
                    "serial_scope",
                )
            },
        )
    for row in completed:
        parent, series, rev = row["parent_part_number"], row["source_revision"], row["revision"]
        scope = row["details"]
        yield dict(
            kind="bom",
            part_number=parent,
            proposal_id=str(row["event_id"]),
            source_revision=series,
            revision=rev,
            revision_label=labels.at(parent, series, rev, row["verified_at"]),
            status="verified",
            corrections=row["corrections"] or [],
            description=row["description"] or "",
            reason=scope.get("reason", ""),
            submitted_by=scope.get("actor_name")
            or actor_display_name(row["actor_sid"], row["account_name"], row["role"]),
            submitted_at=row["saved_at"].isoformat(),
            verified_at=row["verified_at"].isoformat(),
            effective_date=scope.get("effective_date"),
            serial_scope=scope.get("serial_scope", ""),
        )


def _part_items(db):
    rows = db.execute(
        """
        WITH current_parts AS (
          SELECT DISTINCT ON (parent_part_number) details->'ecn' AS ecn
            FROM companion_service.bom_workspace_events WHERE left(action,9)='part_ecn_'
           ORDER BY parent_part_number,revision DESC,saved_at DESC,event_id DESC
        )
        SELECT ecn FROM current_parts WHERE ecn->>'status' IN ('submitted','approved')
        UNION ALL
        SELECT details->'ecn' FROM companion_service.bom_workspace_events WHERE action='part_ecn_verify'
        """
    ).fetchall()
    for row in rows:
        ecn = row["ecn"]
        yield dict(
            kind="part",
            part_number=ecn["part_number"],
            proposal_id=ecn["proposal_id"],
            source_revision="",
            revision=ecn["revision"],
            revision_label=str(ecn["revision"]),
            status=ecn["status"],
            description=ecn["proposed"]["description"],
            reason=ecn["reason"],
            submitted_by=ecn["submitted_by"],
            submitted_at=ecn["submitted_at"],
            waiting_since=ecn.get("approved_at") or ecn["submitted_at"] if ecn["status"] != "verified" else None,
            verified_at=ecn.get("verified_at"),
        )


def _copy_items(db, *, include_approved):
    from .assembly_copy_workspace import summaries

    for row in summaries(db):
        # A Companion-only decision has no native backlog. Once explicitly sent,
        # surface pending outcomes to other approvers and keep the verified history.
        delivery = row.get("delivery")
        verified = bool(delivery and delivery["status"] == "verified")
        if row["status"] == "submitted" or (row["status"] == "approved" and (include_approved or delivery)):
            yield dict(
                kind="copy",
                part_number=row["root_part_number"],
                proposal_id=row["proposal_id"],
                copy_submission_id=row["submission_id"],
                source_revision=row["source_revision"],
                revision=row["revision"],
                revision_label=str(row["revision"]),
                status="verified" if verified else row["status"],
                verified_at=delivery["recorded_at"] if verified else None,
                description=row["description"],
                reason=row["reason"],
                submitted_by=row["submitted_by"],
                submitted_at=row["submitted_at"],
                waiting_since=(row.get("reviewed_at") or row["submitted_at"]) if not verified else None,
                serial_scope=row["serial_number"] or "",
            )


def queue_activity(db):
    """The rows and their marker share one repeatable-read snapshot. No clock ordering assumption."""
    from .bom_editor import _digest

    # Reviews, corrections and copy decisions append events. Preliminary saves can change waiting rows.
    values = db.execute(
        """SELECT active_generation::text AS generation, policy_revision,
                  (SELECT count(*) FROM companion_service.bom_workspace_events) AS events,
                  (SELECT count(*) FROM companion_service.preliminary_bom_revisions) AS drafts
             FROM companion_service.state WHERE singleton"""
    ).fetchone()
    return _digest(values | {"day": planning_as_of_date()})


def read_ecn_queue(db, query, reader=None):
    items = []
    if query.kind in ("all", "bom"):
        items.extend(_bom_items(db, query))
        if query.include_dependencies and query.stage == "submitted" and not query.bom_target:
            items.extend(waiting_boms(db, reader, items))
    if query.kind in ("all", "part"):
        items.extend(_part_items(db))
    if query.kind in ("all", "copy"):
        items.extend(_copy_items(db, include_approved=query.kind == "copy"))
    from .ecn_declines import declined_items

    items.extend(declined_items(db, query.kind))
    matcher = SearchQuery(query.query)
    counts = Counter()
    matches = []
    for item in items:
        if query.bom_target and (
            item["kind"] != "bom"
            or item["part_number"] != query.bom_target.parent_part_number
            or item["source_revision"] != query.bom_target.source_revision
            or item["revision"] != query.bom_target.revision
        ):
            continue
        if matcher.matches(
            item["part_number"],
            item["description"],
            item["reason"],
            item["submitted_by"],
            item.get("declined_by", ""),
            item.get("decline_reason", ""),
            item.get("serial_scope", ""),
            item["kind"],
            *(d["part_number"] for d in item.get("dependencies", ())),
        ):
            counts[item["status"]] += 1
            if item["status"] == query.stage or item["status"] == "preliminary":
                item["next_role"] = waiting_role(item)
                matches.append(item)
    order_queue(matches, query.stage, query.order or ("actionable" if query.include_dependencies else None))
    page = matches[query.offset : query.offset + query.limit]
    if query.stage == "verified":
        from .ecn_plan_ledger import attach_captures

        attach_captures(db, page)
    return dict(
        action="ecn_queue",
        supports_batch=True,
        supports_decline=True,
        declined_count=counts["declined"],
        activity=queue_activity(db),
        rows=page,
        total=len(matches),
        submitted_count=counts["submitted"],
        approved_count=counts["approved"],
        verified_count=counts["verified"],
        waiting_count=counts["preliminary"],
        observed_at=datetime.now(UTC).isoformat(),
    )
