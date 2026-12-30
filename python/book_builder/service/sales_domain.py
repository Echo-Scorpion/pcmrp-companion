"""Companion-only sales transitions. No inventory, fulfillment posting or financial side effects."""

from decimal import ROUND_HALF_UP, Decimal, localcontext
from uuid import uuid4

from .sales_values import (
    SalesAmounts,
    SalesBalance,
    SalesChange,
    SalesConflict,
    SalesDocument,
    SalesItem,
    SalesSnapshot,
)

ZERO = Decimal(0)
_ALLOWED = {
    "draft": {"save", "confirm", "cancel"},
    "open": {"amend", "hold", "fulfill", "cancel"},
    "held": {"amend", "resume", "cancel"},
}
_ZERO_PLACES = frozenset("BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF".split())
_THREE_PLACES = frozenset("BHD IQD JOD KWD LYD OMR TND".split())


def number(value):
    """No exponents, floating point conversions or display-only zeroes in a planner quantity."""
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def money(line: SalesItem, quantity, currency):
    if currency is None or line.unit_price is None or line.tax_pct is None:
        return None
    digits = (
        0 if currency in _ZERO_PLACES else 3 if currency in _THREE_PLACES else 4 if currency in ("CLF", "UYW") else 2
    )
    step = Decimal(1).scaleb(-digits)

    def rounded(amount):
        return amount.quantize(step, rounding=ROUND_HALF_UP)

    # Each estimate rounds the extended line, its discount, then tax on the net.
    with localcontext() as ctx:
        ctx.prec = 60
        gross = rounded(Decimal(quantity) * Decimal(line.unit_price))
        discount = rounded(gross * Decimal(line.discount_pct) / 100)
        net = gross - discount
        tax = rounded(net * Decimal(line.tax_pct) / 100)
        return SalesAmounts(gross=str(gross), discount=str(discount), net=str(net), tax=str(tax), total=str(net + tax))


def sum_money(items):
    values = list(items)
    if not values or any(value is None for value in values):
        return None
    with localcontext() as ctx:
        ctx.prec = 60
        return SalesAmounts(
            **{
                field: str(sum((Decimal(getattr(value, field)) for value in values), ZERO))
                for field in SalesAmounts.model_fields
            }
        )


def deliveries(line):
    return line.releases if line.blanket else (line,)


def filled_quantity(line, fulfilled):
    return sum((Decimal(fulfilled.get(item.line_id, "0")) for item in deliveries(line)), ZERO)


def balances(snapshot: SalesSnapshot, status, blocked):
    """One calculation for register, acknowledgment, reports and planner. Never sum a cap with its releases."""
    result = {}
    for line in snapshot.document.lines:
        reason = blocked.get(line.line_id)
        portions = deliveries(line)
        fulfilled = filled_quantity(line, snapshot.fulfilled)
        scheduled = sum((Decimal(p.quantity) for p in portions), ZERO)
        for item in (line, *line.releases):
            cap = item is line and line.blanket
            quantity = Decimal(item.quantity)
            filled = fulfilled if cap else Decimal(snapshot.fulfilled.get(item.line_id, "0"))
            remaining = ZERO if status == "cancelled" else quantity - filled
            unreleased = quantity - scheduled if cap and status != "cancelled" else ZERO
            firm = remaining - unreleased if status == "open" else ZERO
            result[item.line_id] = SalesBalance(
                fulfilled=number(filled),
                remaining=number(remaining),
                unreleased=number(unreleased),
                firm=number(firm),
                projected="0" if reason else number(firm),
                blocked=reason,
                first_promised_on=snapshot.first_promises.get(item.line_id),
                amounts=money(line, quantity, snapshot.document.currency),
            )
    return result


def _assigned(item, previous, used):
    if item.line_id is None:
        item = item.model_copy(update={"line_id": uuid4().hex})
    elif item.line_id not in previous or item.line_id in used:
        raise SalesConflict("sales_identity")
    used.add(item.line_id)
    return item


def _identify(document: SalesDocument, prior: SalesSnapshot | None, *, committed):
    previous = {line.line_id: line for line in prior.document.lines} if prior else {}
    used = set()
    lines = []
    if sum(1 + len(line.releases) for line in document.lines) > 250:
        raise SalesConflict("sales_limit")
    for raw in document.lines:
        line = _assigned(raw, previous, used)
        old = previous.get(line.line_id)
        if (
            committed
            and old
            and (
                (old.part_number, old.unit, old.blanket) != (line.part_number, line.unit, line.blanket)
                or old.serial != line.serial
            )
        ):
            raise SalesConflict("sales_identity")
        prior_releases = {r.line_id for r in old.releases} if old else set()
        releases = tuple(_assigned(r, prior_releases, used) for r in line.releases)
        if (releases and not line.blanket) or sum((Decimal(r.quantity) for r in releases), ZERO) > Decimal(
            line.quantity
        ):
            raise SalesConflict("sales_releases")
        lines.append(line.model_copy(update={"releases": releases}))
    if prior and prior.fulfilled:
        available = {p.line_id: Decimal(p.quantity) for line in lines for p in deliveries(line)}
        if any(available.get(key, ZERO) < Decimal(value) for key, value in prior.fulfilled.items()):
            raise SalesConflict("sales_fulfilled")
        if any(
            getattr(prior.document, key) != getattr(document, key)
            for key in ("account_number", "customer_po", "currency", "ordered_on")
        ):
            raise SalesConflict("sales_identity")
    return document.model_copy(update={"lines": tuple(lines)})


def normalized(value):
    return " ".join(value.upper().split())


def _validate_commitment(snapshot):
    doc = snapshot.document
    if not all((doc.account_number, doc.customer, doc.customer_po, doc.bill_to, doc.ship_to, doc.terms)):
        raise SalesConflict("sales_incomplete")
    if snapshot.origin and normalized(doc.customer_po) in {
        normalized(snapshot.origin.customer_po),
        normalized(snapshot.origin.order_number),
    }:
        raise SalesConflict("sales_duplicate")
    if not doc.currency or any(line.unit_price is None or line.tax_pct is None for line in doc.lines):
        raise SalesConflict("sales_prices")
    for line in doc.lines:
        if not line.unit:
            raise SalesConflict("sales_part")
        for delivery in deliveries(line):
            if not all((delivery.requested_on, delivery.promised_on, delivery.required_on)):
                raise SalesConflict("sales_dates")


def _delivered(snapshot):
    return all(filled_quantity(line, snapshot.fulfilled) == Decimal(line.quantity) for line in snapshot.document.lines)


def new_draft(document, origin=None):
    return SalesSnapshot(
        document=_identify(document, None, committed=False),
        origin=origin,
        fulfilled={},
        first_promises={},
        fulfillment=None,
        generation_id=None,
    )


def transition(change: SalesChange, prior: SalesSnapshot | None, status, today):
    action = change.action
    if not prior:
        if action != "save":
            raise SalesConflict("sales_transition")
        return "draft", new_draft(change.document)
    if action not in _ALLOWED.get(status, ()):
        raise SalesConflict("sales_transition")
    if action != "save" and not change.reason:
        raise SalesConflict("sales_reason")

    snapshot = prior.model_copy(update={"fulfillment": None})
    if action in ("save", "amend"):
        document = _identify(change.document, prior, committed=action == "amend")
        if document == prior.document:
            raise SalesConflict("sales_no_change")
        snapshot = snapshot.model_copy(update={"document": document})
    if action == "save":
        return "draft", snapshot
    if action == "cancel":
        return "cancelled", snapshot
    if action == "hold":
        return "held", snapshot

    _validate_commitment(snapshot)
    portions = {p.line_id: p for line in snapshot.document.lines for p in deliveries(line)}
    promises = {key: prior.first_promises.get(key, portion.promised_on) for key, portion in portions.items()}
    if action == "fulfill":
        entry = change.fulfillment
        if entry.line_id not in portions or not snapshot.document.ordered_on <= entry.fulfilled_on <= today:
            raise SalesConflict("sales_quantity")
        amount = Decimal(snapshot.fulfilled.get(entry.line_id, "0")) + Decimal(entry.quantity)
        if amount > Decimal(portions[entry.line_id].quantity):
            raise SalesConflict("sales_quantity")
        snapshot = snapshot.model_copy(
            update={"fulfillment": entry, "fulfilled": snapshot.fulfilled | {entry.line_id: number(amount)}}
        )
    snapshot = snapshot.model_copy(update={"first_promises": promises, "generation_id": change.expected_generation})
    if _delivered(snapshot):
        return "fulfilled", snapshot
    return ("held" if action == "amend" and status == "held" else "open"), snapshot


def reset_copy(line: SalesItem):
    # A blanket template carries its allowance only. No original firm date, serial, release or receipt follows it.
    return line.model_copy(
        update={
            "line_id": None,
            "serial": "",
            "requested_on": None,
            "promised_on": None,
            "required_on": None,
            "releases": (),
        }
    )
