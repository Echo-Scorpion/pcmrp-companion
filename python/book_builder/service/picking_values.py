"""Closed wire values for production picking. All counts use inventory units and decimal text."""

from typing import Annotated, Literal

from pydantic import AfterValidator, Field, model_validator

from .api_contract import Cursor, Digest, Revision, ServiceContext
from .policy_values import Identity, Model, PartNumber
from .source_check import SourceCheck


def _positive(value):
    if not value.strip("0."):
        raise ValueError("A movement must have a positive quantity")
    return value


Quantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$"), AfterValidator(_positive)]
TraceCode = Annotated[Identity, AfterValidator(lambda s: s.strip().upper())]
Area = Literal["STORES", "AREA2"]


class PickComponent(Model):
    line_id: Identity
    part_number: PartNumber
    # Dispatch preserves an unrounded product of two quantities. Show it even
    # when an exact movement would exceed the six-place journal precision.
    quantity: Annotated[str, Field(pattern=r"^(0|[1-9][0-9]*)(\.[0-9]+)?$", max_length=384), AfterValidator(_positive)]
    unit: str


class PickHeader(Model):
    job_id: Identity
    part_number: PartNumber
    revision: str | None
    quantity: Quantity
    required_on: str | None
    released_at: str | None
    completed_at: str | None


class PickJob(PickHeader):
    released_unit: str | None = None
    components: tuple[PickComponent, ...]

    @model_validator(mode="after")
    def unique_lines(self):
        if len({c.line_id for c in self.components}) != len(self.components):
            raise ValueError("A pick must identify one exact component")
        return self


class PickRow(Model):
    job_id: str
    line_id: str
    part_number: str
    description: str
    unit: str
    area: Area
    bin: str
    free: str
    required: str
    gathered: str
    staged: str
    issued: str
    returned: str
    scrapped: str
    consumed: str
    wip: str
    remaining: str
    suggested: str
    short: str
    problem: str | None
    trace: tuple[str, ...]
    trace_extra: int = 0


Action = Literal["gather", "stage", "issue", "put_back", "return", "scrap", "output", "final", "charge", "reverse"]
Charge = Literal["labor", "overhead", "material", "outside_service"]


class PickAction(Model):
    action: Action
    quantity: Quantity | None = None
    unit_cost: Quantity | None = None
    charge_type: Charge | None = None
    amount: Quantity | None = None
    line_id: Identity | None = None
    area: Area | None = None
    lot: Identity | None = None
    serial: TraceCode | None = None
    scan_id: TraceCode | None = None
    reference: Revision | None = None
    reason: Identity | None = None

    @model_validator(mode="after")
    def movement_fields(self):
        if self.serial and self.action not in {"gather", "output", "final"}:
            raise ValueError("Follow the serial on the original transaction")
        if self.unit_cost and self.action != "issue":
            raise ValueError("Enter a unit cost only when issuing material")
        if self.action == "reverse":
            if (
                not self.reference
                or not self.reason
                or self.quantity
                or self.line_id
                or self.area
                or self.lot
                or self.amount
                or self.charge_type
            ):
                raise ValueError("Reverse a single recorded transaction with a reason")
            return self
        if self.action == "charge":
            if not self.charge_type or not self.amount or len(self.amount.partition(".")[2]) > 2 or not self.reason:
                raise ValueError("A charge needs a category, amount in dollars and reason")
            if self.quantity or self.line_id or self.area or self.reference or self.lot:
                raise ValueError("A job charge does not move material")
            return self
        if self.amount or self.charge_type or not self.quantity:
            raise ValueError("Enter the movement quantity")
        if self.action in {"return", "scrap", "put_back"} and not self.reason:
            raise ValueError("Supply a reason for moving material back or scrapping it")
        if self.action == "gather":
            if not self.line_id or not self.area or self.reference:
                raise ValueError("Pick an exact job line and area")
        elif self.action in {"output", "final"}:
            if not self.area or self.reference or self.line_id:
                raise ValueError("Select the destination inventory area")
        elif not self.reference or self.line_id or self.area or self.lot:
            raise ValueError("Use the original material reference")
        return self


class PickUse(Model):
    reference: Revision
    quantity: str
    value: str | None


class PickMovement(Model):
    job_id: str
    job_digest: Digest
    action: Action
    line_id: str | None
    part_number: str
    unit: str
    area: Area | None
    bin: str
    quantity: str
    stock_change: str
    reference: Revision | None
    reason: str | None
    lot: str | None
    serial: str | None
    scan_id: str | None
    charge_type: Charge | None = None
    unit_cost: str | None = None
    value: str | None = None
    uses: tuple[PickUse, ...] = ()


class PickRecord(Model):
    revision: Revision
    actor: str
    recorded_at: str
    generation_id: Digest
    movement: PickMovement


class PickHistory(PickRecord):
    actor_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    open_quantity: str
    reversed_by: Revision | None
    reversible: bool
    links_page: int = 1
    links_pages: int = 1


class PickProgress(PickHeader):
    # Display permission only. It must never enter the job digest or a movement.
    can_open_work: bool = False
    job_digest: Digest
    unit: str
    finished: str
    remaining_output: str
    receivable: str
    wip_value: str | None
    output_value: str | None
    scrap_value: str | None
    unpriced: bool
    problem: str | None


JournalView = Literal["all", "open", "reversible"]
Page = Annotated[int, Field(ge=1, le=9_007_199_254_740_991)]


class PickJournalQuery(Model):
    revision: Cursor
    page: Page = 1
    view: JournalView = "all"
    links_revision: Revision | None = None
    links_page: Page = 1

    @model_validator(mode="after")
    def selected_receipt(self):
        if self.links_page > 1 and not self.links_revision:
            raise ValueError("Select a receipt for additional issue links")
        return self


class PickJournalPage(Model):
    page: int
    pages: int
    view: JournalView
    total: int


class PickPlan(Model):
    jobs: tuple[PickProgress, ...]
    history: tuple[PickHistory, ...]
    rows: tuple[PickRow, ...]
    journal: PickJournalPage | None = None


class PickTicket(Model):
    work_order: Identity
    part_number: PartNumber
    quantity: Annotated[int, Field(ge=1, le=999_999)]


class PickJobsQuery(Model):
    expected_context: ServiceContext
    search: Annotated[str, Field(max_length=128)] = ""


class PickSheetQuery(Model):
    expected_context: ServiceContext
    journal: PickJournalQuery | None = None
    job_ids: Annotated[tuple[Identity, ...], Field(max_length=20)] = ()
    work_orders: Annotated[tuple[PickTicket, ...], Field(max_length=20)] = ()

    @model_validator(mode="after")
    def selected_orders(self):
        if self.journal and self.work_orders:
            raise ValueError("Paper instructions have no movement journal")
        if bool(self.job_ids) == bool(self.work_orders):
            raise ValueError("Choose released jobs or Work Orders")
        identities = self.job_ids or tuple(item.work_order.strip().upper() for item in self.work_orders)
        if len(set(identities)) != len(identities):
            raise ValueError("Select each job once")
        return self


class PickCommand(Model):
    expected_context: ServiceContext
    expected_generation: Digest
    expected_revision: Cursor
    job_id: Identity
    job_digest: Digest
    move: PickAction


class PickEnvelope(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext


class PickJobsResponse(PickEnvelope):
    dispatch_available: bool
    jobs: tuple[PickHeader, ...]
    total: int


class PickSheetResponse(PickEnvelope):
    generation_id: Digest
    revision: Cursor
    business_date: str
    source_check: SourceCheck
    plan: PickPlan
    can_record: bool
    can_supervise: bool


class PickReceipt(PickEnvelope):
    revision: Revision


PickErrorCode = Literal[
    "stale_pick",
    "pick_reference",
    "pick_reversal",
    "pick_scan",
    "pick_serial",
    "pick_unit",
    "pick_output",
    "pick_wip",
    "pick_short",
    "pick_missing",
    "pick_limit",
    "pick_unverified",
]


PICKING_ROUTES = (
    ("/picking/jobs", "listPickJobs", PickJobsQuery, PickJobsResponse),
    ("/picking/sheet", "readPickSheet", PickSheetQuery, PickSheetResponse),
    ("/picking/command", "recordPickMovement", PickCommand, PickReceipt),
)
