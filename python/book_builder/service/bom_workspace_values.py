"""Typed operations for engineering history, comparison, review and controlled changes."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Digest, ServiceContext
from .assembly_copy_values import (
    CheckCopyNumbers,
    CopyDetail,
    CopyNumberCheck,
    CopyPage,
    CopySource,
    DeliverCopy,
    DiscardCopy,
    ListCopies,
    ReadCopy,
    ReadCopySource,
    ReviewCopy,
    SaveCopy,
    SubmitCopy,
)
from .bom_analysis_values import UsedByParent
from .bom_design_comparison_values import CompareDesigns, DesignComparison
from .bom_exposure_values import ReadSupplyExposure, SupplyExposure
from .bom_number_rule import NumberRole
from .bom_occurrence_values import (
    ComponentSubstitutes,
    DecideSubstitute,
    LinkInstruction,
    OccurrenceReview,
    OperationSheet,
    ProposeSubstitute,
    ReadComponentSubstitutes,
    ReadOccurrenceReview,
    ReadOperationSheet,
    UnlinkInstruction,
)
from .bom_pricing_values import MaterialEstimate, ReadMaterialEstimate
from .bom_production_values import ProductionReview, ReadProductionReview
from .bom_readiness_values import BomBuildDate, BomComponentTrace, ReadBomBuildDate, TraceBomComponents
from .bom_values import (
    BomCopyOrigin,
    EngineeringBomDisplayLine,
    EngineeringBomLine,
    RoutingEdit,
    RoutingSlots,
    UnitConfirmation,
)
from .drawing_review_values import (
    ApproveDrawing,
    DrawingCopiesResult,
    DrawingReviewResult,
    PublishDrawing,
    ReadDrawingCopies,
    ReadDrawingReview,
    WithdrawDrawing,
)
from .ecn_correction_values import CorrectionOccurrence, EcnCorrection, ResolveCorrection, ReturnBom
from .ecn_queue_values import EcnActivity, EcnQueuePage, PlanningCapture, ReadEcnActivity, ReadEcnQueue
from .part_ecn_values import (
    CreateBom,
    EcnId,
    PartDetail,
    PartDetailResult,
    PartEcns,
    PartEcnsResult,
    PartReviewResult,
    PartType,
    ReadPartReview,
    ReturnPart,
    ReviewPart,
    SavePart,
)
from .policy_values import Identity, Model, PartNumber

Revision = Annotated[int, Field(ge=0, le=2147483646)]
Note = Annotated[str, Field(max_length=16384, pattern=r"^[^\x00]*$")]
Reason = Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]
Occurrence = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")]
Status = Literal["source", "preliminary", "submitted", "approved", "verified", "retired", "requested"]


class DiscoverBoms(Model):
    action: Literal["discover"]
    query: Annotated[str, Field(max_length=256)] = ""
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    limit: Annotated[int, Field(ge=1, le=200)] = 50
    sort: Literal["part_number", "description"] = "part_number"
    descending: bool = False
    filter: Literal["all", "drafts", "source", "inventory", "assemblies"] = "all"
    category: Annotated[str, Field(max_length=256)] = ""
    status: Status | None = None


class BomIdentity(Model):
    parent_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)]


class ReadBomHistory(BomIdentity):
    action: Literal["history"]
    all_revisions: bool = False
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    limit: Annotated[int, Field(ge=1, le=200)] = 50


class CompareBom(BomIdentity):
    action: Literal["compare"]
    before_revision: Revision
    after_revision: Revision


class ResolveBom(BomIdentity):
    """Compare a retained draft's exact base with the latest official lines and the edited proposal."""

    action: Literal["merge"]
    base_revision: Revision
    base_lines: tuple[EngineeringBomLine, ...] | None = None
    base_comment: Note | None = None
    base_routing: RoutingSlots | None = None
    routing_edit: RoutingEdit | None = None
    lines: tuple[EngineeringBomLine, ...]
    header_comment: Note

    @model_validator(mode="after")
    def unique_occurrences(self):
        for lines in (self.lines, self.base_lines or ()):
            if len({line.line_id for line in lines}) != len(lines):
                raise ValueError("Duplicate occurrence identity in merge")
        return self


class ListBomChanges(Model):
    action: Literal["proposals"]
    parent_part_number: PartNumber | None = None
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    limit: Annotated[int, Field(ge=1, le=200)] = 50


class CandidateLines(Model):
    unit_confirmations: dict[Occurrence, UnitConfirmation] = Field(default_factory=dict)
    declared_units: dict[Occurrence, Note] = Field(default_factory=dict)
    declared_categories: dict[Occurrence, Note] = Field(default_factory=dict)
    parent_part_number: PartNumber
    source_fingerprint: Digest
    expected_revision: Revision
    lines: tuple[EngineeringBomLine, ...]
    header_comment: Note = ""

    @model_validator(mode="after")
    def unique_lines(self):
        if len({row.line_id for row in self.lines}) != len(self.lines):
            raise ValueError("Each occurrence requires its own identity")
        return self


class ReplacementReview(Model):
    from_part: PartNumber
    to_part: PartNumber
    comparison: Digest
    skip_reason: Annotated[str, Field(max_length=2000, pattern=r"^[^\x00]*$")] = ""


class ReplacementDisposition(UsedByParent):
    from_part: str
    to_part: str
    replacement_unit: str
    replacement_quantity: float | None
    disposition: Literal["staged", "skipped", "stale"]
    reason: str


class PreviewBomImport(Model):
    action: Literal["import_preview"]
    mode: Literal["append", "replace"]
    incoming: CandidateLines


class ImportReview(Model):
    mode: Literal["append", "replace"]
    comparison: Digest
    choices: dict[Occurrence, Literal["skip", "distinct"]]


class ImportComparisonRow(Model):
    row: int
    line_id: str
    part_number: str
    quantity: float
    declared_unit: str
    unit: str
    category: str
    known: bool
    match: Literal["new", "exact", "unit_changed", "edited", "sheet_repeat", "prior_import"]
    prior_revision: int | None
    prior_item: str
    prior_quantity: float | None
    prior_unit: str
    prior_proposal_id: str | None
    prior_row: int | None


class BomImportPreview(Model):
    action: Literal["import_preview"]
    comparison: Digest
    rows: tuple[ImportComparisonRow, ...]


class ImportDecision(ImportComparisonRow):
    decision: Literal["skip", "distinct", "append", "replace"]


class StageBomChanges(Model):
    action: Literal["stage"]
    kind: Literal["replacement", "import"]
    reason: Reason
    effective_date: date
    parents: Annotated[tuple[CandidateLines, ...], Field(min_length=1, max_length=100)]
    replacement_review: ReplacementReview | None = None
    import_review: ImportReview | None = None

    @model_validator(mode="after")
    def unique_parents(self):
        if self.import_review and (self.kind != "import" or len(self.parents) != 1):
            raise ValueError("Review a worksheet against one destination")
        if self.replacement_review and self.kind != "replacement":
            raise ValueError("Only a replacement has occurrence decisions")
        if len({p.parent_part_number for p in self.parents}) != len(self.parents):
            raise ValueError("Review each affected parent once")
        return self


class ApplyBomChanges(Model):
    action: Literal["apply", "reverse"]
    proposal_id: Annotated[str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
    reason: Reason
    accept_warnings: bool = False


class DeclineReview(Model):
    submission_id: EcnId
    revision: int
    reason: str


class ReviewBom(BomIdentity):
    reviewed_declines: tuple[EcnId, ...] | None = None
    action: Literal["submit", "approve", "verify", "release", "retire_bom", "recall_bom"]
    expected_revision: Revision
    source_fingerprint: Digest
    reason: Reason
    effective_date: date
    serial_scope: Annotated[str, Field(max_length=256)] = ""
    submission_id: (
        Annotated[str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")] | None
    ) = None


NumberOfferId = Annotated[str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]


class DeclineBom(BomIdentity):
    action: Literal["decline_bom"]
    expected_revision: Annotated[int, Field(ge=1, le=2147483646)]
    submission_id: EcnId
    source_fingerprint: Digest
    reason: Reason


class DeclinePart(Model):
    action: Literal["decline_part"]
    part_number: PartNumber
    expected_revision: Annotated[int, Field(ge=1, le=2147483646)]
    proposal_id: EcnId
    reason: Reason


class BatchBom(ReviewBom):
    action: Literal["approve"]
    submission_id: EcnId


class BatchPart(ReviewPart):
    action: Literal["approve_part"]
    proposal_id: EcnId


class BatchCopy(ReviewCopy):
    action: Literal["approve_copy"]


class ApproveEcns(Model):
    action: Literal["approve_ecns"]
    approvals: Annotated[
        tuple[Annotated[BatchBom | BatchPart | BatchCopy, Field(discriminator="action")], ...],
        Field(min_length=1, max_length=200),
    ]

    @model_validator(mode="after")
    def distinct_decisions(self):
        targets = set()
        for item in self.approvals:
            if isinstance(item, BatchCopy):
                key = ("copy", item.proposal_id)
            elif isinstance(item, BatchPart):
                key = ("part", item.part_number)
            else:
                if item.reviewed_declines is not None:
                    raise ValueError("Check earlier declines on this ECN individually")
                key = ("bom", item.parent_part_number)
            if key in targets:
                raise ValueError("Select only one revision of each proposal")
            targets.add(key)
        return self


class ReadNumberRule(Model):
    action: Literal["number_rule"]
    origin_role: NumberRole


class NumberRuleResult(Model):
    action: Literal["number_rule"]
    reference: str | None
    reservation_seconds: int | None


class OfferBomNumber(Model):
    action: Literal["offer_number"]
    rule_reference: Identity
    origin_role: NumberRole
    origin_parent: PartNumber | None = None
    origin_line_id: Occurrence | None = None


class BomNumberOffer(Model):
    offer_id: NumberOfferId
    part_number: PartNumber
    rule_reference: Identity
    expires_at: str


class ManageBomIdentity(Model):
    origin_parent: PartNumber | None = None
    origin_line_id: Occurrence | None = None
    origin_role: NumberRole | None = None
    number_offer_id: NumberOfferId | None = Field(default=None, exclude_if=lambda value: value is None)
    action: Literal["request_part", "retire_part", "recall_part"]
    part_number: PartNumber
    description: Annotated[str, Field(max_length=512)] = ""
    reason: Reason


class DuplicateBom(BomIdentity):
    part_type: PartType | None = None
    action: Literal["duplicate"]
    expected_revision: Revision
    source_fingerprint: Digest
    new_part_number: PartNumber
    description: Annotated[str, Field(min_length=1, max_length=90)]


class DescribeDesign(BomIdentity):
    action: Literal["describe_design"]
    expected_revision: Revision
    source_fingerprint: Digest
    description: Annotated[str, Field(min_length=1, max_length=90)]


class CloneBomBranch(BomIdentity):
    action: Literal["clone"]
    expected_revision: Revision
    source_fingerprint: Digest
    line_id: Occurrence
    variant_part_number: PartNumber
    component_revision: Revision
    component_fingerprint: Digest
    selected_line_ids: tuple[Occurrence, ...] | None = None
    reason: Reason


class GetBomReleaseFile(BomIdentity):
    action: Literal["release_file"]
    expected_revision: Revision
    source_fingerprint: Digest


class BomReleaseFile(Model):
    action: Literal["release_file"]
    parent_part_number: str
    revision: int
    source_fingerprint: Digest
    file_base64: str
    line_count: int
    sha256: Digest


class ListReviewQueue(Model):
    action: Literal["review_queue"]
    stage: Literal["submitted", "approved"] = "submitted"
    query: Annotated[str, Field(max_length=256)] = ""
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    limit: Annotated[int, Field(ge=1, le=200)] = 50


class ReadReviewDetail(BomIdentity):
    action: Literal["review_detail"]
    revision: Revision


class WorkspaceQuery(Model):
    query: Annotated[
        DiscoverBoms
        | ReadBomBuildDate
        | TraceBomComponents
        | ReadCopySource
        | CheckCopyNumbers
        | ReadNumberRule
        | ListCopies
        | ReadCopy
        | ReadEcnQueue
        | ReadEcnActivity
        | ReadBomHistory
        | CompareBom
        | CompareDesigns
        | ReadOccurrenceReview
        | ReadComponentSubstitutes
        | ReadOperationSheet
        | ReadSupplyExposure
        | ReadMaterialEstimate
        | ReadProductionReview
        | ResolveBom
        | ListBomChanges
        | PreviewBomImport
        | GetBomReleaseFile
        | ListReviewQueue
        | ReadReviewDetail
        | PartDetail
        | ReadPartReview
        | PartEcns
        | ReadDrawingReview
        | ReadDrawingCopies,
        Field(discriminator="action"),
    ]


class WorkspaceCommand(Model):
    expected_context: ServiceContext
    command: Annotated[
        StageBomChanges
        | SaveCopy
        | DiscardCopy
        | SubmitCopy
        | ReviewCopy
        | DeliverCopy
        | ApplyBomChanges
        | LinkInstruction
        | UnlinkInstruction
        | ProposeSubstitute
        | DecideSubstitute
        | ReturnBom
        | DeclineBom
        | DeclinePart
        | ResolveCorrection
        | ReviewBom
        | ApproveEcns
        | ManageBomIdentity
        | OfferBomNumber
        | CloneBomBranch
        | DuplicateBom
        | DescribeDesign
        | CreateBom
        | SavePart
        | ReturnPart
        | ReviewPart
        | ApproveDrawing
        | PublishDrawing
        | WithdrawDrawing,
        Field(discriminator="action"),
    ]


class BomCatalogRow(Model):
    revision_label: str = ""
    has_source: bool = False
    part_number: str
    description: str
    part_category: str
    part_kind: str
    source_revision: str
    draft_revision: int
    status: Status


class BomCatalogPage(Model):
    action: Literal["discover"]
    total: int
    rows: tuple[BomCatalogRow, ...]


class VariantOrigin(Model):
    from_revision_label: str = ""
    from_part: str
    from_source_revision: str
    from_revision: int
    from_fingerprint: str
    line_id: str
    variant: str


class BomAuditEvent(Model):
    revision_label: str = ""
    copied_revision_label: str = ""
    change_summary: str = ""
    change_details: tuple[str, ...] = ()
    release_outcome: str | None = None
    operation_id: str | None = None
    changed_slots: tuple[int, ...] = ()
    copy_origin: BomCopyOrigin | None = None
    lineage: VariantOrigin | None = None
    origin_parent: str | None = None
    origin_role: str | None = None
    origin_line_id: str | None = None
    action: str
    revision: int
    actor_sid: str
    actor_name: str = ""
    source_revision: str = ""
    saved_at: str
    reason: str
    status: Status | Literal["declined"]
    effective_date: str | None = None
    serial_scope: str = ""


class ActiveBomApproval(Model):
    revision_label: str = ""
    routing_edit: RoutingEdit | None = None
    revision: int
    source_revision: str
    source_fingerprint: Digest
    part_kind: str
    effective_date: str
    serial_scope: str
    line_count: int
    status: Literal["approved", "verified"]


class BomHistoryPage(Model):
    decline_reviews: tuple[DeclineReview, ...] | None = None
    corrections: tuple[EcnCorrection, ...] = ()
    direct_release_notice: str | None = None
    direct_release_available: bool = False
    direct_release_target: str | None = None
    active_approval: ActiveBomApproval | None = None
    action: Literal["history"]
    total: int
    rows: tuple[BomAuditEvent, ...]


class BomDifference(Model):
    line_id: str
    change: Literal["added", "removed", "modified", "moved"]
    fields: tuple[str, ...]
    before: EngineeringBomDisplayLine | None
    after: EngineeringBomDisplayLine | None
    before_index: int | None
    after_index: int | None


class ComparisonPage(Model):
    before_routing: tuple[str, ...] | None = None
    after_routing: tuple[str, ...] | None = None
    action: Literal["compare"]
    rows: tuple[BomDifference, ...]
    before_comment: str
    after_comment: str


class ReviewQueueEntry(BomIdentity):
    submission_id: str
    revision: int
    revision_label: str
    description: str
    source_fingerprint: Digest
    status: Literal["submitted", "approved"]
    reason: str
    submitted_by: str
    submitted_at: str
    effective_date: str
    serial_scope: str
    release_due: bool


class ReviewQueuePage(Model):
    action: Literal["review_queue"]
    total: int
    submitted_count: int
    approved_count: int
    rows: tuple[ReviewQueueEntry, ...]


class ReviewQueueDetail(Model):
    decline_reviews: tuple[DeclineReview, ...] | None = None
    corrections: tuple[EcnCorrection, ...] = ()
    occurrences: tuple[CorrectionOccurrence, ...] = ()
    routine_delivery: Literal["waiting", "checking", "attention"] | None = None
    before_part_kind: Literal["P", "A"] | None = None
    after_part_kind: Literal["P", "A"] | None = None
    before_part_type: str | None = None
    after_part_type: str | None = None
    action: Literal["review_detail"]
    entry: ReviewQueueEntry
    line_count: int
    baseline_label: str
    comparison: ComparisonPage
    before_description: str
    after_description: str
    new_assembly_unit: str | None = None
    new_assembly_part_type: str | None = None
    source_changed: bool
    direct_release_notice: str | None = None
    direct_release_available: bool = False
    direct_release_target: str | None = None


class MergeConflict(Model):
    mine_after: str | None = None
    theirs_after: str | None = None
    mine_index: int | None = None
    theirs_index: int | None = None
    line_id: str
    field: str
    base: str
    mine: str
    theirs: str


class ResolvedLines(Model):
    routing_edit: RoutingEdit | None = None
    action: Literal["merge"]
    lines: tuple[EngineeringBomLine, ...]
    header_comment: str
    conflicts: tuple[MergeConflict, ...]
    expected_revision: int
    source_fingerprint: str


class ChangeSetDecision(Model):
    state: Literal["staged", "applied", "reversed"]
    actor: str
    at: str
    reason: str


class ChangeSetReturn(Model):
    reason: str
    corrections: tuple[EcnCorrection, ...]


class ChangeSetParent(Model):
    planning_capture: PlanningCapture | None = None
    parent_part_number: str
    source_revision: str
    applied_revision: int | None = None
    revision_label: str = ""
    status: str
    submission_id: str | None = None
    returned: ChangeSetReturn | None = None
    verified_at: str | None = None
    release_outcome: str | None = None
    reversed_revision: int | None = None
    later_revision: int | None = None
    later_source_revision: str | None = None
    later_label: str = ""
    later_submission_id: str | None = None
    later_status: str | None = None
    later_returned: ChangeSetReturn | None = None
    diverged: bool = False


class ProposalSummary(Model):
    decisions: tuple[ChangeSetDecision, ...] = ()
    parent_progress: tuple[ChangeSetParent, ...] = ()
    dispositions: tuple[ReplacementDisposition, ...] = ()
    import_rows: tuple[ImportDecision, ...] = ()
    before: dict[str, tuple[EngineeringBomLine, ...]] = Field(default_factory=dict)
    proposal_id: str
    kind: str
    state: Literal["staged", "applied", "reversed"]
    reason: str
    effective_date: str
    actor_sid: str
    saved_at: str
    parents: tuple[CandidateLines, ...]
    warnings: tuple[str, ...]


class ProposalPage(Model):
    action: Literal["proposals"]
    total: int
    rows: tuple[ProposalSummary, ...]


class BomCommandReceipt(Model):
    declined_through: int | None = Field(default=None, exclude_if=lambda value: value is None)
    approval_ids: tuple[EcnId, ...] | None = Field(default=None, exclude_if=lambda value: value is None)
    queued_boms: tuple[PartNumber, ...] | None = Field(default=None, exclude_if=lambda value: value is None)
    number_offer: BomNumberOffer | None = None
    revision_label: str = ""
    revision: int | None = None
    operation_id: str | None = None
    action: str
    status: str
    parents: tuple[str, ...]
    proposal_id: str | None = None
    warnings: tuple[str, ...] = ()


class WorkspaceReadResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    result: Annotated[
        BomCatalogPage
        | BomBuildDate
        | BomComponentTrace
        | CopySource
        | CopyNumberCheck
        | NumberRuleResult
        | CopyDetail
        | CopyPage
        | EcnQueuePage
        | EcnActivity
        | BomHistoryPage
        | ComparisonPage
        | DesignComparison
        | OccurrenceReview
        | ComponentSubstitutes
        | OperationSheet
        | SupplyExposure
        | MaterialEstimate
        | ProductionReview
        | ResolvedLines
        | ProposalPage
        | BomImportPreview
        | BomReleaseFile
        | ReviewQueuePage
        | ReviewQueueDetail
        | PartDetailResult
        | PartReviewResult
        | PartEcnsResult
        | DrawingReviewResult
        | DrawingCopiesResult,
        Field(discriminator="action"),
    ]


class WorkspaceWriteResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    result: BomCommandReceipt


WORKSPACE_ROUTES = (
    ("/engineering/bom/workspace", "readEngineeringWorkspace", WorkspaceQuery, WorkspaceReadResponse),
    ("/engineering/bom/command", "changeEngineeringWorkspace", WorkspaceCommand, WorkspaceWriteResponse),
)
