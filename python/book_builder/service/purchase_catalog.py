"""Retain selected catalog evidence separately from the supplier's agreed price."""

from decimal import Decimal, DecimalException, InvalidOperation, localcontext
from typing import Annotated

from pydantic import Field, ValidationError

from .policy_values import Model, PartNumber


class CatalogQuery(Model):
    supplier_id: Annotated[str, Field(min_length=1, max_length=256)]
    parts: Annotated[tuple[PartNumber, ...], Field(min_length=1, max_length=25)]


class PriceTier(Model):
    minimum_stock: str | None
    minimum_purchase: str
    price_per_stock_unit: str


class CatalogReference(Model):
    generation_id: str
    vendor_part_number: str | None = None
    payment_terms: str | None = None
    lead_time_days: str | None = None
    currency: str | None = None
    price_date: str | None = None
    purchase_unit: str | None = None
    stock_per_purchase_unit: str | None = None
    price_tier: PriceTier | None = Field(default=None, exclude_if=lambda value: value is None)


def match_supplier(terms, supplier_id, supplier_name, stock_unit):
    if (
        not supplier_id
        or supplier_id.lower().startswith("manual:")
        or not stock_unit
        or terms.get("status") != "available"
        or terms.get("stock_unit") != stock_unit
    ):
        return None
    matches = [option for option in terms["options"] if option["supplier_id"] == supplier_id]
    if len(matches) != 1 or not matches[0]["selectable"] or matches[0]["name"] != supplier_name:
        return None
    return matches[0]


def matches_ratio(value, quoted):
    if not value or not quoted:
        return False
    try:
        amount = Decimal(value)
        return amount.is_finite() and amount > 0 and amount == Decimal(quoted)
    except (InvalidOperation, TypeError, ValueError):
        return False


def selected_options(terms, supplier_id):
    """Only the selected vendor's terms cross the internal worker boundary."""
    keys = {
        "supplier_id",
        "name",
        "selectable",
        "vendor_part_number",
        "payment_terms",
        "lead_time_days",
        "currency",
        "price_date",
        "price_breaks",
        "review_reason",
    }
    return {
        "stock_unit": terms.get("stock_unit"),
        "status": terms["status"],
        "purchase_unit": terms.get("purchase_unit"),
        "stock_per_purchase_unit": terms.get("stock_per_purchase_unit"),
        "options": [
            {key: option.get(key) for key in keys}
            for option in terms.get("options", ())
            if option["supplier_id"] == supplier_id
        ][:2],
    }


def _price_tier(option, terms, line):
    # pc/MRP prices are per stock unit. The thresholds are in purchase units.
    # Reject an incomplete ladder rather than silently falling back to the base price.
    breaks = option.get("price_breaks")
    if (
        option.get("review_reason")
        or not isinstance(breaks, (tuple, list))
        or not 1 <= len(breaks) <= 15
        or not terms.get("purchase_unit")
        or not matches_ratio(terms.get("stock_per_purchase_unit"), line.units_per_purchase)
    ):
        return None
    previous = Decimal(-1)
    selected = None
    try:
        with localcontext() as ctx:
            ctx.prec = 60
            quantity = Decimal(line.purchase_quantity)
            ratio = Decimal(line.units_per_purchase)
            if quantity * ratio != Decimal(line.stock_quantity):
                return None
            for raw in breaks:
                tier = PriceTier.model_validate(raw)
                minimum = Decimal(tier.minimum_purchase)
                price = Decimal(tier.price_per_stock_unit)
                if (
                    not price.is_finite()
                    or price <= 0
                    or not minimum.is_finite()
                    or minimum < 0
                    or minimum <= previous
                    or tier.minimum_stock is None
                    or minimum * ratio != Decimal(tier.minimum_stock)
                ):
                    return None
                if minimum <= quantity:
                    selected = tier
                previous = minimum
    except (DecimalException, ValidationError):
        return None
    return selected


def selected_reference(snapshot, line, supplier_name):
    """Snapshot display facts only. A recorded supplier reply is the only authority for the price."""
    if not snapshot:
        return None
    terms = snapshot["result"].get(line.part_number)
    if not terms:
        return None
    option = match_supplier(terms, line.offer.supplier_id, supplier_name, line.stock_unit)
    if not option:
        return None
    return CatalogReference(
        generation_id=snapshot["generation_id"],
        vendor_part_number=option.get("vendor_part_number"),
        payment_terms=option.get("payment_terms"),
        lead_time_days=option.get("lead_time_days"),
        currency=option.get("currency"),
        price_date=option.get("price_date"),
        purchase_unit=terms.get("purchase_unit"),
        stock_per_purchase_unit=terms.get("stock_per_purchase_unit"),
        price_tier=_price_tier(option, terms, line),
    )
