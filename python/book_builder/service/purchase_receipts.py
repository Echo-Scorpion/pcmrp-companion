"""A receipt is in stock units. Inspection transfers stock, never receives it twice."""

from collections import defaultdict
from datetime import date
from decimal import Decimal

from .purchase_preflight import check_native_text
from .purchase_values import HeldReceipt, PurchaseConflict, ReceiptBalance
from .receipt_review_values import INSPECTION_AREAS
from .receipt_reviews import check_lot_movement


def _correction_block(line, original, remaining, superseded):
    if remaining != Decimal(original.stock_quantity):
        return "hold_processed"
    if original.receiver_number in superseded:
        return "later_receipt"
    # Both stock and purchase quantities must be exact thousandths. For a ratio
    # of n/d, the smallest common decrement is n thousandths of the stock unit.
    numerator, _ = Decimal(line.units_per_purchase).as_integer_ratio()
    if remaining * 1000 <= numerator:
        return "minimum_quantity"
    return None


def balances(document, events, *, superseded=frozenset()):
    available = defaultdict(Decimal)
    rejected = defaultdict(Decimal)
    held = defaultdict(Decimal)
    original = {}
    for event in events:
        amount = Decimal(event.stock_quantity)
        key = (event.line_id, event.receiver_number)
        if event.operation == "receive_po":
            if event.area == "Stores":
                available[event.line_id] += amount
            else:
                held[key] += amount
                original[key] = event
        else:
            # A later arrival or stock on another Receiver cannot fund this movement.
            # Otherwise a negative Hold disappears from the projected positive holds.
            if amount > held[key]:
                raise PurchaseConflict("invalid_inspection")
            held[key] -= amount
            if event.operation == "accept_receipt":
                available[event.line_id] += amount
            elif event.operation == "reject_receipt":
                # A vendor return creates a separate debit without reopening the PO.
                rejected[event.line_id] += amount
    result = []
    for line in document.lines:
        holds = tuple(
            HeldReceipt(
                receiver_number=receiver,
                packing_slip=record.packing_slip,
                received_date=record.received_date,
                quantity=format(held[part, receiver], "f"),
                correction_block=_correction_block(line, record, held[part, receiver], superseded),
            )
            for (part, receiver), record in original.items()
            if part == line.line_id and held[part, receiver] > 0
        )
        usable = available[line.line_id]
        pending = sum((Decimal(item.quantity) for item in holds), Decimal(0))
        outstanding = Decimal(line.stock_quantity) - usable - pending - rejected[line.line_id]
        if outstanding < 0:
            raise PurchaseConflict("over_receipt")
        result.append(
            ReceiptBalance(
                line_id=line.line_id,
                usable_quantity=format(usable, "f"),
                held_quantity=format(pending, "f"),
                rejected_quantity=format(rejected[line.line_id], "f"),
                open_quantity=format(outstanding, "f"),
                holds=holds,
            )
        )
    return tuple(result)


def fulfillment_state(lines):
    if all(Decimal(item.open_quantity) == 0 and not item.holds for item in lines):
        return "received"
    if any(Decimal(item.usable_quantity) > 0 or Decimal(item.rejected_quantity) > 0 or item.holds for item in lines):
        return "partial"
    return "open"


def _check_quantity(order, command):
    amount = Decimal(command.receipt.stock_quantity)
    scaled = amount * 1000
    line = next(item for item in order.document.lines if item.line_id == command.receipt.line_id)
    ratio = Decimal(line.units_per_purchase)
    # Inspection acceptance moves stock directly. Only a purchase document
    # must also convert back to an exact purchase quantity.
    if (
        scaled != scaled.to_integral_value()
        or amount >= 10_000_000
        or (command.action != "accept_receipt" and (scaled % ratio or amount >= ratio * 10_000_000))
    ):
        raise PurchaseConflict("invalid_receipt_unit")


def validate_receipt(order, command):
    if order.status not in {"open", "partial"} or not order.po_number:
        raise PurchaseConflict("invalid_order_transition")
    change = command.receipt
    balance = next((x for x in order.balances if x.line_id == change.line_id), None)
    if not balance or change.received_date > date.today():
        raise PurchaseConflict("invalid_receipt")
    check_native_text(change.packing_slip, 20, "invalid_packing_slip")
    check_native_text(command.reason, 4096, "invalid_native_reason")
    if command.action == "receive_po":
        if change.receiver_number or change.area not in {"Stores", "Hold"}:
            raise PurchaseConflict("invalid_receipt")
        if any(
            event.operation == "receive_po"
            and event.line_id == change.line_id
            and event.packing_slip.casefold() == change.packing_slip.casefold()
            for event in order.receipts
        ):
            raise PurchaseConflict("duplicate_receipt")
        if Decimal(change.stock_quantity) > Decimal(balance.open_quantity):
            raise PurchaseConflict("over_receipt")
        _check_quantity(order, command)
        return
    source = next((x for x in balance.holds if x.receiver_number == change.receiver_number), None)
    if (
        not source
        or change.area != INSPECTION_AREAS[command.action]
        or source.packing_slip != change.packing_slip
        or source.received_date > change.received_date
        or Decimal(change.stock_quantity) > Decimal(source.quantity)
    ):
        raise PurchaseConflict("invalid_inspection")
    if command.action == "correct_receipt" and (
        source.correction_block or Decimal(change.stock_quantity) >= Decimal(source.quantity)
    ):
        raise PurchaseConflict("invalid_correction")
    if command.action in {"accept_receipt", "reject_receipt"}:
        check_lot_movement(source, command)
    _check_quantity(order, command)


def check_amendment(order, replacement):
    """Do not lose traceability to any receiver, or reduce below committed stock."""
    if order.status != "draft" or order.document.change != "amend_po":
        return
    # Freight belongs to the whole order. Line two can arrive before the
    # line that carries the approved amount in pc/MRP.
    if order.receipts and (
        order.issued_document is None
        or (order.issued_document.freight is None) != (replacement.freight is None)
        or Decimal(order.issued_document.freight or "0") != Decimal(replacement.freight or "0")
    ):
        raise PurchaseConflict("received_freight")
    by_id = {line.line_id: line for line in replacement.lines}
    for old in order.document.lines:
        if any(event.line_id == old.line_id for event in order.receipts):
            updated = by_id.get(old.line_id)
            if (
                not updated
                or updated.stock_unit != old.stock_unit
                or updated.units_per_purchase != old.units_per_purchase
            ):
                raise PurchaseConflict("invalid_amendment")
    balances(replacement, order.receipts)
