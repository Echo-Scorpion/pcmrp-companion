"""Field and occurrence review contracts for a single immutable ECN submission."""

from typing import Annotated, Literal

from pydantic import Field

from .api_contract import Digest
from .policy_values import Model, PartNumber

Identifier = Annotated[str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
ReviewVersion = Annotated[int, Field(ge=1, le=2147483646)]
Comment = Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]
CorrectionField = Literal[
    "description",
    "unit",
    "part_kind",
    "part_type",
    "location",
    "header_comment",
    "part_number",
    "item_number",
    "quantity",
    "reference",
    "effective_from",
    "effective_to",
]


class CorrectionRequest(Model):
    field: CorrectionField
    line_id: Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")] | None = None
    note: Comment


class CorrectionPoint(Model):
    part_number: str
    position: int | None = None
    item_number: str = ""
    value: str


class CorrectionDecision(Model):
    reason: str
    actor: str
    at: str
    proposal_id: Identifier
    point: CorrectionPoint | None


class EcnCorrection(CorrectionRequest):
    id: Identifier
    original: CorrectionPoint
    original_parent: str
    source_revision: str
    revision: int
    proposal_id: Identifier
    requested_by: str
    requested_at: str
    current: CorrectionPoint | None
    change: Literal["deleted", "moved", "replaced", "changed", "unchanged"]
    open: bool
    decisions: tuple[CorrectionDecision, ...]


class CorrectionOccurrence(Model):
    line_id: str
    part_number: str
    item_number: str
    position: int
    quantity: str
    reference: str


class ResolveCorrection(Model):
    action: Literal["resolve_correction"]
    kind: Literal["part", "bom"]
    part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)] = ""
    expected_revision: ReviewVersion
    proposal_id: Identifier
    correction_id: Identifier
    reason: Comment


class ReturnBom(Model):
    action: Literal["return_bom"]
    parent_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)]
    expected_revision: ReviewVersion
    submission_id: Identifier
    source_fingerprint: Digest
    reason: Comment
    corrections: Annotated[tuple[CorrectionRequest, ...], Field(min_length=1, max_length=50)]
