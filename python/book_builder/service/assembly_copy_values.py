"""The captured family and per-occurrence decisions for an Engineering assembly copy."""

from typing import Annotated, Literal

from pydantic import Field

from .api_contract import Digest
from .bom_values import EngineeringBomDisplayLine, UnitConfirmation
from .part_ecn_values import EcnId, EcnVersion, PartType
from .policy_values import Model, PartNumber


class ReadCopySource(Model):
    action: Literal["copy_source"]
    source_part_number: PartNumber


class CopyAssembly(Model):
    part_number: PartNumber
    description: str
    model: str
    revision: str
    part_type: str
    unit: str
    parents: tuple[str, ...]
    comments: tuple[str, ...] | None
    lines: tuple[EngineeringBomDisplayLine, ...]


class CopySource(Model):
    action: Literal["copy_source"]
    source_fingerprint: Digest
    serial_eligible: bool
    occurrence_count: int
    assemblies: tuple[CopyAssembly, ...]


Path = Annotated[tuple[Annotated[str, Field(pattern=r"^s-[a-f0-9]{64}$")], ...], Field(max_length=128)]
CopyMode = Literal["design", "serial"]


class CopyBranch(Model):
    occurrence_path: Path
    new_part_number: PartNumber
    description: Annotated[str, Field(min_length=1, max_length=90)]
    part_type: PartType | None = None


class CopyEdit(Model):
    occurrence_path: Path
    replacement: PartNumber | None = None
    replacement_fingerprint: Digest | None = None
    quantity: float | None = None
    reference: Annotated[str, Field(max_length=16384, pattern=r"^[^\x00]*$")] | None = None
    unit_confirmation: UnitConfirmation | None = None


class SaveCopy(Model):
    action: Literal["save_copy"]
    proposal_id: EcnId | None = None
    expected_revision: EcnVersion
    source_part_number: PartNumber
    source_fingerprint: Digest
    mode: CopyMode
    serial_number: PartNumber | None = None
    branches: Annotated[tuple[CopyBranch, ...], Field(min_length=1, max_length=100)]
    changes: Annotated[tuple[CopyEdit, ...], Field(max_length=1000)]


class ReadCopy(Model):
    action: Literal["copy_detail"]
    proposal_id: EcnId


class DiscardCopy(Model):
    action: Literal["discard_copy"]
    proposal_id: EcnId
    expected_revision: EcnVersion
    reason: Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]


class SubmitCopy(Model):
    action: Literal["submit_copy"]
    proposal_id: EcnId
    expected_revision: EcnVersion
    content_hash: Digest
    reason: Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]


class ReviewCopy(Model):
    action: Literal["approve_copy", "return_copy", "decline_copy"]
    proposal_id: EcnId
    expected_revision: EcnVersion
    content_hash: Digest
    submission_id: EcnId
    reason: Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]


class DeliverCopy(Model):
    action: Literal["release_copy", "verify_copy"]
    proposal_id: EcnId
    expected_revision: EcnVersion
    submission_id: EcnId
    content_hash: Digest
    target_id: EcnId
    expected_attempt: EcnVersion


class CopyDelivery(Model):
    operation_id: EcnId
    target_id: EcnId
    attempt: EcnVersion
    status: Literal["not_confirmed", "rolled_back", "verified", "readback_mismatch", "conflict"]
    recorded_at: str
    recorded_by: str


class ListCopies(Model):
    action: Literal["assembly_copies"]
    query: Annotated[str, Field(max_length=256)] = ""
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    limit: Annotated[int, Field(ge=1, le=200)] = 50


class PlannedBranch(CopyBranch):
    source_part_number: str
    unit: str
    lines: tuple[EngineeringBomDisplayLine, ...]


class SerialLink(Model):
    serial_number: str
    root_part_number: str


class CopySummary(Model):
    proposal_id: EcnId
    content_hash: Digest
    source_revision: str
    revision: int
    status: Literal["preliminary", "submitted", "approved"]
    mode: CopyMode
    serial_number: str | None
    source_part_number: str
    root_part_number: str
    description: str
    saved_at: str
    saved_by: str
    branch_count: int
    delivery: CopyDelivery | None = Field(default=None, exclude_if=lambda value: value is None)
    reason: str = ""
    submission_id: EcnId | None = None
    submitted_at: str | None = None
    submitted_by: str | None = None
    review_note: str = ""
    reviewed_at: str | None = None
    reviewed_by: str | None = None


class SavedCopy(CopySummary):
    source: CopySource
    branches: tuple[PlannedBranch, ...]
    changes: tuple[CopyEdit, ...]
    serial_link: SerialLink | None


class CopyDetail(Model):
    action: Literal["copy_detail"]
    proposal: SavedCopy
    source_changed: bool
    conflicts: tuple[str, ...]
    practice_target: EcnId | None = Field(default=None, exclude_if=lambda value: value is None)


class CheckCopyNumbers(Model):
    action: Literal["copy_numbers"]
    numbers: Annotated[tuple[PartNumber, ...], Field(min_length=1, max_length=100)]
    proposal_id: EcnId | None = None


class CopyNumberCheck(Model):
    action: Literal["copy_numbers"]
    conflicts: tuple[str, ...]


class CopyPage(Model):
    action: Literal["assembly_copies"]
    rows: tuple[CopySummary, ...]
    total: int
