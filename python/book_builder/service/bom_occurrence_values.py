"""Companion-only operation links and substitute decisions for exact BOM occurrences."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Digest
from .bom_analysis_values import BomBranchChoice
from .bom_values import EngineeringBomLine
from .part_ecn_values import EcnId
from .policy_values import Identity, Model, PartNumber

SavedVersion = Annotated[int, Field(ge=0, le=2147483646)]
LineId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,80}$")]
Identifier = Annotated[str, Field(min_length=1, max_length=128, pattern=r"^[^\x00-\x1f\x7f]+$")]
Reason = Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]
Fallback = Annotated[str, Field(min_length=1, max_length=16384, pattern=r"\S")]


class OccurrenceScope(Model):
    parent_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)]
    source_fingerprint: Digest
    revision: SavedVersion
    occurrence_path: Annotated[tuple[LineId, ...], Field(min_length=1, max_length=128)]
    branch_revisions: Annotated[tuple[SavedVersion, ...], Field(max_length=127)] = ()
    component: PartNumber

    @model_validator(mode="after")
    def all_branches_selected(self):
        if len(self.branch_revisions) != len(self.occurrence_path) - 1 or "\0" in self.source_revision:
            raise ValueError("Select an explicit revision for every parent")
        return self


class ReadOccurrenceReview(Model):
    action: Literal["occurrence_review"]
    scope: OccurrenceScope
    as_of: date


class ScopedDecision(Model):
    scope: OccurrenceScope
    expected_scope: Digest
    reason: Reason

    @model_validator(mode="after")
    def readable_reason(self):
        if "\0" in self.reason:
            raise ValueError("Invalid reason")
        return self


class BomRoutingOperation(Model):
    job_id: Annotated[str, Field(pattern=r"^WO-[0-9A-F]{16}$")]
    routing_revision: Identity
    routing_fingerprint: Digest
    operation_id: Annotated[int, Field(ge=1, le=40)]
    name: Identity
    work_center: Identity
    build_on: date


class InstructionReference(Model):
    procedure: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    operation: Identity
    routing: BomRoutingOperation | None = Field(default=None, exclude_if=lambda value: value is None)
    instruction_id: Identifier
    instruction_version: Identifier
    fallback: Fallback

    @model_validator(mode="after")
    def readable_instruction(self):
        if "\0" in self.fallback or not all(
            s.strip() for s in (self.operation, self.instruction_id, self.instruction_version)
        ):
            raise ValueError("Invalid operation, document identity or fallback text")
        return self


class LinkInstruction(ScopedDecision, InstructionReference):
    action: Literal["link_instruction"]
    previous_id: EcnId | None = None


class UnlinkInstruction(ScopedDecision):
    action: Literal["unlink_instruction"]
    previous_id: EcnId


class OperationInstruction(InstructionReference):
    link_id: EcnId
    recorded_by: str
    recorded_at: str


class OccurrenceEvent(Model):
    description: str
    actor: str
    at: str
    reason: str


class ProposeSubstitute(ScopedDecision):
    action: Literal["propose_substitute"]
    substitute: PartNumber
    quantity: float
    unit: Identifier
    effective_from: date
    effective_to: date | None = None


class DecideSubstitute(ScopedDecision):
    action: Literal["approve_substitute", "decline_substitute", "withdraw_substitute"]
    proposal_id: EcnId


class OccurrenceSubstitute(Model):
    proposal_id: EcnId
    status: Literal["proposed", "approved", "declined", "withdrawn"]
    substitute: str
    description: str
    quantity: float
    unit: str
    effective_from: str
    effective_to: str | None
    proposed_by: str
    proposed_at: str
    reason: str
    reviewed_by: str | None
    reviewed_at: str | None
    review_reason: str | None
    applies: bool
    unavailable: str


class OccurrenceReview(Model):
    action: Literal["occurrence_review"]
    scope_hash: Digest
    path: tuple[str, ...]
    positions: tuple[int, ...]
    versions: tuple[str, ...]
    line: EngineeringBomLine
    unit: str
    active: bool
    effective_from: str | None
    effective_to: str | None
    routing_options: tuple[BomRoutingOperation, ...] = ()
    instructions: tuple[OperationInstruction, ...]
    substitutes: tuple[OccurrenceSubstitute, ...]
    history: tuple[OccurrenceEvent, ...]


class ReadComponentSubstitutes(Model):
    action: Literal["component_substitutes"]
    part_number: PartNumber
    as_of: date
    generation_id: Annotated[str, Field(min_length=1, max_length=128)] | None = None


class ScopedSubstitute(Model):
    path: tuple[str, ...]
    positions: tuple[int, ...]
    versions: tuple[str, ...]
    alternative: OccurrenceSubstitute


class ComponentSubstitutes(Model):
    action: Literal["component_substitutes"]
    rows: tuple[ScopedSubstitute, ...]
    unresolved: int


class ReadOperationSheet(Model):
    action: Literal["operation_sheet"]
    parent_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)]
    source_fingerprint: Digest
    revision: SavedVersion
    branch_choices: Annotated[tuple[BomBranchChoice, ...], Field(max_length=1000)] = ()
    as_of: date


class ScopedInstruction(Model):
    path: tuple[str, ...]
    positions: tuple[int, ...]
    versions: tuple[str, ...]
    instruction: OperationInstruction


class OperationSheet(Model):
    action: Literal["operation_sheet"]
    rows: tuple[ScopedInstruction, ...]
    unresolved: int
