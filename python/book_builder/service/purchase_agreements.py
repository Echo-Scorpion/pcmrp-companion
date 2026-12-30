"""Order agreements limit future releases. Only an issued release adds supply."""

from collections import defaultdict
from datetime import date
from decimal import Decimal, localcontext

from .purchase_receipts import balances
from .purchase_values import AgreementBalance, AgreementOverview, PurchaseConflict


def overview(document, releases):
    """Reserve each draft once and retain posted units until pc/MRP accepts any reduction."""
    posted = defaultdict(Decimal)
    reserved = defaultdict(Decimal)
    count = pending = 0
    with localcontext() as ctx:
        ctx.prec = 60
        for status, current, issued, events in releases:
            count += 1
            if status == "cancelled":
                if issued:
                    physical = {line.line_id: line for line in balances(issued, events)}
                    for line in issued.lines:
                        # Rejections stay received against the initial PO. Corrections do reopen it.
                        posted[line.part_number] += Decimal(line.stock_quantity) - Decimal(
                            physical[line.line_id].open_quantity
                        )
                continue
            if status in {"draft", "submitted", "approved", "sending", "uncertain"}:
                pending += 1
            previous = {item.part_number: Decimal(item.stock_quantity) for item in issued.lines} if issued else {}
            for part, quantity in previous.items():
                posted[part] += quantity
            for item in current.lines:
                delta = Decimal(item.stock_quantity) - previous.get(item.part_number, Decimal(0))
                reserved[item.part_number] += max(delta, Decimal(0))
        amounts = tuple(
            AgreementBalance(
                part_number=item.part_number,
                committed=format(posted[item.part_number], "f"),
                reserved=format(reserved[item.part_number], "f"),
                remaining=format(
                    Decimal(item.stock_quantity) - posted[item.part_number] - reserved[item.part_number], "f"
                ),
            )
            for item in document.lines
        )
    return AgreementOverview(balances=amounts, release_count=count, pending_count=pending)


def check_agreement(connection, document, order_id):
    if not document.related_document or not document.delivery_date or document.delivery_date < date.today():
        raise PurchaseConflict("incomplete_blanket")
    duplicate = connection.execute(
        """SELECT 1 FROM companion_service.purchase_current p
        WHERE p.order_id<>%s AND p.status<>'cancelled' AND p.document->>'blanket'='true'
        AND p.document->>'supplier_id'=%s AND lower(p.document->>'related_document')=lower(%s)
        LIMIT 1""",
        (int(order_id), document.supplier_id, document.related_document),
    ).fetchone()
    if duplicate:
        raise PurchaseConflict("duplicate_blanket")


def check_release(document, contract, usage):
    if (
        document.blanket
        or document.supplier_id != contract.supplier_id
        or document.supplier_name != contract.supplier_name
        or document.currency != contract.currency
    ):
        raise PurchaseConflict("outside_blanket")
    if document.terms != contract.terms or document.related_document != contract.related_document:
        raise PurchaseConflict("outside_blanket")
    if not contract.delivery_date or date.today() > contract.delivery_date:
        raise PurchaseConflict("blanket_expired")
    if document.delivery_date and document.delivery_date > contract.delivery_date:
        raise PurchaseConflict("outside_blanket")
    capacity = {entry.part_number: Decimal(entry.remaining) for entry in usage.balances}
    agreed = {entry.part_number: entry for entry in contract.lines}
    for item in document.lines:
        base = agreed.get(item.part_number)
        if (
            not base
            or item.request_id != base.request_id
            or item.offer != base.offer
            or item.purchase_unit != base.purchase_unit
            or item.stock_unit != base.stock_unit
            or item.units_per_purchase != base.units_per_purchase
            or (item.expected_date and item.expected_date > contract.delivery_date)
        ):
            raise PurchaseConflict("outside_blanket")
        if Decimal(item.stock_quantity) > capacity[item.part_number]:
            raise PurchaseConflict("blanket_limit")


def check_closure(order, action):
    if action == "close_blanket" and order.status == "blanket":
        if order.agreement.pending_count:
            raise PurchaseConflict("pending_releases")
        return "closed_blanket"
    if action == "reopen_blanket" and order.status == "closed_blanket":
        if order.document.delivery_date < date.today():
            raise PurchaseConflict("blanket_expired")
        return "blanket"
    raise PurchaseConflict("invalid_order_transition")
