"""Engineering item-master changes reviewed by ECN before publication."""

from typing import Annotated, Literal

from pydantic import Field

from .api_contract import Digest
from .ecn_correction_values import CorrectionRequest, EcnCorrection
from .policy_values import Model, PartNumber

EcnId = Annotated[str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
EcnVersion = Annotated[int, Field(ge=0, le=2147483646)]
PartType = Annotated[str, Field(max_length=256)]
PartMode = Literal["create", "duplicate", "edit"]
PartStage = Literal["preliminary", "submitted", "approved", "verified"]


class PartMasterFields(Model):
    # Older captured parts can have empty descriptions. New proposals validate their description when saved.
    description: Annotated[str, Field(max_length=90)]
    unit: Annotated[str, Field(max_length=6)] = "EA"
    part_kind: Literal["A", "P"] = "P"
    part_type: PartType = ""
    location: Annotated[str, Field(max_length=6)] = ""


class CreateBom(Model):
    action: Literal["create_bom"]
    new_part_number: PartNumber
    description: Annotated[str, Field(max_length=90)]
    existing_source_fingerprint: Digest | None = None
    unit: Annotated[str, Field(max_length=6)] = "EA"
    part_type: PartType = ""


SupplierReference = Annotated[str, Field(max_length=120, pattern=r"^[^\x00-\x1f]*$")]
Explanation = Annotated[str, Field(max_length=2000, pattern=r"^[^\x00]*$")]


class ReadPartReview(Model):
    action: Literal["part_review"]
    part_number: PartNumber
    mode: PartMode
    fields: PartMasterFields
    supplier_reference: SupplierReference | None = None


class PartMatch(Model):
    part_number: str
    description: str
    unit: str
    status: PartStage | Literal["released", "design"]
    match: Literal["reference", "description", "similar", "candidate"]


class AffectedQuantity(Model):
    id: Digest
    kind: Literal["balance", "supply", "demand", "parent", "draft"]
    label: str
    quantity: str | None
    unit: str
    stock_quantity: str | None = None
    unresolved: str


class PartDecision(Model):
    digest: Digest
    distinction: Explanation = ""
    confirmed: tuple[Digest, ...] = ()
    resolution: Explanation = ""


class PartEvidence(PartDecision):
    matches: tuple[PartMatch, ...]
    total_matches: int
    impacts: tuple[AffectedQuantity, ...]
    complete: bool


class PartReviewResult(Model):
    action: Literal["part_review"]
    part_number: str
    review: PartEvidence
    documents: dict[str, str]
    reference_available: bool


class SavePart(Model):
    action: Literal["save_part"]
    part_number: PartNumber
    mode: PartMode
    source_part_number: PartNumber | None = None
    source_fingerprint: Digest | None = None
    expected_revision: EcnVersion = 0
    fields: PartMasterFields
    supplier_reference: SupplierReference | None = None
    decision: PartDecision | None = None
    rebase_from: EcnId | None = None


class ReviewPart(Model):
    action: Literal["submit_part", "approve_part", "release_part"]
    part_number: PartNumber
    expected_revision: EcnVersion
    reason: Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]
    proposal_id: EcnId | None = None


class ReturnPart(Model):
    action: Literal["return_part"]
    part_number: PartNumber
    expected_revision: EcnVersion
    proposal_id: EcnId
    source_fingerprint: Digest
    reason: Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]
    replacement_part_number: PartNumber | None = None
    corrections: Annotated[tuple[CorrectionRequest, ...], Field(max_length=5)] = ()


class PartDetail(Model):
    action: Literal["part_detail"]
    part_number: PartNumber
    proposal_id: EcnId | None = None
    for_copy: bool = False


class PartEcns(Model):
    action: Literal["part_ecns"]
    stage: PartStage | None = None
    query: Annotated[str, Field(max_length=256)] = ""
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    limit: Annotated[int, Field(ge=1, le=200)] = 50


class PartEcn(Model):
    part_number: str
    mode: PartMode
    source_part_number: str | None = None
    source_fingerprint: Digest
    revision: int
    status: PartStage | Literal["returned", "declined"]
    declined_at: str | None = None
    declined_by: str | None = None
    decline_reason: str | None = None
    proposal_id: EcnId
    reason: str
    actor_name: str
    saved_at: str
    before: PartMasterFields | None = None
    proposed: PartMasterFields
    submitted_by: str | None = None
    submitted_at: str | None = None
    approved_by: str | None = None
    approved_at: str | None = None
    verified_at: str | None = None
    operation_id: str | None = None
    release_outcome: str | None = None
    review: PartEvidence | None = None
    rebased_from: EcnId | None = None
    corrections: tuple[EcnCorrection, ...] = ()


class PartDetailResult(Model):
    has_bom: bool = False
    has_bom_draft: bool = False
    action: Literal["part_detail"]
    part_number: str
    current: PartMasterFields | None = None
    source_fingerprint: Digest
    draft: PartEcn | None = None
    release_available: bool = False
    release_target: str | None = None
    release_notice: str | None = None


class PartEcnsResult(Model):
    action: Literal["part_ecns"]
    rows: tuple[PartEcn, ...]
    total: int
