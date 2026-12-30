"""Supervisor review and revision pages. Explicit joins preserve the proposed and published versions."""

from .history_names import history_names
from .kanban_access import access
from .kanban_catalog import current, visible_card
from .kanban_supply import supply
from .lean_kanban import KanbanPrint, KanbanPublication, KanbanSubmission
from .lean_values import LeanConflict
from .store import Forbidden

_PAGE = 10


def _submissions(connection, query, purchasing):
    rows = connection.execute(
        """SELECT s.*, c.card AS previous, d.decision, d.actor_sid AS reviewer, d.note AS review_note,d.decided_at
           FROM companion_service.kanban_submissions s
           LEFT JOIN companion_service.kanban_decisions d USING(submission)
           LEFT JOIN companion_service.lean_cards c ON (c.card_id,c.version)=(s.card_id,s.base_version)
           WHERE (d.decision IS NULL)=%s AND (%s::text IS NULL OR s.card_id=%s)
             AND strpos(lower(concat_ws(' ',s.card_id,s.card->>'part_number',s.card->>'area',
                 s.card->>'source',s.card->>'bin',s.note)),lower(%s))>0
           ORDER BY d.decided_at DESC,s.submission DESC LIMIT %s OFFSET %s""",
        (query.view == "pending", query.card_id, query.card_id, query.search, _PAGE + 1, query.offset),
    ).fetchall()
    names = history_names(connection, (sid for r in rows for sid in [r["actor_sid"], r["reviewer"]]))
    return {
        "submissions": tuple(
            KanbanSubmission(
                submission=str(row["submission"]),
                base_version=str(row["base_version"]),
                card=visible_card(row["card"], purchasing),
                previous=visible_card(row["previous"], purchasing),
                note=row["note"],
                author=row["actor_sid"],
                author_name=names.get(row["actor_sid"]),
                submitted_at=row["submitted_at"].isoformat(),
                decision=row["decision"],
                decision_at=row["decided_at"].isoformat() if row["decided_at"] else None,
                reviewer=row["reviewer"],
                reviewer_name=names.get(row["reviewer"]),
                review_note=row["review_note"],
                has_supplier=bool(row["card"].get("supplier") or (row["previous"] or {}).get("supplier")),
            )
            for row in rows[:_PAGE]
        ),
        "next_offset": query.offset + _PAGE if len(rows) > _PAGE else None,
    }


def _history(connection, query, purchasing):
    args = (query.card_id, _PAGE + 1, query.offset)
    rows = connection.execute(
        """SELECT c.version,c.card,c.actor_sid,c.changed_at,v.note,d.actor_sid AS reviewer,d.note AS review_note
           FROM companion_service.lean_cards c
           LEFT JOIN companion_service.kanban_publications v USING(card_id,version)
           LEFT JOIN companion_service.kanban_decisions d USING(submission)
           WHERE c.card_id=%s ORDER BY c.version DESC LIMIT %s OFFSET %s""",
        args,
    ).fetchall()
    prints = connection.execute(
        """SELECT version,action,size,layout,actor_sid,recorded_at,print_id FROM companion_service.kanban_prints
           WHERE card_id=%s
           UNION ALL
           SELECT l.version,'place',NULL,NULL,l.actor_sid,l.confirmed_at,0 FROM companion_service.lean_labels l
           WHERE l.card_id=%s AND NOT EXISTS (
               SELECT 1 FROM companion_service.kanban_prints p
               WHERE (p.card_id,p.version,p.recorded_at)=(l.card_id,l.version,l.confirmed_at) AND p.action='place')
           ORDER BY recorded_at DESC, print_id DESC, version DESC LIMIT %s OFFSET %s""",
        (query.card_id, *args),
    ).fetchall()
    names = history_names(
        connection, [sid for r in rows for sid in [r["actor_sid"], r["reviewer"]]] + [r["actor_sid"] for r in prints]
    )
    return {
        "prior_card": (
            visible_card(rows[_PAGE]["card"], purchasing)
            if len(rows) > _PAGE and rows[_PAGE]["version"] + 1 == rows[_PAGE - 1]["version"]
            else None
        ),
        "versions": tuple(
            KanbanPublication(
                version=str(row["version"]),
                card=visible_card(row["card"], purchasing),
                note=row["note"],
                changed_at=row["changed_at"].isoformat(),
                author=row["actor_sid"],
                author_name=names.get(row["actor_sid"]),
                reviewer=row["reviewer"],
                reviewer_name=names.get(row["reviewer"]),
                review_note=row["review_note"],
                has_supplier=bool(row["card"].get("supplier")),
            )
            for row in rows[:_PAGE]
        ),
        "prints": tuple(
            KanbanPrint(
                version=str(row["version"]),
                action=row["action"],
                size=row["size"],
                layout=row["layout"],
                actor=row["actor_sid"],
                actor_name=names.get(row["actor_sid"]),
                recorded_at=row["recorded_at"].isoformat(),
            )
            for row in prints[:_PAGE]
        ),
        "next_offset": query.offset + _PAGE if max(len(rows), len(prints)) > _PAGE else None,
    }


def desk(connection, actor, query, role):
    rights, purchasing, _ = access(connection, actor, role)
    if query.view == "phone":
        from .kanban_phone import launch

        result = launch()
    elif query.view == "supply":
        if not purchasing:
            raise Forbidden("Only Kanban supervisors with Purchasing access can check orders")
        row = current(connection, query.card_id)
        if not row or str(row["version"]) != query.version:
            raise LeanConflict("stale_lean")
        result = supply(connection, visible_card(row["card"], purchasing), query)
    elif query.view == "history":
        result = _history(connection, query, purchasing)
    else:
        result = _submissions(connection, query, purchasing)
    return {"access": rights, **result}
