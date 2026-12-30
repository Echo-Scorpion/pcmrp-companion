"""Typed, read-only comparison against the current shared Inventory selection."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field

from .api_contract import Digest, Revision
from .policy_values import Identity, Model, PartNumber
from .quote_values import Quantity, Unit

ReviewKind = Literal["delivery", "change", "cancel", "agreement"]


class DatedQuantity(Model):
    day: date
    quantity: Quantity


class ScenarioLine(Model):
    line_id: Identity
    part_number: PartNumber
    stock_unit: Unit
    purchase_unit: Unit
    supply_id: Identity
    ordered: Quantity
    ordered_stock: Quantity
    open_stock: str
    expected: date
    arrivals: Annotated[tuple[DatedQuantity, ...], Field(max_length=250)]
    next_open: str | None = None
    next_date: date | None = None
    addition: bool = False


class CapacityLine(Model):
    part_number: PartNumber
    stock_unit: Unit
    issued: str
    reserved: str
    free: str
    expires: date


class PurchaseScenario(Model):
    kind: ReviewKind
    supplier_id: Identity
    lines: Annotated[tuple[ScenarioLine, ...], Field(max_length=50)] = ()
    capacities: Annotated[tuple[CapacityLine, ...], Field(max_length=25)] = ()


class DemandChange(Model):
    demand_id: str
    sales_order: str
    root_part: str
    need_by: date | None
    short_before: str
    short_after: str
    late_before: str
    late_after: str


class AgreementForecast(Model):
    expires: date
    issued: str
    reserved: str
    by_expiry: str
    uncovered: str
    beyond: str
    undated: str
    at_risk: str
    exhausted_on: date | None
    first_beyond: date | None


class ReviewedLine(Model):
    part_number: PartNumber
    stock_unit: Unit
    open_before: str
    open_after: str
    risks: Annotated[tuple[DemandChange, ...], Field(max_length=50)]
    risk_count: int
    forecast: AgreementForecast | None = Field(default=None, exclude_if=lambda value: value is None)


class PurchasePlanningReview(Model):
    kind: ReviewKind
    token: Digest
    generation_id: Digest
    policy_revision: Revision
    business_date: date
    source_current: bool
    matched: bool = True
    lines: Annotated[tuple[ReviewedLine, ...], Field(max_length=50)]
