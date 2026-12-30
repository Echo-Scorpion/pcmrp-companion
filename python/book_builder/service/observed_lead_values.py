"""Closed wire types for evidence and optional, scenario-only lead decisions."""

from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import Field, model_validator

from pcmrp.purchase_reporting import DeliveryOutcome

from .api_contract import Cursor, Digest, Revision, ServiceContext
from .policy_values import Model
from .purchase_values import Text
from .quote_values import QuoteText

LeadKind = Literal["buy", "make"]
LeadAction = Literal["publish", "withdraw"]
LeadExclusion = Literal[
    "open",
    "held",
    "returned",
    "short",
    "cancelled",
    "removed",
    "unverified",
    "missing_start",
    "invalid_dates",
    "unknown_unit",
    "invalid_quantity",
    "changed_terms",
    "unit_mismatch",
    "invalid_receipts",
    "missing_identity",
    "duplicate",
]


class LeadBasis(Model):
    """A comparable population. The planner accepts one decision per part, kind and supplier."""

    kind: LeadKind
    part_number: Text
    supplier_id: Text | None
    site: Text | None
    unit: Text | None
    revision: Text | None
    lot: QuoteText

    @property
    def target(self):
        return self.kind, self.part_number, self.supplier_id or ""


class LeadObservation(Model):
    reference: str
    source: Literal["order", "release", "job"]
    order_id: str | None = None
    agreement_id: str | None = None
    opened: date | None = None
    approved: date | None = None
    start: date | None
    requested: date | None
    first_promised: date | None = None
    promised: date | None = None
    first_arrival: date | None = None
    full_arrival: date | None = None
    first_available: date | None = None
    full_usable: date | None = None
    released_at: datetime | None = None
    completed_at: datetime | None = None
    elapsed_hours: float | None = None
    active_hours: float | None = Field(default=None, exclude_if=lambda value: value is None)
    labor_hours: float | None = Field(default=None, exclude_if=lambda value: value is None)
    opened_to_receipt_days: int | None = None
    first_arrival_days: int | None = None
    first_days: int | None = None
    arrival_days: int | None = None
    clearance_days: int | None = None
    full_days: int | None = None
    quantity: str | None
    purchase_quantity: str | None = None
    purchase_unit: str | None = None
    units_per_purchase: str | None = None
    arrived: str | None = None
    usable: str | None = None
    held: str | None = None
    returned: str | None = None
    corrected: str | None = None
    short: str | None = None
    outstanding: str | None = None
    on_time: bool | None = None
    first_on_time: bool | None = None
    overdue: bool = False
    exclusions: tuple[LeadExclusion, ...] = ()
    weight: int = 0
    used_days: int | None = None


class LeadEstimate(Model):
    samples: int
    excluded: int
    overdue: int
    on_time: int
    scored: int
    flagged: int = 0
    oldest: date | None = None
    newest: date | None = None
    minimum: int | None = None
    maximum: int | None = None
    mean: float | None = None
    median: float | None = None
    raw_weighted: float | None = None
    weighted: float | None = None
    lower: int | None = None
    upper: int | None = None
    days: int | None = None


class LeadDecision(Model):
    basis: LeadBasis
    action: LeadAction
    revision: Revision
    evidence: Digest
    estimate: LeadEstimate
    days: int | None
    reason: QuoteText
    reviewer: str
    changed_at: datetime


class LeadGroup(Model):
    basis: LeadBasis
    supplier_name: str | None
    evidence: Digest
    estimate: LeadEstimate
    latest: LeadDecision | None


class LeadPage(Model):
    expected_context: ServiceContext
    offset: Annotated[int, Field(ge=0, le=1_000_000)] = 0
    limit: Annotated[int, Field(ge=1, le=100)] = 40
    search: Text = ""


class LeadQuery(LeadPage):
    kind: LeadKind
    basis: LeadBasis | None = None

    @model_validator(mode="after")
    def whole_group(self):
        if self.basis and (self.basis.kind != self.kind or self.search):
            raise ValueError("Review the complete group")
        return self


class LeadReport(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    as_of: date
    kind: LeadKind
    available: bool
    total: int
    groups: Annotated[tuple[LeadGroup, ...], Field(max_length=100)]
    observations: Annotated[tuple[LeadObservation, ...], Field(max_length=100)]
    reviews: Annotated[tuple[LeadDecision, ...], Field(max_length=10)]


class LeadReview(Model):
    expected_context: ServiceContext
    expected_revision: Cursor
    expected_evidence: Digest
    basis: LeadBasis
    action: LeadAction
    reason: QuoteText


class LeadReceipt(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    decision: LeadDecision


class LeadSourceLine(Model):
    po_number: str
    item_number: str
    part_number: str
    supplier_id: str
    supplier_name: str | None
    order_date: date | None
    last_receipt: date | None
    due_date: date | None
    elapsed_days: int | None
    ordered: str | None
    received: str | None
    rejected: str | None
    unit: str | None
    stock_unit: str | None
    outcome: DeliveryOutcome
    exclusion: Literal["unproven", "agreement", "unit", "returned", "incomplete", "ambiguous", "dates"]


class LeadSourceReport(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    generation_id: Digest
    captured: bool
    as_of: date | None
    total: int
    lines: Annotated[tuple[LeadSourceLine, ...], Field(max_length=100)]


LEAD_ROUTES = (
    ("/lead-times/query", "readObservedLeads", LeadQuery, LeadReport),
    ("/lead-times/history", "readLeadHistory", LeadPage, LeadSourceReport),
    ("/lead-times/review", "reviewObservedLead", LeadReview, LeadReceipt),
)
