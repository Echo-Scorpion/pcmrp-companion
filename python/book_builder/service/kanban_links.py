"""Recheck the original link transition before a signed write or its receipt replay."""

from .kanban_values import KanbanBulk, KanbanReview
from .lean_kanban import SaveCards
from .lean_values import LeanConflict
from .sop_access import missing_permissions
from .systems import require_system


def changed_link(base, target, retired, procedure_code, slot="procedure"):
    field = "second_procedure_id" if slot == "procedure2" else "procedure_id"
    return bool(target) and (
        not base
        or base.get(field) != target
        or (base["retired"] and not retired)
        or (procedure_code and base.get("qr_target") != slot)
    )


def changed_links(base, primary, secondary, retired, qr_target):
    """New, restored or newly printed links require an independent access check."""
    return {
        target
        for slot, target in (("procedure", primary), ("procedure2", secondary))
        if changed_link(base, target, retired, qr_target == slot, slot)
    }


def card_links(base, card):
    return changed_links(
        base, card.procedure_id, card.second_procedure_id, card.retired, card.design.qr_target if card.design else None
    )


def _prior(db, versions):
    if not versions:
        return {}
    rows = db.execute(
        "SELECT c.card_id,c.retired,c.card->>'procedure_id' AS procedure_id,"
        "c.card->>'second_procedure_id' AS second_procedure_id,"
        "c.card->'design'->>'qr_target' AS qr_target FROM companion_service.lean_cards c "
        "JOIN unnest(%s::text[],%s::bigint[]) AS prior(card_id,version) USING(card_id,version)",
        (list(versions), list(versions.values())),
    )
    return {row["card_id"]: row for row in rows}


def _submitted_links(db, body):
    # Use the immutable command's base version. On retry the latest release
    # may already contain this link, even when it was new to the first write.
    if isinstance(body, SaveCards):
        linked = [row for row in body.rows if row.card.procedure_id]
        prior = _prior(
            db, {row.card.card_id: int(row.expected_version) for row in linked if row.expected_version != "0"}
        )
        return {code for row in linked for code in card_links(prior.get(row.card.card_id), row.card)}
    if isinstance(body, KanbanBulk) and body.patch.qr_target in ("procedure", "procedure2"):
        prior = _prior(db, {entry.key: int(entry.version) for entry in body.cards})
        return {
            code
            for row in prior.values()
            for code in changed_links(
                row, row["procedure_id"], row["second_procedure_id"], row["retired"], body.patch.qr_target
            )
        }
    if isinstance(body, KanbanReview) and body.decision == "approve":
        row = db.execute(
            "SELECT s.card->>'procedure_id' AS target, (s.card->>'retired')::boolean AS retiring,"
            "s.card->>'second_procedure_id' AS second_target,c.card->>'second_procedure_id' AS second_procedure_id,"
            "s.card->'design'->>'qr_target' AS new_code,c.retired,c.card->>'procedure_id' AS procedure_id,"
            "c.card->'design'->>'qr_target' AS qr_target FROM companion_service.kanban_submissions s "
            "LEFT JOIN companion_service.lean_cards c ON (c.card_id,c.version)=(s.card_id,s.base_version) "
            "WHERE s.submission=%s",
            (int(body.submission),),
        ).fetchone()
        if row:
            return changed_links(row, row["target"], row["second_target"], row["retiring"], row["new_code"])
    return set()


def authorize_links(db, actor, body):
    links = _submitted_links(db, body)
    if not links:
        return
    require_system(db, actor, "procedures")
    if missing_permissions(db, links, {actor.sid}):
        # Match the existing unavailable-link response. Never disclose a restricted SOP.
        raise LeanConflict("lean_not_approved")
