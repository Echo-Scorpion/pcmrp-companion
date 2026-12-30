"""Read issued supply through Purchasing's balance rules. A link reserves and orders nothing."""

from decimal import Decimal

from psycopg.types.json import Jsonb

from .kanban_values import KanbanSupply
from .lean_values import LeanConflict
from .purchase_repository import current_version, order_detail

_PAGE = 8


def _in_use(connection):
    rows = connection.execute(
        """SELECT r.card_id,r.details->'line' AS linked FROM companion_service.lean_refills r
           WHERE r.state='reordered' AND r.details#>>'{line,line_id}' IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM companion_service.lean_refills other
                             WHERE (other.card_id,other.version)=(r.card_id,r.version) AND other.event>r.event)"""
    )
    return {(r["linked"]["order_id"], r["linked"]["line_id"]): r["card_id"] for r in rows}


def _lines(connection, card, row, linked):
    if not row or row["status"] not in {"open", "partial"} or not row["issued_revision"] or not row["po_number"]:
        return
    order = order_detail(connection, row)
    if order.document.blanket:
        return
    balances = {balance.line_id: balance.open_quantity for balance in order.balances}
    for index, line in enumerate(order.document.lines, start=1):
        if (
            line.part_number != card.part_number
            or line.stock_unit.casefold() != card.stock_unit.casefold()
            or Decimal(balances.get(line.line_id, "0")) <= 0
        ):
            continue
        promise = order.confirmation
        split = False
        promised = None
        if promise:
            split = any(item.line_id == line.line_id for item in promise.split_promises or ())
            if not split:
                promised = next(
                    (item.promised_date for item in promise.lines if item.line_id == line.line_id),
                    promise.promised_date,
                )
        yield KanbanSupply(
            order_id=order.order_id,
            revision=order.revision,
            line_id=line.line_id,
            po_number=order.po_number,
            line_number=index,
            supplier=order.document.supplier_name,
            open_quantity=balances[line.line_id],
            stock_unit=line.stock_unit,
            expected_date=line.expected_date or order.document.delivery_date,
            split=split,
            promised_date=promised,
            linked_card=linked.get((order.order_id, str(line.line_id))),
        )


def supply(connection, card, query):
    if card.source_kind != "buy" or card.retired:
        raise LeanConflict("kanban_supply")
    rows = connection.execute(
        """SELECT * FROM companion_service.purchase_current
           WHERE status IN ('open','partial') AND issued_revision IS NOT NULL AND document->'lines' @> %s
             AND strpos(lower(po_number),lower(%s))>0
           ORDER BY order_id DESC LIMIT %s OFFSET %s""",
        (Jsonb([{"part_number": card.part_number}]), query.search, _PAGE + 1, query.offset),
    ).fetchall()
    linked = _in_use(connection)
    return {
        "supply": tuple(line for row in rows[:_PAGE] for line in _lines(connection, card, row, linked)),
        "next_offset": query.offset + _PAGE if len(rows) > _PAGE else None,
    }


def checked_line(connection, card, key):
    if card.source_kind != "buy":
        raise LeanConflict("kanban_supply")
    row = current_version(connection, key.order_id)
    if row and str(row["revision"]) == key.revision:
        for line in _lines(connection, card, row, _in_use(connection)):
            if line.line_id == key.line_id:
                if line.linked_card and line.linked_card != card.card_id:
                    raise LeanConflict("kanban_assigned")
                return line.model_copy(update={"linked_card": None})
    raise LeanConflict("kanban_supply")
