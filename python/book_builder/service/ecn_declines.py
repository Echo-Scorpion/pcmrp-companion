"""Terminal ECN decisions. No proposal is modified and no delivery can be requested."""

from .bom_active import REVISION_LINEAGE
from .bom_direct_release import parent_lock
from .bom_revision_history import RevisionLabels, actor_display_name
from .bom_workspace import REVIEW, event, is_superseded, last_event, receipt, reject, revision
from .part_ecn import actor_time, latest_part_ecn, part_receipt, record


def decline_note(reason):
    note = reason.strip()
    if not note or "\x00" in note:
        reject(400, "invalid_bom_transition")
    return note


def decline_bom(db, actor, q):
    number, series, version = q.parent_part_number, q.source_revision, q.expected_revision
    if not parent_lock(db, number) or is_superseded(db, number, series, version):
        reject()
    pending = last_event(db, number, series, version, REVIEW)
    saved = revision(db, number, series, version)
    if (
        not pending
        or pending["action"] != "submit"
        or pending["status"] != "submitted"
        or str(pending["event_id"]) != q.submission_id
        or not saved
        or saved["source_fingerprint"] != q.source_fingerprint
    ):
        reject()
    reason = decline_note(q.reason)
    submission = pending["details"]
    # Record the decision even if the current import has changed. Only the exact
    # saved proposal is closed. A decline never writes a historical value to the source.
    item = dict(
        kind="bom",
        part_number=number,
        proposal_id=q.submission_id,
        source_revision=series,
        revision=version,
        revision_label=RevisionLabels(db, [number]).current(number, series, version),
        description=saved["source"].get("description") or "",
        reason=submission["reason"],
        submitted_by=submission.get("actor_name") or actor_display_name(pending["actor_sid"], None),
        submitted_at=pending["saved_at"].isoformat(),
        effective_date=submission["effective_date"],
        serial_scope=submission.get("serial_scope", ""),
    )
    event(
        db,
        actor,
        number,
        series,
        version,
        q.action,
        "declined",
        dict(reason=reason, submission_id=q.submission_id, declined_item=item, change_summary="ECN declined"),
    )
    return receipt(q.action, "declined", [number], revision=version, proposal_id=q.submission_id)


def decline_part(db, actor, q):
    if not parent_lock(db, q.part_number):
        reject()
    prior = latest_part_ecn(db, q.part_number)
    if (
        not prior
        or prior["status"] != "submitted"
        or prior["revision"] != q.expected_revision
        or prior["proposal_id"] != q.proposal_id
        or prior.get("operation_id")
        or prior.get("release_outcome")
    ):
        reject()
    name, now = actor_time(db, actor)
    reason = decline_note(q.reason)
    closed = prior | dict(status="declined", declined_by=name, declined_at=now, decline_reason=reason)
    item = dict(
        kind="part",
        part_number=q.part_number,
        proposal_id=q.proposal_id,
        source_revision="",
        revision=prior["revision"],
        revision_label=str(prior["revision"]),
        description=prior["proposed"]["description"],
        reason=prior["reason"],
        submitted_by=prior["submitted_by"],
        submitted_at=prior["submitted_at"],
    )
    record(db, actor, "part_ecn_decline", closed, reason=reason, declined_item=item)
    return part_receipt(q.action, closed)


def decline_copy(db, actor, q, record, name, now):
    from .assembly_copy_workspace import _record

    summary = record["summary"]
    if summary.get("delivery") or any(not parent_lock(db, number) for number in sorted(record["numbers"])):
        reject()
    reason = decline_note(q.reason)
    summary.update(status="declined", review_note=reason, reviewed_by=name, reviewed_at=now)
    record["reason"] = reason
    record["declined_item"] = dict(
        kind="copy",
        part_number=summary["root_part_number"],
        proposal_id=q.proposal_id,
        copy_submission_id=summary["submission_id"],
        source_revision=summary["source_revision"],
        revision=summary["revision"],
        revision_label=str(summary["revision"]),
        description=summary["description"],
        reason=summary["reason"],
        submitted_by=summary["submitted_by"],
        submitted_at=summary["submitted_at"],
        serial_scope=summary.get("serial_number") or "",
    )
    return _record(db, actor, q.action, record)


def declined_items(db, kind):
    """History survives later proposals and reuse of a number. Never expose a copy plan here."""
    for row in db.execute(
        """SELECT details->'declined_item' AS item, actor_sid, details->>'actor_name' AS reviewer,
                  details->>'reason' AS reason, saved_at
             FROM companion_service.bom_workspace_events
            WHERE action IN ('decline_bom','part_ecn_decline','copy_decline') AND status='declined'
              AND (%s::text='all' OR details->'declined_item'->>'kind'=%s)""",
        (kind, kind),
    ):
        yield row["item"] | dict(
            status="declined",
            declined_at=row["saved_at"].isoformat(),
            declined_by=row["reviewer"] or actor_display_name(row["actor_sid"], None),
            decline_reason=row["reason"],
        )


def reviews_after_decline(db, saved):
    """Show decisions that a surviving draft may have inherited.

    A review covers its own revision and future edits based on it. If someone
    had already saved a newer draft, that work needs an independent review.
    """
    if not saved:
        return []
    # Reconstruct only this branch. A newer edit can inherit a decline through
    # a parent that closed later. A fresh edit from restored source cannot.
    return db.execute(
        f"""WITH RECURSIVE candidates AS (
                SELECT revision,saved_at,event_id,details
                  FROM companion_service.bom_workspace_events
                 WHERE parent_part_number=%(part)s AND source_revision=%(series)s
                   AND revision<%(revision)s AND action='decline_bom'
            ), {REVISION_LINEAGE}
          SELECT d.revision,d.details->>'reason' AS reason,d.details->>'submission_id' AS submission_id
            FROM candidates d
           WHERE EXISTS (
                 SELECT 1 FROM lineage WHERE revision>d.revision AND saved_at<=d.saved_at
             )
             AND NOT EXISTS (
                 SELECT 1 FROM companion_service.bom_workspace_events ack
                   JOIN lineage reviewed ON reviewed.revision=ack.revision
                  WHERE ack.parent_part_number=%(part)s AND ack.source_revision=%(series)s
                    AND ack.revision>d.revision
                    AND ack.saved_at>d.saved_at AND ack.action IN ('submit','approve')
                    AND ack.details->'reviewed_declines' ? (d.details->>'submission_id')
                    AND NOT EXISTS (
                        SELECT 1 FROM lineage next_save
                         WHERE next_save.revision>ack.revision
                           AND next_save.saved_at<=ack.saved_at
                    )
             )
           ORDER BY d.saved_at DESC,d.event_id DESC""",
        {"part": saved["parent_part_number"], "series": saved["source_revision"], "revision": saved["revision"]},
    ).fetchall()
