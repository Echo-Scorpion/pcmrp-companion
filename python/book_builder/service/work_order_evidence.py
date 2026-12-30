"""Read-only interface between retained Work Orders, employee dispatch and material picking."""

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal, Protocol

from pydantic import AfterValidator, Field, model_validator

from book_builder.bridge_assertions import Actor

from .policy_values import Identity, Model, PartNumber
from .report_results import ResultIdentity
from .report_work import Digest


def _positive(value):
    if Decimal(value) <= 0:
        raise ValueError("A positive quantity is required")
    return value


Quantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,17})(\.[0-9]{1,9})?$")]
PositiveQuantity = Annotated[Quantity, AfterValidator(_positive)]
PacketNumber = Annotated[int, Field(ge=1, le=500)]
ComponentNumber = Annotated[int, Field(ge=1, le=10000)]


class PacketIdentity(Model):
    instance_id: str
    document_job_id: ResultIdentity
    preparation_id: ResultIdentity
    packet_number: PacketNumber
    artifact_sha256: Digest
    part_number: PartNumber
    revision: str
    quantity: Annotated[int, Field(ge=1)]


class PacketComponent(Model):
    component_number: ComponentNumber
    item_number: str
    part_number: PartNumber
    description: str
    uom: str
    packet_required: str


class JobOperation(Model):
    operation_id: Identity
    name: Identity
    work_center: Identity
    state: Literal["waiting", "ready", "in_progress", "on_hold", "complete", "skipped", "paused", "blocked"]


class JobBasis(Model):
    job_id: Identity
    release_id: Identity
    routing_revision: Identity


class JobRelease(JobBasis):
    """A committed release, including the route snapshot identified by routing_revision."""

    part_number: PartNumber
    revision: Identity
    state: Literal[
        "released",
        "in_progress",
        "on_hold",
        "completed",
        "closed",
        "cancelled",
        "awaiting_approval",
        "correction_review",
        "approved",
        "paused",
        "blocked",
    ]
    target: PositiveQuantity
    operations: Annotated[tuple[JobOperation, ...], Field(min_length=1, max_length=500)]

    @model_validator(mode="after")
    def unique_steps(self):
        if len({step.operation_id for step in self.operations}) != len(self.operations):
            raise ValueError("Ambiguous operation identity")
        return self


class JobEvidence(JobBasis):
    observed_at: datetime
    valid_until: datetime
    corrections_approved: bool

    def applies_to(self, release: JobRelease, now: datetime) -> bool:
        return (
            self.corrections_approved
            and self.job_id == release.job_id
            and self.release_id == release.release_id
            and self.routing_revision == release.routing_revision
            and self.observed_at <= now < self.valid_until
        )


class OperationActuals(Model):
    """Dispatch reports the three operation totals. A packet or print count cannot supply them."""

    operation_id: Identity
    confirmed_at: datetime
    good: Quantity
    scrap: Quantity
    in_process: Quantity
    replacement_quantity: Quantity
    replacement_decision: Literal["pending", "approved", "declined", "not_required"]


class OperationEvidence(OperationActuals, JobEvidence):
    pass


class DispatchSnapshot(Model):
    packet: PacketIdentity
    observed_at: datetime
    valid_until: datetime
    release: JobRelease | None
    progress: OperationEvidence | None


class MaterialMovement(Model):
    movement_id: Identity
    kind: Literal["issue", "return", "scrap"]
    original_issue_id: Identity | None
    quantity: PositiveQuantity
    posted_at: datetime

    @model_validator(mode="after")
    def return_reference(self):
        if (self.kind != "issue") != (self.original_issue_id is not None):
            raise ValueError("A return or scrap must reference an original issue")
        return self


class MaterialEvidenceLine(Model):
    component_number: ComponentNumber
    item_number: str
    part_number: PartNumber
    uom: Identity
    required: Quantity
    movements: Annotated[tuple[MaterialMovement, ...], Field(max_length=10000)]


class MaterialEvidence(JobEvidence):
    complete: bool
    lines: Annotated[tuple[MaterialEvidenceLine, ...], Field(max_length=10000)]


class WorkOrderDispatch(Protocol):
    def read_dispatch(self, actor: Actor, packet: PacketIdentity) -> DispatchSnapshot | None:
        """Authorize the caller and return a current snapshot. Only an explicit null release proves no release."""
        ...


class WorkOrderPickLists(Protocol):
    def read_materials(self, actor: Actor, packet: PacketIdentity, job: JobRelease) -> MaterialEvidence | None:
        """Authorize the caller and return released requirements with posted movements in each line's unit."""
        ...
