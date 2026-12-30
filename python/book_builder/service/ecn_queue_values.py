"""Shared Engineering change notice inbox across part and BOM proposals."""

from typing import Annotated, Literal

from pydantic import Field

from .api_contract import Digest
from .ecn_correction_values import EcnCorrection
from .policy_values import Model, PartNumber

EcnStage = Literal["submitted", "approved", "verified", "declined"]


class BomQueueTarget(Model):
    parent_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)]
    revision: Annotated[int, Field(ge=1, le=2147483646)]


class ReadEcnQueue(Model):
    action: Literal["ecn_queue"]
    order: Literal["oldest", "newest", "actionable"] | None = None
    include_dependencies: bool = False
    bom_target: BomQueueTarget | None = None
    stage: EcnStage = "submitted"
    kind: Literal["all", "bom", "part", "copy"] = "all"
    query: Annotated[str, Field(max_length=256)] = ""
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    limit: Annotated[int, Field(ge=1, le=200)] = 50


class EcnDependency(Model):
    part_number: PartNumber
    kind: Literal["part", "bom"]
    proposal_id: str | None = None
    bom_target: BomQueueTarget | None = None
    status: str | None = None
    requirement: Literal["approval", "capture", "changed"]


class PlanningCapture(Model):
    generation_id: str
    capture_id: str
    captured_at: str
    observed_at: str
    planning_as_of: str
    policy_revision: str
    cursor: str
    current_selection: bool


class EcnQueueItem(Model):
    planning_capture: PlanningCapture | None = None
    corrections: tuple[EcnCorrection, ...] = ()
    kind: Literal["bom", "part", "copy"]
    copy_submission_id: str | None = None
    part_number: PartNumber
    proposal_id: str
    source_revision: str
    revision: int
    revision_label: str
    status: EcnStage | Literal["preliminary"]
    waiting_since: str | None = None
    next_role: str | None = None
    dependencies: tuple[EcnDependency, ...] = ()
    description: str
    reason: str
    submitted_by: str
    submitted_at: str
    effective_date: str | None = None
    serial_scope: str = ""
    verified_at: str | None = None
    declined_by: str | None = None
    declined_at: str | None = None
    decline_reason: str | None = None


class ReadEcnActivity(Model):
    action: Literal["ecn_activity"]


class EcnActivity(ReadEcnActivity):
    activity: Digest


class EcnQueuePage(Model):
    activity: Digest | None = None
    supports_batch: bool = False
    supports_decline: bool = False
    declined_count: int = 0
    action: Literal["ecn_queue"]
    rows: tuple[EcnQueueItem, ...]
    total: int
    submitted_count: int
    approved_count: int
    verified_count: int
    waiting_count: int = 0
    observed_at: str | None = None
