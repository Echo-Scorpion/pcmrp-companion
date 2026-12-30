"""Allocate an order's freight once, independent of which line is delivered first."""

import re
from decimal import Decimal

from .purchase_values import FreightComparison, PurchaseConflict, ReceiptFreight


def _receiver_charges(events):
    charges = {}
    for event in events:
        if event.operation == "receive_po":
            if event.receiver_number in charges:
                raise PurchaseConflict("unverified_freight")
            charges[event.receiver_number] = event.freight_charged
    return charges


def freight_summary(document, events, invoices=()):
    approved = Decimal(document.freight or "0")
    assigned = Decimal(0)
    extra = Decimal(0)
    complete = True
    seen = set()
    for event in events:
        if event.operation != "receive_po":
            continue
        # Historical receipts have the whole PO's terms, not a verified receiver charge.
        if event.freight_charged is None or event.receiver_number in seen:
            complete = False
        else:
            assigned += Decimal(event.freight_charged)
        seen.add(event.receiver_number)
        extra += Decimal(event.extra_freight or "0")
    available = approved + extra - assigned
    return ReceiptFreight(
        invoices=invoices,
        approved=document.freight,
        extra=f"{extra:.2f}",
        assigned=f"{assigned:.2f}" if complete else None,
        remaining=f"{available:.2f}" if complete and available >= 0 else None,
    )


def shipment_freight(order, command):
    summary = order.freight_summary
    if not summary or summary.remaining is None:
        raise PurchaseConflict("unverified_freight")
    allocation = {"assigned": summary.assigned, "charge": summary.remaining}
    fee = command.extra_freight
    total = Decimal(summary.remaining) + Decimal(fee.amount if fee else "0")
    if total > Decimal("999.99"):
        raise PurchaseConflict("shipment_freight_changed")
    if fee:
        if total != Decimal(fee.reviewed_shipment_total) or any(
            event.operation == "receive_po" and event.packing_slip.casefold() == command.receipt.packing_slip.casefold()
            for event in order.receipts
        ):
            raise PurchaseConflict("shipment_freight_changed")
        allocation.update(extra=f"{Decimal(fee.amount):.2f}", charge=f"{total:.2f}")
    return allocation


def recovered_freight(order, charges):
    """Check the entire receiver set before attaching any previously missing evidence."""
    known = _receiver_charges(order.receipts)
    if order.status not in {"partial", "received", "cancelled", "open"} or None not in known.values():
        raise PurchaseConflict("invalid_order_transition")
    if (
        not isinstance(charges, dict)
        or charges.keys() != known.keys()
        or any(
            not isinstance(value, str)
            or not re.fullmatch(r"(?:0|[1-9]\d{0,2})\.\d{2}", value, re.ASCII)
            or (known[key] is not None and known[key] != value)
            for key, value in charges.items()
        )
    ):
        raise PurchaseConflict("unverified_freight")
    return {"receiver_freight": charges}


def compare_freight(order, invoice):
    """Compare one bill against its own receivers, not the entire PO or a prior invoice."""
    if order.status not in {"partial", "received", "cancelled", "open"} or not order.freight_summary:
        raise PurchaseConflict("invalid_order_transition")
    charges = _receiver_charges(order.receipts)
    receivers = set(invoice.receivers)
    current = {i.revision: i for i in order.freight_summary.invoices}
    if (
        len(receivers) != len(invoice.receivers)
        or not receivers.issubset(charges)
        or (invoice.supersedes and not current.pop(invoice.supersedes, None))
        or any(
            bill.reference.casefold() == invoice.reference.casefold() or receivers.intersection(bill.receivers)
            for bill in current.values()
        )
    ):
        raise PurchaseConflict("invoice_receivers")
    if any(charges[n] is None for n in receivers):
        raise PurchaseConflict("unverified_freight")
    amount = sum(Decimal(charges[n]) for n in receivers)
    return FreightComparison(
        **invoice.model_dump(),
        revision=str(int(order.revision) + 1),
        assigned=f"{amount:.2f}",
        difference=f"{Decimal(invoice.amount) - amount:.2f}",
    )
