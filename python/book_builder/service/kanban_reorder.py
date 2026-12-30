"""A reviewed, non-binding supplier request for one released Buy card and open pull."""

import json
from dataclasses import dataclass
from decimal import Decimal
from hashlib import sha256
from time import time
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, field_validator

from . import kanban_reorder_schema
from .api_contract import Revision
from .kanban_catalog import current
from .kanban_reorder_mail import SupplierLetter, SupplierRelay, handoff
from .kanban_supply import supply
from .kanban_values import KanbanEmail, KanbanEmails, KanbanMore, KanbanSupply
from .lean_kanban import KanbanCard, KanbanDeskQuery, RefillEvent
from .lean_values import LeanBody, LeanConflict, LeanId, LeanResponse, stored
from .policy_values import Model
from .store import Forbidden
from .systems import require_system
from .users import authorize_permission

Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
Expiry = Annotated[int, Field(ge=1, le=9999999999)]
_REVIEW_SECONDS = 300


class KanbanReorderQuery(LeanBody):
    card_id: LeanId
    version: Revision
    request: Revision
    event: Revision
    email_choice: Literal["primary", "second"] | None = Field(default=None, exclude_if=lambda v: v is None)


class KanbanReorderSend(KanbanReorderQuery):
    preview_sha256: Digest
    expires: Expiry
    confirmed: Literal[True]

    @field_validator("confirmed", mode="before")
    @classmethod
    def explicit_consent(cls, value):
        if value is not True:
            raise ValueError("Confirm this reorder first")
        return value


class KanbanReorderPreview(Model):
    to: KanbanEmail
    to_more: KanbanMore = ()
    cc: KanbanEmails
    bcc: KanbanEmails
    subject: str
    message: str
    incoming: Annotated[tuple[KanbanSupply, ...], Field(max_length=64)]


class KanbanReorderView(LeanResponse):
    status: Literal["disabled", "ready", "blocked", "accepted", "refused", "uncertain"]
    operation_id: UUID | None = None
    event: Revision | None = None
    preview: KanbanReorderPreview | None = None
    preview_sha256: Digest | None = None
    expires: Expiry | None = None


@dataclass(slots=True)
class Attempt:
    """Only the request that made a new, committed claim can attempt a handoff."""

    operation_id: UUID
    relay: SupplierRelay | None
    fresh: bool = False


def bound(store):
    relay = getattr(store, "supplier_relay", None)
    if isinstance(relay, SupplierRelay) and relay.instance_id == store.database.instance_id:
        return relay
    return None


def authorize(connection, actor):
    authorize_permission(connection, actor, "purchasing")
    authorize_permission(connection, actor, "prepare_purchases")


def _status(connection, query):
    row = connection.execute(
        "SELECT r.operation_id,r.event,COALESCE(s.status,'uncertain') AS status "
        "FROM companion_service.kanban_reorders r LEFT JOIN companion_service.kanban_reorder_results s USING(operation_id) "
        "WHERE (r.card_id,r.version,r.request)=(%s,%s,%s)",
        (query.card_id, int(query.version), int(query.request)),
    ).fetchone()
    if row:
        return dict(operation_id=row["operation_id"], event=str(row["event"]), status=row["status"])
    return None


def _incoming(connection, card, query):
    selection = KanbanDeskQuery(
        expected_context=query.expected_context, view="supply", card_id=query.card_id, version=query.version
    )
    lines = []
    for _ in range(8):
        page = supply(connection, card, selection)
        lines.extend(page["supply"])
        if len(lines) > 64:
            break
        if page["next_offset"] is None:
            return tuple(lines)
        selection = selection.model_copy(update={"offset": page["next_offset"]})
    # Never imply there is no incoming stock after a truncated review.
    raise LeanConflict("kanban_supply")


def _released(connection, query):
    row = current(connection, query.card_id)
    if not row or row["retired"] or row["version"] != int(query.version) or not row["details"] or row["pending"]:
        raise LeanConflict("stale_lean")
    card = stored(KanbanCard, row["card"])
    refill = stored(RefillEvent, row["details"])
    if (
        card.card_id != query.card_id
        or card.retired
        or card.source_kind != "buy"
        or not card.supplier
        or not card.supplier.email
        or refill.state != "requested"
        or refill.line
        or refill.reference
        or refill.expected_date
        or (refill.request, refill.event) != (query.request, query.event)
        or (
            refill.requested_quantity is not None
            and (Decimal(refill.requested_quantity) != Decimal(card.refill) or refill.stock_unit != card.stock_unit)
        )
    ):
        raise LeanConflict("stale_lean")
    return card, refill


def _preview(connection, query, relay):
    card, refill = _released(connection, query)
    terms = card.supplier
    # Older clients can display one To address only. No extended handoff
    # may be prepared until a client explicitly selects its reviewed preset.
    if not query.email_choice and (terms.to_more or terms.subject or terms.message or terms.second_email):
        return None
    if query.email_choice == "second":
        terms = terms.second_email
    if not terms or not relay.permits(terms.email, terms.cc, terms.bcc, terms.to_more):
        return None
    item = card.design.item_code if card.design else None
    if any(value and ("@" in value or not value.isprintable()) for value in (card.part_number, item, card.stock_unit)):
        raise LeanConflict("kanban_supply")
    quantity = refill.remaining_quantity or card.refill
    lines = [
        "Hello,",
        "",
        "Please prepare this reorder and confirm the pack size, price and delivery date.",
        "Part " + card.part_number,
    ]
    if item:
        lines.append("Your item " + item)
    lines.extend(
        (
            f"Requested quantity · {quantity} {card.stock_unit} (stock units)",
            f"Reorder reference {card.card_id}/{query.version}/{refill.request}",
            *(("", terms.message) if terms.message else ()),
            "",
            "Please wait for an approved purchase order before shipping.",
            "",
            "Thank you",
        )
    )
    return KanbanReorderPreview(
        to=terms.email,
        to_more=terms.to_more,
        cc=terms.cc,
        bcc=terms.bcc,
        subject=terms.subject or "Reorder request for " + card.part_number,
        message="\n".join(lines),
        incoming=_incoming(connection, card, query),
    )


def _digest(body, preview, expires, relay):
    values = [
        body.expected_context.model_dump(mode="json"),
        relay.binding,
        body.card_id,
        body.version,
        body.request,
        body.event,
        expires,
        preview.model_dump(mode="json"),
    ]
    if body.email_choice:
        values.append(body.email_choice)
    return sha256(json.dumps(values, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def review(connection, _actor, query, _role, relay):
    if not kanban_reorder_schema.available(connection):
        return dict(status="disabled")
    status = _status(connection, query)
    if status:
        return status  # Check the original operation even after later placements or closure.
    preview = _preview(connection, query, relay) if relay else None
    if not preview:
        return dict(status="disabled")
    expires = int(time()) + _REVIEW_SECONDS
    return dict(
        status="ready",
        event=query.event,
        preview=preview,
        expires=expires,
        preview_sha256=_digest(query, preview, expires, relay),
    )


def _checked(connection, body, relay):
    if relay is None or not int(time()) < body.expires <= int(time()) + _REVIEW_SECONDS:
        raise LeanConflict("kanban_supply")
    preview = _preview(connection, body, relay)
    if not preview or _digest(body, preview, body.expires, relay) != body.preview_sha256:
        raise LeanConflict("kanban_supply")
    return preview


def claim(connection, actor, body, attempt):
    if not kanban_reorder_schema.available(connection) or _status(connection, body):
        raise LeanConflict("kanban_supply")
    _checked(connection, body, attempt.relay)
    claimed = connection.execute(
        "INSERT INTO companion_service.kanban_reorders"
        "(operation_id,card_id,version,request,event,actor_sid,preview_sha256) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING operation_id",
        (
            attempt.operation_id,
            body.card_id,
            int(body.version),
            int(body.request),
            int(body.event),
            actor.sid,
            body.preview_sha256,
        ),
    ).fetchone()
    if not claimed:
        raise LeanConflict("kanban_supply")
    attempt.fresh = True
    return "recorded", body.event, str(attempt.operation_id)


def _letter(store, actor, body, attempt):
    try:
        with store.transaction() as connection:
            store.state(connection)
            require_system(connection, actor, "kanban", supervise=True)
            authorize(connection, actor)
            relay = bound(store)
            if not relay or relay is not attempt.relay:
                return None
            preview = _checked(connection, body, relay)
            return SupplierLetter(
                attempt.operation_id,
                preview.to,
                preview.cc,
                preview.bcc,
                preview.subject,
                preview.message,
                preview.to_more,
            )
    except (Forbidden, LeanConflict):
        return None


def deliver(store, actor, body, attempt):
    if not attempt.fresh:
        return
    attempt.fresh = False
    # The immutable claim is already durable. A crash from here onwards is
    # deliberately uncertain and a command replay can never dispatch again.
    letter = _letter(store, actor, body, attempt)

    def live():
        return _letter(store, actor, body, attempt) == letter

    # No database lease or global write lock is held through the relay.
    status = handoff(attempt.relay, letter, live) if letter else "blocked"
    with store.transaction(write=True) as connection:
        store.state(connection)
        connection.execute(
            "INSERT INTO companion_service.kanban_reorder_results(operation_id,status) VALUES (%s,%s)",
            (attempt.operation_id, status),
        )
