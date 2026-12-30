"""Bounded checks on reviewed order data at the detached writer boundary."""

from datetime import date
from decimal import Decimal
from fractions import Fraction
from itertools import product
from types import SimpleNamespace
from uuid import UUID

import pytest

from book_builder.service.purchase_catalog import CatalogReference
from book_builder.service.purchase_dispatch import _intent
from book_builder.service.purchase_preflight import validate_native_order
from book_builder.service.purchase_terms import verify_seller
from book_builder.service.purchase_values import PurchaseConflict


def _document():
    offer = SimpleNamespace(supplier_id="V1", price="5", discount_percent="10", tax_percent="0", revision="1")
    line = SimpleNamespace(
        part_number="TEST-01",
        description="Washer",
        stock_unit="EA",
        purchase_unit="BOX",
        purchase_quantity="3",
        stock_quantity="6",
        units_per_purchase="2",
        offer=offer,
        line_id=UUID(int=1),
        request_id="2",
        expected_date=date(2026, 12, 30),
    )
    return SimpleNamespace(
        supplier_id="V1",
        supplier_name="Test",
        currency="USD",
        terms="NET 30",
        ship_to="Dock",
        reference="",
        related_document=None,
        notes="",
        lines=[line],
        change="issue_po",
        change_reason="",
        freight="0",
        delivery_date=None,
    )


def _refusal(document, action):
    try:
        validate_native_order(document, action)
    except PurchaseConflict as error:
        return str(error)
    return None


def test_native_pack_admission_matches_exact_rational_stock_and_net_cost():
    document = _document()
    line = document.lines[0]
    # Denominator divisibility is independent of Decimal remainder and rounding.
    for packs, ratio, gross, discount in product(
        ("0.0001", "0.001", "0.004", "1", "2", "9999999.999", "10000000"),
        ("0.25", "1", "2", "3", "7", "10000000"),
        ("0", "0.000001", "0.000006", "1", "2.45", "9999999.999999", "10000000"),
        ("0", "0.01", "10", "100"),
    ):
        count, conversion, price, percent = map(Fraction, (packs, ratio, gross, discount))
        stock = count * conversion
        if stock >= 10**12:
            continue  # Outside the quoted-quantity wire type.
        per_unit = price / conversion
        net = per_unit * (100 - percent) / 100
        expected = None
        if any(value >= 10**7 or 1000 % value.denominator for value in (count, stock)):
            expected = "invalid_order_quantity"
        elif max(conversion, price, per_unit) >= 10**7 or any(10**6 % value.denominator for value in (per_unit, net)):
            expected = "invalid_order_unit"
        line.purchase_quantity = packs
        line.stock_quantity = format(Decimal(packs) * Decimal(ratio), "f")
        line.units_per_purchase = ratio
        line.offer.price = gross
        line.offer.discount_percent = discount
        for operation in ("issue_po", "amend_po"):
            assert _refusal(document, operation) == expected, (packs, ratio, gross, discount, operation)
        assert (line.purchase_quantity, line.units_per_purchase, line.offer.price, line.offer.discount_percent) == (
            packs,
            ratio,
            gross,
            discount,
        )


def test_native_currency_and_payment_rules_follow_the_operation_without_guessing_terms():
    document = _document()
    for currency, action in product(("USD", "EUR", "CAD", "MXN"), ("issue_po", "amend_po")):
        document.currency = currency
        assert _refusal(document, action) == (None if currency == "USD" else "unsupported_order_currency")
        assert document.currency == currency

    document.currency = "USD"
    for prefix, keyword, days in product(
        ("", "2/10 ", "½", "É", "9", "_"), ("NET", "nEt"), ("", "0", "  30", "999", " 1000", "30 EOM")
    ):
        document.terms = prefix + keyword + days
        # Letters, decimal digits and underscore make NET part of another word.
        simple = not prefix and days in ("0", "  30", "999")
        valid = simple or prefix in ("É", "9", "_")
        for action in ("issue_po", "amend_po", "receive_po", "reject_receipt"):
            assert _refusal(document, action) == (None if valid else "unsupported_payment_terms"), document.terms
        for action in ("cancel_po", "accept_receipt", "correct_receipt"):
            assert _refusal(document, action) is None


def test_prepared_intent_preserves_only_an_exact_current_supplier_item_and_pack():
    document = _document()
    actor = SimpleNamespace(sid="synthetic-operator")
    order = SimpleNamespace(document=document, order_id="1", po_number=None, revision="2")
    command = SimpleNamespace(receipt=None, reason="issue", expected_context=SimpleNamespace(instance_id=UUID(int=2)))
    line = document.lines[0]
    numbers = (None, "00042-aB", "42-aB", "00042-AB", "00-42")
    missing = object()
    for saved, current, ratio, unit in product(
        (*numbers, missing), numbers, ("2", "2.000000", "2.001", "0"), ("BOX", "EA")
    ):
        line.catalog = (
            None
            if saved is missing
            else CatalogReference(
                generation_id="approved",
                vendor_part_number=saved,
                purchase_unit="BOX",
                stock_per_purchase_unit="2",
            )
        )
        option = {"supplier_id": "V1", "name": "Test", "selectable": True, "vendor_part_number": current}
        terms = {
            "status": "available",
            "stock_unit": "EA",
            "purchase_unit": unit,
            "stock_per_purchase_unit": ratio,
            "options": [option],
        }
        snapshot = {"generation_id": "current", "result": {line.part_number: terms}}
        if current != saved or unit != "BOX" or ratio not in ("2", "2.000000"):
            expected = "supplier_unavailable" if current != saved else "supplier_units"
            with pytest.raises(PurchaseConflict, match=f"^{expected}$"):
                verify_seller(document, snapshot)
            continue
        verify_seller(document, snapshot)
        intent = _intent(actor, {"previous_operation_id": None}, order, command, UUID(int=3), "Fixture")
        assert intent["actor_name"] == "Fixture" and intent["actor_id"] == actor.sid
        (sent,) = intent["lines"]
        # Explicit null differs from a legacy intent with no supplier item field.
        assert sent["vendor_part_number"] == saved
        assert (sent["purchase_unit"], sent["units_per_purchase"], sent["stock_quantity"]) == ("BOX", "2", "6")
        assert (sent["price"], sent["discount_percent"]) == ("5", "10")
