"""Synthetic receipt checks before a practice write can be claimed."""

from datetime import date
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.service.purchase_preflight import validate_native_order
from book_builder.service.purchase_receipts import validate_receipt
from book_builder.service.purchase_values import OrderHeader, PurchaseConflict, ReceiptBalance, ReceiptInput


def receipt(slip):
    line_id = uuid4()
    order = SimpleNamespace(
        status="open",
        po_number="123456",
        document=SimpleNamespace(lines=[SimpleNamespace(line_id=line_id, units_per_purchase="1")], terms="Net 30"),
        balances=[
            ReceiptBalance(
                line_id=line_id,
                usable_quantity="0",
                held_quantity="0",
                rejected_quantity="0",
                open_quantity="10",
                holds=(),
            )
        ],
        receipts=[],
    )
    arrival = ReceiptInput(
        line_id=line_id, stock_quantity="2", packing_slip=slip, received_date=date(2025, 4, 2), area="Hold"
    )
    return order, SimpleNamespace(action="receive_po", receipt=arrival, reason="")


def test_packing_slip_fits_the_native_field_without_truncating_or_replacing_characters():
    validate_receipt(*receipt("É–€" + "1" * 17))
    for slip in ("1" * 21, "SUPPLIER-漢", "FAIL\u0081"):
        with pytest.raises(PurchaseConflict, match="^invalid_packing_slip$"):
            validate_receipt(*receipt(slip))


def reviewed(terms="Net 30", currency="USD", **edits):
    draft = OrderHeader(supplier_id="ACME", terms=terms, **edits)
    return SimpleNamespace(**dict(draft), supplier_name="Acme", lines=[], currency=currency)


def test_issue_and_amendment_check_the_quote_currency_only_for_new_commitments():
    for action in ("issue_po", "amend_po"):
        with pytest.raises(PurchaseConflict, match="^unsupported_order_currency$"):
            validate_native_order(reviewed(currency="CAD"), action)
        validate_native_order(reviewed(), action)
    validate_native_order(reviewed(currency="CAD"), "cancel_po")


def test_posting_checks_the_reviewed_terms_without_guessing_a_pay_date_or_narrowing_drafts():
    for text in ("", "COD", "Net0", "nEt  999", "Internet", "bonnet", "ÉNET"):
        validate_native_order(reviewed(text), "receive_po")
    for text in ("2/10 NET 30", "NET 1000", "NETTO", "NET", "NET 30 days", "½NET 30"):
        doc = reviewed(text)
        for action in ("issue_po", "amend_po", "receive_po", "reject_receipt"):
            with pytest.raises(PurchaseConflict, match="^unsupported_payment_terms$"):
                validate_native_order(doc, action)
        for action in ("accept_receipt", "correct_receipt", "cancel_po"):
            validate_native_order(doc, action)


def test_field_limits_apply_at_posting_without_shortening_draft_values():
    validate_native_order(reviewed(terms="T" * 20, reference="É" * 128, ship_to="A" * 254), "issue_po")
    for field, value, code in (
        ("terms", "T" * 21, "invalid_payment_terms"),
        ("reference", "A" * 129, "invalid_order_reference"),
        ("ship_to", "B" * 255, "invalid_ship_to"),
        ("related_document", "C漢", "invalid_related_document"),
        ("notes", "❄", "invalid_supplier_instructions"),
    ):
        doc = reviewed(**{field: value})
        assert getattr(doc, field) == value
        with pytest.raises(PurchaseConflict, match=f"^{code}$"):
            validate_native_order(doc, "issue_po")


def test_native_order_checks_supplier_and_line_text_and_receipt_reason():
    doc = reviewed()
    line = SimpleNamespace(part_number="ABC", stock_unit="EA", purchase_unit="PACK", description="Bracket")
    doc.lines.append(line)
    for record, field, value, code in (
        (doc, "supplier_id", "1" * 10, "invalid_order_supplier"),
        (doc, "supplier_name", "A" * 42, "invalid_order_supplier"),
        (line, "part_number", "X" * 32, "invalid_order_part"),
        (line, "description", "A" * 91, "invalid_order_description"),
        (line, "purchase_unit", "BOX-001", "invalid_native_unit"),
    ):
        previous = getattr(record, field)
        setattr(record, field, value)
        with pytest.raises(PurchaseConflict, match=f"^{code}$"):
            validate_native_order(doc, "issue_po")
        setattr(record, field, previous)
    order, command = receipt("PACK-001")
    command.reason = "Replaced ❃"
    with pytest.raises(PurchaseConflict, match="^invalid_native_reason$"):
        validate_receipt(order, command)
