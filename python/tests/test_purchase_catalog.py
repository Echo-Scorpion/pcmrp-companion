"""A catalog price is evidence for the saved quantity and never the supplier's quote."""

from types import SimpleNamespace

import pytest

from book_builder.service.purchase_catalog import CatalogReference, selected_options, selected_reference

BASE = dict(minimum_purchase="0", minimum_stock="0", price_per_stock_unit="8.245")
TIER = dict(minimum_purchase="2.5", minimum_stock="15", price_per_stock_unit="7.1250")


def catalog(breaks, **option):
    seller = dict(supplier_id="V1", name="Supplier", selectable=True, price_breaks=breaks, **option)
    other = seller | {"supplier_id": "V2", "price_breaks": [BASE | {"price_per_stock_unit": "49999.85"}]}
    terms = dict(
        stock_unit="FT", status="available", purchase_unit="RL", stock_per_purchase_unit="6", options=[seller, other]
    )
    retained = selected_options(terms, "V1")
    assert "49999.85" not in str(retained)
    return {"generation_id": "a" * 64, "result": {"008": retained}}


def at_quantity(snapshot, purchase, stock):
    line = SimpleNamespace(
        offer=SimpleNamespace(supplier_id="V1"),
        stock_unit="FT",
        part_number="008",
        purchase_unit="RL",
        purchase_quantity=purchase,
        units_per_purchase="6.00",
        stock_quantity=stock,
    )
    reference = selected_reference(snapshot, line, "Supplier")
    return reference.model_dump(mode="json")


def test_exact_tier_is_frozen_with_original_precision_and_no_other_supplier():
    source = catalog([BASE, TIER])
    assert at_quantity(source, "2.499", "14.994")["price_tier"] == BASE
    tier = at_quantity(source, "2.50", "15")["price_tier"]
    assert tier == TIER
    assert at_quantity(source, "3", "18")["price_tier"] == TIER
    assert "price_tier" not in at_quantity(catalog([TIER]), "2", "12")
    assert "price_tier" not in at_quantity(catalog([BASE, TIER]), "3", "3")


@pytest.mark.parametrize(
    "tiers",
    [
        [],
        [BASE, TIER, TIER],
        [TIER, BASE],
        [BASE, TIER | {"minimum_stock": "14"}],
        [BASE, TIER | {"minimum_stock": None}],
        [BASE, TIER | {"minimum_purchase": "NaN"}],
        [BASE, TIER | {"price_per_stock_unit": "Infinity"}],
        [BASE, TIER | {"price_per_stock_unit": "-4"}],
        [BASE, TIER | {"price_per_stock_unit": "0"}],
        [BASE, {"minimum_stock": "15"}],
    ],
)
def test_incomplete_conflicting_or_unsafe_breaks_do_not_guess_a_price(tiers):
    assert "price_tier" not in at_quantity(catalog(tiers), "3", "18")


def test_catalog_review_warning_and_older_reference_remain_unpriced():
    source = catalog([BASE], review_reason="Check volume pricing")
    retained = at_quantity(source, "1", "6")
    assert "price_tier" not in retained
    assert CatalogReference.model_validate(retained).model_dump(mode="json") == retained
