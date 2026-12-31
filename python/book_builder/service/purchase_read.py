"""A bounded buyer report and seller terms. Both use the selected inventory generation."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from pcmrp.purchase_reporting import DeliveryOutcome

from .policy_values import Model, PartNumber
from .purchase_catalog import PriceTier
from .purchase_values import Text
from .quote_values import QuoteText


class BuyerReportQuery(Model):
    scope: Literal["open", "late", "partial", "undated", "history", "excluded", "performance"] = "open"
    part_number: PartNumber | None = None
    supplier_id: QuoteText | None = None
    search: Text = ""
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    limit: Annotated[int, Field(ge=1, le=250)] = 100
    due_from: date | None = Field(default=None, exclude_if=lambda value: value is None)
    due_to: date | None = Field(default=None, exclude_if=lambda value: value is None)
    outcome: DeliveryOutcome | None = Field(default=None, exclude_if=lambda value: value is None)
    missing_supplier: bool = Field(default=False, exclude_if=lambda value: not value)
    supplier_offset: int = Field(default=0, ge=0, le=1000000, exclude_if=lambda value: not value)
    supplier_limit: int = Field(default=100, ge=1, le=250, exclude_if=lambda value: value == 100)

    @model_validator(mode="after")
    def delivery_filters(self):
        if self.scope != "performance" and (
            self.due_from
            or self.due_to
            or self.outcome
            or self.missing_supplier
            or self.supplier_offset
            or self.supplier_limit != 100
        ):
            raise ValueError("Delivery filters require the supplier performance report")
        if self.due_from and self.due_to and self.due_from > self.due_to:
            raise ValueError("The start date cannot be after the end date")
        if self.missing_supplier and self.supplier_id:
            raise ValueError("Select either a supplier ID or lines without an ID")
        return self


class DeliveryCounts(Model):
    total: int
    eligible: int
    on_time: int
    late: int
    missing: int
    closed_short: int
    open_overdue: int
    open: int
    excluded: int


class SupplierDelivery(DeliveryCounts):
    supplier_id: str
    supplier_name: str | None


class DeliveryPerformance(Model):
    as_of: date
    overall: DeliveryCounts
    supplier_total: int
    suppliers: Annotated[tuple[SupplierDelivery, ...], Field(max_length=250)]


class PlannedArrival(Model):
    supply_id: str
    day: date
    stock_quantity: str


class PurchaseActivity(Model):
    # A retained order need not have a matching part in this generation.
    inventory_description: str | None = Field(default=None, exclude_if=lambda value: value is None)
    po_number: str
    item_number: str
    part_number: str
    supplier_id: str
    supplier_name: str
    order_date: date | None
    due_date: date | None
    last_receipt: date | None
    terms: str
    unit: str | None
    stock_unit: str | None
    ordered: str | None
    received: str | None
    stock_open: str | None
    cost: str | None
    alternate_currency: str | None
    status: Literal["open", "partial", "fulfilled", "excluded", "closed"]
    currency: str | None
    late: bool
    rejected: str | None = None
    related_document: str | None = None
    original_required: date | None = None
    original_ship: date | None = None
    revised_ship: date | None = None
    acknowledged: bool | None = None
    freight: str | None = None
    discount_percent: str | None = None
    tax_percent: str | None = None
    outcome: DeliveryOutcome | None = Field(default=None, exclude_if=lambda value: value is None)
    planning_arrivals: tuple[PlannedArrival, ...] | None = Field(default=None, exclude_if=lambda value: value is None)


class BuyerReportPage(Model):
    captured: bool
    planning_snapshot: str | None = Field(default=None, exclude_if=lambda value: value is None)
    planning_day: date | None = Field(default=None, exclude_if=lambda value: value is None)
    items: Annotated[tuple[PurchaseActivity, ...], Field(max_length=250)]
    total: int
    open_count: int
    late_count: int
    partial_count: int
    undated_count: int
    excluded_count: int
    history_count: int = 0
    performance: DeliveryPerformance | None = Field(default=None, exclude_if=lambda value: value is None)


class VendorTerms(Model):
    supplier_id: str
    name: str
    vendor_part_number: str | None
    selectable: bool
    review_reason: str | None
    source_status: str | None
    payment_terms: str | None
    currency: str | None
    price_breaks: Annotated[tuple[PriceTier, ...], Field(max_length=15)]
    lead_time_days: str | None
    price_date: date | None
    ship_to_address: str | None


class SupplierProjection(Model):
    status: Literal["available", "no_match", "not_captured", "invalid"]
    stock_unit: str | None = None
    purchase_unit: str | None = None
    stock_per_purchase_unit: str | None = None
    pack_size_stock: str | None = None
    options: tuple[VendorTerms, ...] = ()


class StockIdentity(Model):
    part_number: PartNumber
    stock_unit: QuoteText
    purchase_unit: QuoteText
    units_per_purchase: QuoteText


class SupplierCheck(Model):
    """Private check in one immutable view, never an API input."""

    supplier_id: QuoteText
    supplier_name: QuoteText
    lines: Annotated[tuple[StockIdentity, ...], Field(min_length=1, max_length=25)]
