"""Check reviewed PC/MRP inputs before claiming a native operation."""

import re
from decimal import Decimal

from .purchase_values import PurchaseConflict, PurchaseErrorCode


def check_native_text(value: str, limit: int, error_code: PurchaseErrorCode):
    """The writer must round-trip the exact text through Windows-1252."""
    try:
        if len(value.encode("cp1252")) > limit:
            raise PurchaseConflict(error_code)
    except UnicodeEncodeError as error:
        raise PurchaseConflict(error_code) from error


def _check_payment_terms(terms):
    if re.fullmatch(r"NET *[0-9]{1,3}", terms, re.I):
        return
    for match in re.finditer("NET", terms, re.I):
        # Within Windows-1252, .NET word characters are letters, decimal
        # digits and underscore. Python's \w also includes fractions.
        previous = terms[match.start() - 1] if match.start() else ""
        if not (previous.isalpha() or previous.isdecimal() or previous == "_"):
            raise PurchaseConflict("unsupported_payment_terms")


def _check_order_line(line):
    for amount in (line.purchase_quantity, line.stock_quantity):
        value = Decimal(amount)
        if value >= 10_000_000 or value % Decimal("0.001"):
            raise PurchaseConflict("invalid_order_quantity")
    # The writer requires both the gross and discounted stock-unit costs to
    # round-trip through six decimals. Division followed by rounding can hide
    # an inexact pack price, so check integral millionths instead.
    ratio = Decimal(line.units_per_purchase)
    gross = Decimal(line.offer.price)
    discount = Decimal(line.offer.discount_percent or "0")
    if ratio >= 10_000_000 or gross >= 10_000_000 or gross >= ratio * 10_000_000:
        raise PurchaseConflict("invalid_order_unit")
    if gross * 1_000_000 % ratio or gross * (100 - discount) * 10_000 % ratio:
        raise PurchaseConflict("invalid_order_unit")


def validate_native_order(document, operation):
    # The detached writer accepts USD. Preserve the original RFQ and its
    # currency for comparison and drafting, including a review without a writer.
    if operation in {"issue_po", "amend_po"} and document.currency != "USD":
        raise PurchaseConflict("unsupported_order_currency")
    check_native_text(document.supplier_id, 9, "invalid_order_supplier")
    check_native_text(document.supplier_name, 41, "invalid_order_supplier")
    check_native_text(document.terms, 20, "invalid_payment_terms")
    check_native_text(document.ship_to, 254, "invalid_ship_to")
    check_native_text(document.reference, 128, "invalid_order_reference")
    check_native_text(document.related_document or "", 21, "invalid_related_document")
    check_native_text(document.notes, 4096, "invalid_supplier_instructions")
    for line in document.lines:
        check_native_text(line.part_number, 31, "invalid_order_part")
        check_native_text(line.description, 90, "invalid_order_description")
        check_native_text(line.stock_unit, 6, "invalid_native_unit")
        check_native_text(line.purchase_unit, 6, "invalid_native_unit")
        if operation in {"issue_po", "amend_po"}:
            _check_order_line(line)
    # The writer calculates PAYDATE only on a new Receiver or debit. Catch
    # unsupported terms before an issue or amendment can strand the shipment.
    # Existing orders can still be cancelled, corrected or released from hold.
    if operation in {"issue_po", "amend_po", "receive_po", "reject_receipt"}:
        _check_payment_terms(document.terms.strip())
