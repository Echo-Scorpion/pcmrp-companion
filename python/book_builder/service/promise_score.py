"""Delivery to first and latest recorded promises for verified Companion issues."""

import json
from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import Literal
from uuid import UUID

from .api_contract import Revision, ServiceContext
from .policy_values import Model, PartNumber
from .purchase_operations import ReceiptOperation
from .purchase_receipts import balances
from .purchase_repository import document_of
from .purchase_values import ReceiptInput, SupplierConfirmation
from .quote_values import QuoteText
from .users import authorize_permission

MAX_ORDERS = 100


class PromiseQuery(Model):
    supplier_id: QuoteText | None = None
    part_number: PartNumber | None = None


class Arrival(ReceiptInput):
    operation: ReceiptOperation
    posted_revision: int
    receiver_number: QuoteText


class Commitment(Model):
    reference: str
    acknowledged: date
    promised: date
    revision: Revision
    split: bool


class PromiseLine(Model):
    order_id: Revision
    po_number: str
    issued_revision: Revision
    line_id: UUID
    part_number: str
    supplier_id: str
    stock_quantity: str
    stock_unit: str
    completed: date | None
    first: Commitment | None
    latest: Commitment | None
    status: Literal[
        "scored",
        "missing_promise",
        "invalid_schedule",
        "invalid_dates",
        "different_issue",
        "unverified",
        "open",
        "inspection",
        "returned",
        "cancelled",
    ]


class PromiseTotals(Model):
    lines: int
    eligible: int
    first_on_time: int
    latest_on_time: int
    changed: int


class SupplierScore(PromiseTotals):
    supplier_id: str
    supplier_name: str


class PromiseResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    as_of: date
    order_count: int
    limited: bool
    overall: PromiseTotals
    suppliers: tuple[SupplierScore, ...]
    items: tuple[PromiseLine, ...]


def totals(rows):
    eligible = [row for row in rows if row.status == "scored"]
    return PromiseTotals(
        lines=len(rows),
        eligible=len(eligible),
        first_on_time=sum(row.completed <= row.first.promised for row in eligible),
        latest_on_time=sum(row.completed <= row.latest.promised for row in eligible),
        changed=sum(row.first.promised != row.latest.promised for row in eligible),
    )


def _promise(document, line, confirmations, arrivals, issued, completed):
    # A posted receipt already completes this line. A later blanket acknowledgment
    # can still be valid for other lines, but cannot improve this one's score.
    last_receipt = max(row.posted_revision for row in arrivals if row.operation == "receive_po")
    first = latest = previous = None
    for revision, ack in confirmations:
        if revision >= last_receipt:
            break
        overrides = [p.promised_date for p in ack.lines if p.line_id == line.line_id]
        portions = [p for p in ack.split_promises or () if p.line_id == line.line_id]
        promised = overrides[0] if overrides else ack.promised_date
        if revision < issued:
            if promised or portions:
                return None, None, "different_issue"
            continue
        if (
            ack.acknowledged_on > completed
            or (previous and ack.acknowledged_on < previous)
            or any(p.promised_date < ack.acknowledged_on for p in portions)
        ):
            return first, None, "invalid_dates"
        previous = ack.acknowledged_on
        if len(overrides) > 1:
            return first, None, "invalid_schedule"
        if portions:
            prior = [event for event in arrivals if event.posted_revision < revision]
            balance = next(row for row in balances(document, prior) if row.line_id == line.line_id)
            dates = {p.promised_date for p in portions}
            if (
                overrides
                or len(dates) < 2
                or len(dates) != len(portions)
                or sum(Decimal(p.stock_quantity) for p in portions) != Decimal(balance.open_quantity)
            ):
                return first, None, "invalid_schedule"
            # Score whole-line completion. Receipt evidence does not identify
            # the individual portion delivered by a partial shipment.
            promised = max(dates)
        if promised and promised < ack.acknowledged_on:
            return first, None, "invalid_dates"
        latest = (
            Commitment(
                reference=ack.reference,
                acknowledged=ack.acknowledged_on,
                promised=promised,
                revision=str(revision),
                split=bool(portions),
            )
            if promised
            else None
        )
        first = first or latest
    return first, latest, "scored" if first and latest else "missing_promise"


def _status(order, balance, arrivals, as_of):
    if order["status"] == "cancelled":
        return "cancelled"
    if order["status"] in ("sending", "uncertain"):
        return "unverified"
    if Decimal(balance.rejected_quantity):
        return "returned"
    if Decimal(balance.held_quantity):
        return "inspection"
    if Decimal(balance.open_quantity):
        return "open"
    if any(event.received_date > as_of for event in arrivals):
        return "invalid_dates"
    if any(event.posted_revision < order["issued_revision"] for event in arrivals):
        return "different_issue"
    return None


def score_order(order, document, confirmations, arrivals, as_of, query):
    by_line = defaultdict(list)
    for event in arrivals:
        by_line[event.line_id].append(event)
    for line, balance in zip(document.lines, balances(document, arrivals), strict=True):
        if query.part_number and query.part_number != line.part_number:
            continue
        events = by_line[line.line_id]
        status = _status(order, balance, events, as_of)
        first = latest = completed = None
        if status is None:
            completed = max((event.received_date for event in events if event.operation == "receive_po"), default=None)
            if completed:
                first, latest, status = _promise(
                    document, line, confirmations, events, order["issued_revision"], completed
                )
            else:
                status = "unverified"
        yield PromiseLine(
            order_id=str(order["order_id"]),
            po_number=order["po_number"],
            issued_revision=str(order["issued_revision"]),
            line_id=line.line_id,
            part_number=line.part_number,
            supplier_id=document.supplier_id,
            stock_quantity=line.stock_quantity,
            stock_unit=line.stock_unit,
            completed=completed,
            first=first,
            latest=latest,
            status=status,
        )


def _issued(connection, query):
    # An unissued amendment must never replace the order quantity being scored.
    return connection.execute(
        """SELECT p.order_id,p.status,p.issued_revision,i.po_number,i.document
        FROM companion_service.purchase_current p
        JOIN companion_service.purchase_revisions i
          ON i.order_id=p.order_id AND i.revision=p.issued_revision
        WHERE (%(supplier)s::text IS NULL OR i.document->>'supplier_id'=%(supplier)s)
          AND (%(part)s::text IS NULL OR EXISTS (
              SELECT 1 FROM jsonb_array_elements(i.document->'lines') line
              WHERE line->>'part_number'=%(part)s))
        ORDER BY i.recorded_at DESC,p.order_id DESC LIMIT %(limit)s""",
        {"supplier": query.supplier_id, "part": query.part_number, "limit": MAX_ORDERS + 1},
    ).fetchall()


def _timeline(connection, orders):
    # Read only confirmation and verified receipt evidence. Paging the visible
    # PO journal would lose early promises on orders with a long history.
    events = connection.execute(
        """SELECT order_id,revision,action,evidence->'confirmation' AS confirmation,
                  intent->'receipt' AS receipt,evidence->>'receiver_number' AS receiver_number
           FROM companion_service.purchase_revisions
           WHERE order_id=ANY(%s::bigint[]) AND (action='acknowledge' OR (
               intent ? 'receipt' AND evidence->>'status'='verified' AND action=intent->>'operation'))
           ORDER BY order_id,revision""",
        ([order["order_id"] for order in orders],),
    ).fetchall()
    confirmations, arrivals = defaultdict(list), defaultdict(list)
    for event in events:
        number = event["order_id"]
        if event["action"] == "acknowledge":
            item = SupplierConfirmation.model_validate_json(json.dumps(event["confirmation"]))
            confirmations[number].append((event["revision"], item))
        else:
            item = event["receipt"] | {
                "receiver_number": event["receiver_number"],
                "operation": event["action"],
                "posted_revision": event["revision"],
            }
            arrivals[number].append(Arrival.model_validate_json(json.dumps(item)))
    return confirmations, arrivals


def promise_report(store, actor, context, query):
    today = date.today()
    with store.transaction() as connection:
        store.state(connection)
        authorize_permission(connection, actor, "purchasing")
        issued = _issued(connection, query)
        orders = issued[:MAX_ORDERS]
        confirmations, arrivals = _timeline(connection, orders)
    groups, names = defaultdict(list), {}
    items = []
    for order in orders:
        document = document_of(order)
        number = order["order_id"]
        group = document.supplier_id
        names.setdefault(group, document.supplier_name)
        for row in score_order(order, document, confirmations[number], arrivals[number], today, query):
            items.append(row)
            groups[group].append(row)
    suppliers = tuple(
        SupplierScore(supplier_id=key, supplier_name=names[key], **totals(rows).model_dump())
        for key, rows in sorted(groups.items())
    )
    with store.transaction() as connection:
        authorize_permission(connection, actor, "purchasing")
    return PromiseResponse(
        contract="companion-v1",
        context=context,
        as_of=today,
        order_count=len(orders),
        limited=len(issued) > MAX_ORDERS,
        overall=totals(items),
        suppliers=suppliers,
        items=tuple(items),
    )
