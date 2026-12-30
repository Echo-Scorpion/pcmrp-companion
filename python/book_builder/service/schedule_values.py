"""Scenario inputs and evidence shared by the sealed Inventory worker and authenticated service."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .policy_values import Identity, Model, PartNumber
from .schedule_capacity import Comparison, Day, WorkCalendar
from .schedule_links import ApprovedLead, LinkedInputs, Positive, Quantity

LineKey = Annotated[str, Field(min_length=1, max_length=4096)]
DemandKey = Annotated[str, Field(min_length=1, max_length=600)]


class PartRule(Model):
    part_number: PartNumber
    center: Identity | None = None
    days: Annotated[int, Field(ge=0, le=3650)] | None = None
    use_approved: bool = False
    supplier_id: Identity | None = None
    minimum: Quantity | None = None

    @model_validator(mode="after")
    def one_duration(self):
        if self.days is not None and self.use_approved:
            raise ValueError("Choose either the approved duration or a scenario duration")
        if self.supplier_id and not self.use_approved:
            raise ValueError("Choose an approved duration before selecting its supplier")
        return self


class ScheduleDependency(Model):
    before: LineKey
    after: LineKey


class ScheduleDelivery(Model):
    supply_id: LineKey
    quantity: Positive
    available_on: Day
    keep_balance: bool = True


class ScheduleDraft(Model):
    demand_ids: Annotated[tuple[DemandKey, ...], Field(min_length=1, max_length=12)]
    start_on: Day | None = None
    required_on: Day | None = None
    calendars: Annotated[tuple[WorkCalendar, ...], Field(max_length=40)] = ()
    rules: Annotated[tuple[PartRule, ...], Field(max_length=300)] = ()
    dependencies: Annotated[tuple[ScheduleDependency, ...], Field(max_length=80)] = ()
    deliveries: Annotated[tuple[ScheduleDelivery, ...], Field(max_length=30)] = ()

    @model_validator(mode="after")
    def unique(self):
        for keys in (
            self.demand_ids,
            [row.name.casefold() for row in self.calendars],
            [row.part_number for row in self.rules],
            [row.supply_id for row in self.deliveries],
            [(row.before, row.after) for row in self.dependencies],
        ):
            if len(keys) != len(set(keys)):
                raise ValueError("Use one entry for each selection")
        if any(row.center and row.center not in {c.name for c in self.calendars} for row in self.rules):
            raise ValueError("Choose a calendar for each assigned work center")
        return self


class ScheduleSearch(Model):
    search: Annotated[str, Field(max_length=256)] = ""
    kind: Literal["all", "order", "target", "deficit", "sales", "job"] = "all"
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0


class ScheduleRequest(Model):
    """Only the trusted service builds this envelope, including optional inputs."""

    draft: ScheduleDraft | None = None
    find: ScheduleSearch = ScheduleSearch()
    links: LinkedInputs = LinkedInputs()
    reserved: dict[str, tuple[Day, ...]] = {}


class ScheduleDemand(Model):
    demand_id: DemandKey
    kind: Literal["order", "target", "deficit", "sales", "job"]
    reference: str
    part_number: str
    quantity: str
    unit: str | None
    required_on: Day | None
    issue: str | None = None
    revision: str | None = None
    released_at: str | None = None


class ScheduleReceipt(Model):
    supply_id: str
    available_on: Day | None
    allocated: str
    outstanding: str
    remaining: str
    pegged_to: str | None
    eligible: bool
    reasons: tuple[str, ...]
    date_locked: bool = False


class ScheduleLine(Model):
    line_id: LineKey
    demand_id: DemandKey
    parent_id: LineKey | None
    part_number: str
    description: str
    unit: str | None
    action: Literal["covered", "make", "buy", "job", "review"]
    gross: str
    shortage: str
    deficit: str
    on_hand: str
    open_supply: str
    allocated_stock: str
    minimum: str
    maximum: str | None
    total_shortage: str
    purchase_quantity: str | None
    purchase_unit: str | None
    receipts: tuple[ScheduleReceipt, ...]
    configured_days: str
    configured_source: str
    approved: tuple[ApprovedLead, ...]
    missing_components: tuple[str, ...]
    supply_issues: tuple[str, ...]
    lead_days: int
    lead_source: str
    center: str | None
    predecessors: tuple[LineKey, ...]
    timing: Comparison
    issues: tuple[str, ...]


class ScheduleImpact(Model):
    part_number: str
    demand_id: str
    before: str
    after: str
    prior_gross: str
    next_gross: str
    prior_stock: str
    next_stock: str
    prior_receipt: Day | None
    next_receipt: Day | None
    prior_supply: str
    next_supply: str


class ScheduleProjection(Model):
    snapshot_id: str
    business_date: Day
    source_time: str | None
    sources: tuple[ScheduleDemand, ...]
    total: int
    lines: tuple[ScheduleLine, ...] = ()
    impacts: tuple[ScheduleImpact, ...] = ()
    warnings: tuple[str, ...] = ()
    blockers: tuple[str, ...] = ()
    reserved: dict[str, tuple[Day, ...]] = {}
