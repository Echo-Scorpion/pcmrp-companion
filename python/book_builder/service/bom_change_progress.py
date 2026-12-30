"""Follow the exact save made by a bulk set. Later work never inherits its release state."""

from collections import defaultdict

from .bom_revision_history import RevisionLabels, actor_display_name


def _actions(db, ids):
    decisions = defaultdict(list)
    for row in db.execute(
        """SELECT e.proposal_id,e.state,e.actor_sid,e.saved_at,p.account_name,
                  CASE WHEN e.state='staged' THEN e.proposal->>'reason'
                       ELSE coalesce(e.proposal->>'decision_reason',a.reason,'') END AS reason
             FROM companion_service.bom_proposal_events e
             JOIN companion_service.principals p ON p.sid=e.actor_sid
             LEFT JOIN LATERAL (
               SELECT details->>'reason' AS reason FROM companion_service.bom_workspace_events
                WHERE details->>'proposal_id'=e.proposal_id::text
                  AND action=CASE e.state WHEN 'applied' THEN 'apply' WHEN 'reversed' THEN 'reverse' END
                LIMIT 1
             ) a ON e.state<>'staged' AND NOT e.proposal ? 'decision_reason'
            WHERE e.proposal_id=ANY(%s)
            ORDER BY e.saved_at,CASE e.state WHEN 'staged' THEN 1 WHEN 'applied' THEN 2 ELSE 3 END""",
        (ids,),
    ):
        decisions[row["proposal_id"]].append(
            dict(
                state=row["state"],
                actor=actor_display_name(row["actor_sid"], row["account_name"]),
                at=row["saved_at"].isoformat(),
                reason=row["reason"],
            )
        )
    return decisions


def _lifecycles(db, parents):
    from .bom_workspace import REVIEW

    status = {}
    approvals = defaultdict(int)
    for row in db.execute(
        """SELECT parent_part_number,source_revision,revision,action,event_id,status,saved_at,
                  details->>'outcome' AS outcome,
                  CASE WHEN action='return_bom' THEN jsonb_build_object(
                       'reason',details->>'reason','corrections',details->'corrections') END AS returned
             FROM companion_service.bom_workspace_events
            WHERE parent_part_number=ANY(%s) AND action=ANY(%s)
            ORDER BY saved_at,event_id""",
        (parents, [*REVIEW, "release_result", "readback_mismatch"]),
    ):
        identity = row["parent_part_number"], row["source_revision"], row["revision"]
        info = status.setdefault(identity, {})
        action = row["action"]
        if action == "submit":
            info.clear()
            info["submission_id"] = str(row["event_id"])
        elif action == "approve":
            approvals[identity[:2]] = max(approvals[identity[:2]], row["revision"])
        elif action == "return_bom":
            info["returned"] = row["returned"]
        if action == "release_result":
            info["release_outcome"] = row["outcome"]
        elif action == "readback_mismatch":
            info["release_outcome"] = "readback_mismatch"
        else:
            info["status"] = "returned" if action == "return_bom" else row["status"]
            if action == "verify":
                info["verified_at"] = row["saved_at"].isoformat()
    # Match the inbox's eligibility rules. Older submissions can still be pending
    # after a later save, but are superseded when that later save is approved.
    for identity, info in status.items():
        if info.get("status") in {"submitted", "approved"} and identity[2] < approvals[identity[:2]]:
            info["status"] = "superseded"
    return status


def _applied(db, ids, parents):
    labels = RevisionLabels(db, parents)
    lifecycle = _lifecycles(db, parents)
    applied = {}
    for row in db.execute(
        """SELECT e.details->>'proposal_id' AS proposal_id,e.parent_part_number,e.source_revision,e.revision,
                  latest.revision AS latest_revision,latest.source_revision AS latest_series,
                  undo.revision AS reversed_revision,
                  (latest.lines,latest.header_comment) IS DISTINCT FROM (r.lines,r.header_comment) AS diverged
             FROM companion_service.bom_workspace_events e
             JOIN companion_service.preliminary_bom_revisions r USING(parent_part_number,source_revision,revision)
             JOIN LATERAL (
               SELECT source_revision,revision,lines,header_comment FROM companion_service.preliminary_bom_revisions
                WHERE parent_part_number=e.parent_part_number
                ORDER BY saved_at DESC,revision DESC,source_revision DESC LIMIT 1
             ) latest ON true
             LEFT JOIN companion_service.bom_workspace_events undo
               ON undo.action='reverse' AND undo.parent_part_number=e.parent_part_number
              AND undo.source_revision=e.source_revision AND undo.details->>'proposal_id'=e.details->>'proposal_id'
            WHERE e.action='apply' AND e.details->>'proposal_id'=ANY(%s)""",
        ([str(key) for key in ids],),
    ):
        number, series, revision = row["parent_part_number"], row["source_revision"], row["revision"]
        record = dict(
            parent_part_number=number,
            source_revision=series,
            applied_revision=revision,
            revision_label=labels.current(number, series, revision),
            reversed_revision=row["reversed_revision"],
            status="preliminary",
            diverged=row["diverged"],
        )
        record.update(lifecycle.get((number, series, revision), {}))
        latest, current_series = row["latest_revision"], row["latest_series"]
        if (current_series, latest) != (series, revision):
            newer = lifecycle.get((number, current_series, latest), {})
            record.update(
                later_revision=latest,
                later_source_revision=current_series,
                later_label=labels.current(number, current_series, latest),
                later_status=newer.get("status", "preliminary"),
                later_submission_id=newer.get("submission_id"),
                later_returned=newer.get("returned"),
            )
        applied[row["proposal_id"], number] = record
    return applied


def progress(db, rows):
    from .ecn_plan_ledger import attach_captures

    ids = [row["proposal_id"] for row in rows if row["proposal_id"]]
    if not ids:
        return {}
    parents = sorted({p["parent_part_number"] for row in rows if row["proposal"] for p in row["proposal"]["parents"]})
    decisions = _actions(db, ids)
    applied = _applied(db, ids, parents)
    attach_captures(db, applied.values())
    result = {}
    for row in rows:
        key = row["proposal_id"]
        items = []
        for candidate in row["proposal"]["parents"]:
            number = candidate["parent_part_number"]
            fallback = dict(
                parent_part_number=number,
                source_revision=row["proposal"].get("source_revisions", {}).get(number, ""),
                status="staged" if row["state"] == "staged" else "unlinked",
            )
            items.append(applied.get((str(key), number), fallback))
        result[key] = dict(decisions=decisions[key], parent_progress=items)
    return result
