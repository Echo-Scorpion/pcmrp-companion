"""Closed requests and typed, immutable facts for Production → My Work."""

import json
from datetime import date, datetime
from decimal import Decimal
from hashlib import sha256
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, model_validator

from .api_contract import Digest, Revision, ServiceContext
from .policy_values import Identity, Model, PartNumber
from .report_results import ResultIdentity
from .users import PersonSid

DispatchErrorCode = Literal[
    "dispatch_source",
    "dispatch_demand",
    "dispatch_reconcile",
    "dispatch_units",
    "dispatch_bom",
    "dispatch_packet",
    "dispatch_quantity",
    "dispatch_state",
    "dispatch_dependency",
    "dispatch_overlap",
    "dispatch_team",
    "dispatch_staff",
    "dispatch_review",
    "dispatch_changed",
    "dispatch_time",
    "changed_command",
]


class DispatchConflict(Exception):
    def __init__(self, code: DispatchErrorCode):
        super().__init__(code)
        self.code = code


def fingerprint(value) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return sha256(encoded.encode("utf-8")).hexdigest()


def decimal_text(number: Decimal) -> str:
    """Plain decimal text, without float conversion or rounding."""
    exact = format(number, "f")
    return exact.rstrip("0").rstrip(".") if "." in exact else exact


def _positive(value):
    if Decimal(value) <= 0:
        raise ValueError("Enter a positive quantity")
    return decimal_text(Decimal(value))


Quantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$")]
PositiveQuantity = Annotated[Quantity, AfterValidator(_positive)]
Offset = Annotated[int, Field(ge=0, le=1_000_000)]
Search = Annotated[str, Field(pattern=r"^[^\x00]{0,128}$")]


class DispatchResponse(Model):
    contract: Literal["companion-v1"] = "companion-v1"
    context: ServiceContext


class DispatchEmployee(Model):
    sid: PersonSid
    name: str


class DispatchSourcesQuery(Model):
    origin: Literal["order", "assembly"] = "order"
    query: Search = ""
    offset: Offset = 0


class DispatchDemand(Model):
    demand_id: str | None
    sales_order: str | None
    serial: str | None
    requested_on: date | None
    part_number: PartNumber
    description: str
    quantity: str | None
    reference: str | None = None
    # Older releases have no proof of line uniqueness or pre-release shipments.
    line_key: Digest | None = None
    ordered: str | None = None
    shipped: str | None = None


class DispatchSources(DispatchResponse):
    generation_id: Digest
    policy_revision: Revision
    captured_at: str
    employees: tuple[DispatchEmployee, ...]
    items: tuple[DispatchDemand, ...]
    total: int


class DispatchSelection(Model):
    generation_id: Digest
    policy_revision: Revision
    part_number: PartNumber
    demand_id: Identity | None = None
    reference: Identity | None = None
    packet_id: ResultIdentity | None = None
    quantity: PositiveQuantity
    build_on: date
    required_on: date

    @model_validator(mode="after")
    def identified_demand(self):
        if (self.demand_id is None) == (self.reference is None):
            raise ValueError("Select a sales line or enter a separate build reference")
        return self


class DispatchComponent(Model):
    line_id: str
    item_number: str
    part_number: PartNumber
    description: str
    per_assembly: str
    quantity: str
    unit: str
    instruction: str
    effective_from: str | None
    effective_to: str | None


class DispatchPacket(Model):
    job_id: ResultIdentity
    preparation_id: ResultIdentity
    artifact_id: ResultIdentity
    sha256: Digest
    page_count: int


class DispatchSource(Model):
    generation_id: Digest
    captured_at: str
    policy_revision: Revision
    demand: DispatchDemand
    part_number: PartNumber
    description: str
    revision: str
    build_on: date
    required_on: date
    quantity: str
    unit: str
    bom_fingerprint: Digest
    components: tuple[DispatchComponent, ...]
    native_comments: tuple[str, ...] | None
    packet: DispatchPacket | None = None


JobId = Annotated[str, Field(pattern=r"^WO-[0-9A-F]{16}$")]


class DispatchShipment(Model):
    quantity: str
    job_ids: tuple[JobId, ...]


class DispatchPreview(DispatchResponse):
    source: DispatchSource
    preview_id: Digest
    already_released: str
    shipment: DispatchShipment | None = None


OperationId = Annotated[int, Field(ge=1, le=40)]
Phase = Literal["setup", "run", "inspection", "rework"]


def _distinct(group):
    if len(set(group)) != len(group):
        raise ValueError("Choose each entry only once")
    return group


def _instruction(value):
    if "\x00" in value:
        raise ValueError("Invalid instruction")
    return value


Crew = Annotated[tuple[PersonSid, ...], Field(min_length=1, max_length=24), AfterValidator(_distinct)]


class DispatchOperation(Model):
    name: Identity
    work_center: Identity
    worker_sids: Crew
    depends_on: Annotated[tuple[OperationId, ...], Field(max_length=39), AfterValidator(_distinct)] = ()
    instruction: Annotated[str, Field(max_length=2048), AfterValidator(_instruction)] = ""
    line_ids: Annotated[tuple[Identity, ...], Field(max_length=200), AfterValidator(_distinct)] = ()


class DispatchRoute(Model):
    revision: Identity
    operations: Annotated[tuple[DispatchOperation, ...], Field(min_length=1, max_length=40)]

    @model_validator(mode="after")
    def ordered(self):
        for ordinal, step in enumerate(self.operations, 1):
            if any(predecessor >= ordinal for predecessor in step.depends_on):
                raise ValueError("An operation can depend on earlier operations only")
        return self


class DispatchStart(Model):
    kind: Literal["start", "resume"]
    operation_id: OperationId
    phase: Phase = "run"
    reason: Identity | None = None


class DispatchStop(Model):
    kind: Literal["pause", "block"]
    operation_id: OperationId
    reason: Identity


class DispatchCounts(Model):
    good: Quantity = "0"
    scrap: Quantity = "0"
    rework: Quantity = "0"


class DispatchOutput(DispatchCounts):
    kind: Literal["report", "finish"]
    operation_id: OperationId
    reason: Identity | None = None

    @model_validator(mode="after")
    def explained_output(self):
        if not self.reason and (Decimal(self.scrap) or Decimal(self.rework)):
            raise ValueError("Explain the scrap or rework")
        if self.kind == "report" and not any(map(Decimal, (self.good, self.scrap, self.rework))):
            raise ValueError("Enter a quantity to report")
        return self


class DispatchReplacement(Model):
    kind: Literal["replace"]
    operation_id: OperationId
    quantity: PositiveQuantity
    reason: Identity


class DispatchCorrection(Model):
    kind: Literal["correct"]
    target_version: Revision
    reason: Identity
    replacement: DispatchCounts | None = None
    worked_seconds: Annotated[int, Field(ge=0, le=2_147_483_647)] | None = None
    employee_sid: PersonSid | None = None

    @model_validator(mode="after")
    def select_fact(self):
        if (self.replacement is None) == (self.worked_seconds is None):
            raise ValueError("Choose an output entry or a stopped labor session")
        if self.replacement and self.employee_sid:
            raise ValueError("The output already identifies the employee")
        return self


class DispatchReview(Model):
    kind: Literal["accept", "reject", "withdraw"]
    request_version: Revision
    reason: Identity


class DispatchAssign(Model):
    kind: Literal["assign"]
    operation_id: OperationId
    worker_sids: Crew
    reason: Identity


class DispatchApprove(Model):
    kind: Literal["approve"]


DispatchAction = Annotated[
    DispatchStart
    | DispatchStop
    | DispatchOutput
    | DispatchReplacement
    | DispatchApprove
    | DispatchCorrection
    | DispatchReview
    | DispatchAssign,
    Field(discriminator="kind"),
]


class DispatchChange(Model):
    expected_context: ServiceContext
    job_id: JobId
    expected_version: Revision
    action: DispatchAction


class DispatchEvent(Model):
    version: Revision
    actor: DispatchEmployee
    at: datetime
    action: DispatchAction


class DispatchTiming(Model):
    elapsed_seconds: int
    active_seconds: int
    labor_seconds: int
    setup_seconds: int
    run_seconds: int
    inspection_seconds: int
    rework_seconds: int
    waiting_seconds: int


OperationState = Literal["waiting", "ready", "active", "paused", "blocked", "finished"]
DispatchStatus = Literal[
    "released", "active", "paused", "blocked", "awaiting_approval", "approved", "correction_review"
]


class DispatchOperationProgress(Model):
    good: str
    scrap: str
    rework: str
    operation_id: OperationId
    status: OperationState
    worker_sids: tuple[PersonSid, ...]
    active_sids: tuple[PersonSid, ...]
    paused_sids: tuple[PersonSid, ...]
    remaining: str
    in_process: str
    unresolved_scrap: str
    replacements: str
    blocker: str | None
    finished_at: datetime | None
    labor_seconds: int


class DispatchProgress(Model):
    status: DispatchStatus
    pending_version: Revision | None
    finished_at: datetime | None
    approved_at: datetime | None
    timing: DispatchTiming
    operations: tuple[DispatchOperationProgress, ...]


class DispatchRelease(Model):
    expected_context: ServiceContext
    selection: DispatchSelection
    preview_id: Digest
    route: DispatchRoute
    confirmed_shipments: tuple[JobId, ...] = ()


class DispatchSnapshot(Model):
    source: DispatchSource
    route: DispatchRoute
    released_by: DispatchEmployee
    employees: tuple[DispatchEmployee, ...]
    shipment: DispatchShipment | None = None


class DispatchReceipt(DispatchResponse):
    job_id: JobId
    version: Revision
    at: datetime
    kind: str


class DispatchReceiptQuery(Model):
    command_id: UUID


class DispatchQueueQuery(Model):
    scope: Literal["mine", "team"] = "mine"
    state: Literal["open", "approved", "all"] = "open"
    query: Search = ""
    work_center: Search = ""
    packet_id: ResultIdentity | None = None
    offset: Offset = 0


class DispatchQueueItem(Model):
    job_id: JobId
    version: Revision
    part_number: PartNumber
    revision: str
    required_on: date
    reference: str
    quantity: str
    unit: str
    status: DispatchStatus
    operation_id: OperationId
    operation: str
    work_center: str
    operation_status: OperationState
    remaining: str
    blocker: str | None
    running: bool


class DispatchQueue(DispatchResponse):
    employee: DispatchEmployee
    supervisor: bool
    items: tuple[DispatchQueueItem, ...]
    more: bool
    running_job: JobId | None
    as_of: datetime


class DispatchJobQuery(Model):
    job_id: JobId
    before_version: Revision | None = None


class DispatchStepView(Model):
    name: str
    work_center: str
    instruction: str
    line_ids: tuple[str, ...]
    depends_on: tuple[int, ...]
    original_workers: tuple[DispatchEmployee, ...]
    assigned: bool
    working: bool
    can_resume: bool
    active_count: int
    progress: DispatchOperationProgress


class DispatchLabor(Model):
    operation_id: OperationId
    employee: DispatchEmployee
    phase: Phase
    started_at: datetime
    ended_at: datetime
    stop_version: Revision
    worked_seconds: int


class DispatchEntry(DispatchEvent):
    effective_output: DispatchCounts | None
    decision: Literal["accept", "reject", "withdraw"] | None


class DispatchJob(DispatchResponse):
    job_id: JobId
    employee: DispatchEmployee
    before_version: Revision | None
    version: Revision
    as_of: datetime
    status: DispatchStatus
    supervisor: bool
    released_by: str
    released_at: datetime
    finished_at: datetime | None
    approved_at: datetime | None
    pending_version: Revision | None
    source: DispatchSource
    routing_revision: str
    operations: tuple[DispatchStepView, ...]
    employees: tuple[DispatchEmployee, ...]
    timing: DispatchTiming
    events: tuple[DispatchEntry, ...]
    sessions: tuple[DispatchLabor, ...]
    earlier: Revision | None
    qr_rows: tuple[str, ...]


DISPATCH_ROUTES = (
    ("/dispatch/queue", "listDispatchQueue", DispatchQueueQuery, DispatchQueue),
    ("/dispatch/job", "readDispatchJob", DispatchJobQuery, DispatchJob),
    ("/dispatch/receipt", "readDispatchReceipt", DispatchReceiptQuery, DispatchReceipt),
    ("/dispatch/release", "releaseDispatchJob", DispatchRelease, DispatchReceipt),
    ("/dispatch/action", "changeDispatchJob", DispatchChange, DispatchReceipt),
    ("/dispatch/sources", "listDispatchSources", DispatchSourcesQuery, DispatchSources),
    ("/dispatch/preview", "previewDispatchRelease", DispatchSelection, DispatchPreview),
)
