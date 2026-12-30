"""Read only released Kanban versions. Apply visibility before counting, sorting or paging."""

from reportlab.graphics.barcode.code39 import Standard39
from reportlab.graphics.barcode.code128 import Code128

from .history_names import history_names
from .kanban_access import access
from .kanban_reorder_schema import available as has_reorders
from .kanban_selection import catalog_rows, origin
from .lean_kanban import CardView, KanbanCard, KanbanReorderRecord, RefillEvent, RefillHistory
from .lean_values import scan_grid, stored
from .shared_tags import HIDDEN
from .sop_scope import normalized
from .store import Forbidden
from .users import authorize_permission

_PRINT_STATUS = "COALESCE(p.status, CASE WHEN l.version IS NULL THEN 'due' ELSE 'placed' END)"


def _bin_status(which):
    # Queue changes and order-log backs never replace a bin label. The original
    # placement table supplies the baseline for pre-upgrade cards only.
    return f"""COALESCE((
        SELECT CASE WHEN b.action='place' THEN 'placed' ELSE 'printed' END
        FROM companion_service.kanban_prints b
        WHERE b.card_id=c.card_id AND b.version=c.version AND b.action IN ('place','printed')
            AND (b.layout IS NULL OR b.layout IN ('both','bin','{which}'))
        ORDER BY b.print_id DESC LIMIT 1
    ), CASE WHEN l.version IS NULL THEN 'due' ELSE 'placed' END)"""


_LATE = "(e.state='reordered' AND (e.details->>'expected_date')::date < CURRENT_DATE)"
_FIELDS = f"""
    SELECT c.card_id, c.version, c.card, c.retired, c.changed_at, e.details, e.state, e.recorded_at,
           {_PRINT_STATUS} AS print_status, p.print_id, {_LATE} AS late, first_pull.recorded_at AS requested_at,
           {_bin_status("first")} AS first_bin_status,
           CASE WHEN c.card->>'second_bin' IS NOT NULL THEN {_bin_status("second")} END AS second_bin_status,
           EXISTS(SELECT 1 FROM companion_service.kanban_submissions s
                  LEFT JOIN companion_service.kanban_decisions d USING(submission)
                  WHERE s.card_id=c.card_id AND d.submission IS NULL) AS pending
"""
_SOURCE = """
    FROM companion_service.lean_cards c
    LEFT JOIN companion_service.kanban_publications v ON (v.card_id,v.version)=(c.card_id,c.version)
    LEFT JOIN companion_service.lean_labels l ON l.card_id=c.card_id AND l.version=c.version
    LEFT JOIN LATERAL (SELECT status,print_id FROM companion_service.kanban_prints
                       WHERE card_id=c.card_id AND version=c.version ORDER BY print_id DESC LIMIT 1) p ON true
    LEFT JOIN LATERAL (SELECT details,state,recorded_at FROM companion_service.lean_refills
                       WHERE card_id=c.card_id AND version=c.version ORDER BY event DESC LIMIT 1) e ON true
    LEFT JOIN companion_service.lean_refills first_pull ON first_pull.card_id=c.card_id
        AND first_pull.version=c.version AND first_pull.event=(e.details->>'request')::bigint
    WHERE c.version=(SELECT max(version) FROM companion_service.lean_cards prior WHERE prior.card_id=c.card_id)
"""
_COUNTED_FIELDS = _FIELDS + ", count(*) OVER() AS total"
_CURRENT = _COUNTED_FIELDS + _SOURCE
_SORT = {
    "area": "lower(c.card->>'area'),",
    "source": "lower(c.card->>'source'),",
    "tag": "v.tags[1] NULLS LAST,",
    "state": "e.state NULLS FIRST,",
    None: "",
}


def current(connection, key):
    return connection.execute(_CURRENT + " AND c.card_id=%s", (key,)).fetchone()


def visible_card(value, purchasing, summary=False):
    if not value:
        return None
    data = dict(value)
    if summary:
        data.pop("photo", None)
    if not purchasing:
        data.pop("supplier", None)
    return stored(KanbanCard, data)


def _visible(details, purchasing):
    if not details:
        return None
    event = stored(RefillEvent, details)
    if not purchasing:
        return event.model_copy(update={"reference": None, "expected_date": None, "line": None})
    return event


def _matching(connection, query, purchasing, private, limit):
    params = []
    statement = _SOURCE
    if private:
        statement += " AND c.card_id NOT IN (" + HIDDEN + ")"
        params.append(private)
    if query.card_ids:
        statement += " AND c.card_id=ANY(%s::text[])"
        params.append(list(query.card_ids))
    if query.part_number:
        statement += " AND c.part_number=%s"
        params.append(query.part_number)
    if query.search:
        statement += " AND strpos(c.search_key,%s)>0"
        params.append(query.search.casefold())
    if query.show != "all":
        statement += " AND c.retired=%s"
        params.append(query.show == "retired")
    if query.show == "open":
        statement += " AND e.state IN ('requested','reordered')"
    if query.show == "reprint":
        statement += f" AND {_PRINT_STATUS} <> 'placed'"
    if query.label_status:
        statement += f" AND NOT c.retired AND {_PRINT_STATUS}=%s"
        params.append(query.label_status)
    if query.source_kind:
        statement += " AND c.card->>'source_kind'=%s"
        params.append(query.source_kind)
    if query.tag:
        statement += " AND EXISTS (SELECT 1 FROM unnest(v.tags) t(tag) WHERE normalize(t.tag,NFC)=%s)"
        params.append(normalized(query.tag))
    if query.signal == "late":
        if not purchasing:
            raise Forbidden("Expected dates require Purchasing access")
        statement += f" AND {_LATE}"
    elif query.signal == "partial":
        statement += " AND e.state IN ('requested','reordered') AND (e.details->>'placed_total')::numeric>0"
    elif query.signal == "ready":
        statement += " AND NOT c.retired AND (e.state IS NULL OR e.state IN ('refilled','cancelled'))"
    elif query.signal:
        statement += " AND e.state=%s"
        params.append(query.signal)
    if query.catalog:
        return catalog_rows(connection, query, _FIELDS + statement, params)
    rows = connection.execute(
        _COUNTED_FIELDS + statement + " ORDER BY " + _SORT[query.group_by] + " c.card_id LIMIT %s OFFSET %s",
        (*params, limit + 1, query.offset),
    ).fetchall()
    if rows or not query.offset:
        return rows, rows[0]["total"] if rows else 0
    # A different operator can close the last match on this page. There is
    # no row carrying the window count. Reuse every visibility and query
    # condition unchanged, and pay for a second read only past the end.
    count = connection.execute("SELECT count(*) AS total" + statement, tuple(params)).fetchone()
    return rows, count["total"]


def _reorders(connection, actor, card_id, events):
    if not events or not has_reorders(connection):
        return {}
    try:
        authorize_permission(connection, actor, "prepare_purchases")
    except Forbidden:
        return {}
    rows = connection.execute(
        "SELECT r.version,r.event,r.operation_id,COALESCE(s.status,'uncertain') AS status "
        "FROM companion_service.kanban_reorders r LEFT JOIN companion_service.kanban_reorder_results s USING(operation_id) "
        "WHERE r.card_id=%s AND (r.version,r.event) IN (SELECT * FROM unnest(%s::bigint[],%s::bigint[]))",
        (card_id, [entry["version"] for entry in events], [int(entry["details"]["event"]) for entry in events]),
    )
    return {
        (row["version"], str(row["event"])): KanbanReorderRecord(operation_id=row["operation_id"], status=row["status"])
        for row in rows
    }


def _history(connection, actor, query, purchasing, private):
    guard = " AND r.card_id NOT IN (" + HIDDEN + ")" if private else ""
    events = connection.execute(
        "SELECT r.version, r.details, r.recorded_at, r.actor_sid FROM companion_service.lean_refills r "
        "WHERE r.card_id=%s" + guard + " ORDER BY r.version DESC, r.event DESC LIMIT 21 OFFSET %s",
        (query.card_ids[0], *([private] if private else []), query.history_offset),
    ).fetchall()
    names = history_names(connection, (entry["actor_sid"] for entry in events)) if purchasing else {}
    reorders = _reorders(connection, actor, query.card_ids[0], events[:20]) if purchasing else {}
    return tuple(
        RefillHistory(
            version=str(entry["version"]),
            refill=_visible(entry["details"], purchasing),
            recorded_at=entry["recorded_at"].isoformat(),
            recorded_by=entry["actor_sid"] if purchasing else None,
            recorded_by_name=names.get(entry["actor_sid"]),
            reorder=reorders.get((entry["version"], entry["details"]["event"])),
        )
        for entry in events[:20]
    ), query.history_offset + 20 if len(events) > 20 else None


def _barcode(card):
    fields = card.design
    if not fields or not (fields.code128 or fields.barcode):
        return None
    code = Code128(fields.code128) if fields.code128 else Standard39(fields.barcode, checksum=False)
    code.validate()
    code.encode()
    return code.decompose()


def list_cards(connection, actor, query, role):
    rights, purchasing, private = access(connection, actor, role)
    if query.catalog and rights.policy is None:
        raise Forbidden("The card catalog requires Kanban supervision")
    limit = query.catalog.per_page if query.catalog else (50 if query.card_ids else 20)
    rows, total = _matching(connection, query, purchasing, private, limit)
    items = []
    for row in rows[:limit]:
        card = visible_card(row["card"], purchasing, query.summary_only)
        key = f"KB/{card.card_id}/{row['version']}"
        supplier = row["card"].get("supplier") or {}
        has_contact = supplier.get("email") or supplier.get("links")
        items.append(
            CardView(
                card=card,
                origin=origin(row) if query.catalog else None,
                version=str(row["version"]),
                grid=() if query.summary_only else scan_grid(key),
                procedure_grid=scan_grid(key + "/SOP") if card.procedure_id and not query.summary_only else None,
                second_procedure_grid=scan_grid(key + "/SOP2")
                if card.second_procedure_id and not query.summary_only
                else None,
                supplier_grid=scan_grid(key + "/SUPPLIER") if has_contact and not query.summary_only else None,
                second_supplier_grid=scan_grid(key + "/SUPPLIER2")
                if supplier.get("second_email") and not query.summary_only
                else None,
                has_supplier=bool(supplier),
                barcode_pattern=None if query.summary_only else _barcode(card),
                refill=_visible(row["details"], purchasing),
                changed_at=row["changed_at"].isoformat(),
                needs_label=row["print_status"] != "placed" and not card.retired,
                print_status=None if card.retired else row["print_status"],
                print_id=str(row["print_id"] or 0),
                first_bin_status=None if card.retired else row["first_bin_status"],
                second_bin_status=None if card.retired else row["second_bin_status"],
                pending=bool(rights.policy and row["pending"]),
                late=purchasing and bool(row["late"]),
                event_at=row["recorded_at"].isoformat() if row["recorded_at"] else None,
                requested_at=row["requested_at"].isoformat() if row["requested_at"] else None,
            )
        )
    history, next_history = (), None
    if len(query.card_ids) == 1 and items and not query.summary_only:
        history, next_history = _history(connection, actor, query, purchasing, private)
    return {
        "items": tuple(items),
        "total": total,
        "next_offset": query.offset + limit if len(rows) > limit else None,
        "history": history,
        "next_history": next_history,
        "access": rights,
    }
