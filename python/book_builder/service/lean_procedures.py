"""Versioned, illustrated instructions with separately retained readings, checks and feedback."""

import base64
import re
from decimal import Decimal
from hashlib import sha256
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Cursor, Revision
from .dispatch_values import OperationId
from .lean_schedule import TaskSchedule
from .lean_values import (
    LeanBody,
    LeanConflict,
    LeanDate,
    LeanGrid,
    LeanId,
    LeanLabel,
    LeanOffset,
    LeanPhoto,
    LeanQuery,
    LeanResponse,
    LeanText,
    LeanUnit,
)
from .policy_values import Identity, Model, PartNumber
from .sop_formatting import SopMarks, check_marks
from .sop_handoff import SopHandoff, SopHandoffView
from .sop_order import DirectoryOrder
from .sop_routing import SopApprovalPlan
from .sop_site_values import SopSiteCopy, SopSiteOrigin
from .sop_values import (
    SopColour,
    SopDigest,
    SopDocumentSource,
    SopField,
    SopLink,
    SopMedia,
    SopPaper,
    SopPerson,
    SopRole,
    SopSeconds,
    SopSourceStatus,
)
from .users import PersonSid

Language = Annotated[str, Field(pattern=r"^[a-z]{2,3}(-[A-Z]{2})?$")]
MEASUREMENT = r"^-?(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?$"
Measure = Annotated[str, Field(pattern=MEASUREMENT)]
StepNumber = Annotated[int, Field(ge=1, le=40)]


# Keep the original serialized order and defaults for retries from the prior desktop.
def _absent(value):
    return value is None


def _empty(value):
    return not value


class ProcedureCheck(Model):
    kind: Literal["pass", "text", "measure", "choice", "confirm"]
    unit: LeanUnit | None = None
    minimum: Measure | None = None
    maximum: Measure | None = None
    options: tuple[LeanLabel, ...] = Field(default=(), max_length=12, exclude_if=_empty)

    @model_validator(mode="after")
    def valid_range(self):
        if self.kind == "choice":
            if len(self.options) < 2 or len(set(value.casefold() for value in self.options)) != len(self.options):
                raise ValueError("Add at least two different choices")
        elif self.options:
            raise ValueError("Only a list can have choices")
        if self.kind == "measure":
            if not self.unit or self.minimum is None or self.maximum is None:
                raise ValueError("A measurement needs its unit and range")
            if Decimal(self.minimum) > Decimal(self.maximum):
                raise ValueError("The minimum exceeds the maximum")
        elif self.unit or self.minimum is not None or self.maximum is not None:
            raise ValueError("Only a measurement has a unit and range")
        return self


class StepText(Model):
    title: LeanLabel
    instruction: LeanText
    expected: LeanText
    warning: LeanText | None = None
    fields: tuple[SopField, ...] = Field(default=(), max_length=4, exclude_if=_empty)
    captions: tuple[LeanLabel, ...] = Field(default=(), max_length=7, exclude_if=_empty)
    choices: tuple[LeanLabel, ...] = Field(default=(), max_length=12, exclude_if=_empty)
    instruction_marks: SopMarks = ()
    expected_marks: SopMarks = ()

    @model_validator(mode="after")
    def exact_formatting(self):
        check_marks(self.instruction, self.instruction_marks)
        check_marks(self.expected, self.expected_marks)
        return self


class ProcedureStep(StepText):
    photo: LeanPhoto | None = None
    check: ProcedureCheck | None = None
    critical: bool = Field(default=False, exclude_if=_empty)
    require_photo: bool = Field(default=False, exclude_if=_empty)
    planned_seconds: SopSeconds | None = Field(default=None, exclude_if=_absent)
    seconds_per_part: SopSeconds | None = Field(default=None, exclude_if=_absent)
    photo_role: SopRole | None = Field(default=None, exclude_if=_absent)
    media: tuple[SopMedia, ...] = Field(default=(), max_length=6, exclude_if=_empty)
    link: SopLink | None = Field(default=None, exclude_if=_absent)
    document_source: SopDocumentSource | None = Field(default=None, exclude_if=_absent)

    def thumbnail_source(self, selected: str | None = None) -> LeanPhoto | SopMedia | None:
        """The optional selection follows the photo through reordering and chunked transfer."""
        if self.photo and self.photo_role != "bad":
            if selected is None or sha256(base64.b64decode(self.photo.data)).hexdigest() == selected:
                return self.photo
        return next(
            (
                item
                for item in self.media
                if not item.duration_ms and item.role != "bad" and (selected is None or item.sha256 == selected)
            ),
            None,
        )

    @model_validator(mode="after")
    def usable_step(self):
        if self.critical and (not self.check or self.check.kind not in ("pass", "measure")):
            raise ValueError("A critical step needs a pass/fail check or measurement")
        if self.require_photo and not self.check:
            raise ValueError("A required photo needs a check")
        if self.captions or self.choices or (self.photo_role and not self.photo):
            raise ValueError("Source captions and choices belong to the image or check")
        if len({field.label.casefold() for field in self.fields}) != len(self.fields):
            raise ValueError("Use different headings within a step")
        return self


class ProcedureTranslation(Model):
    language: Language
    title: LeanLabel
    steps: Annotated[tuple[StepText, ...], Field(min_length=1, max_length=40)]
    # A request for on-device suggestions in the supervisor editor. The
    # preference carries no translated text, evidence or approval state.
    auto_translate_on_save: bool = Field(default=False, exclude_if=lambda value: not value)


class ProcedureContent(Model):
    procedure_id: LeanId
    title: LeanLabel
    language: Language
    station: LeanLabel
    part_number: PartNumber | None = None
    operation: Identity | None = None
    occurrence: LeanLabel | None = None
    revision_note: LeanText
    requires_reverification: bool
    signoffs: Literal[1, 2] = 1
    steps: Annotated[tuple[ProcedureStep, ...], Field(min_length=1, max_length=40)]
    translations: Annotated[tuple[ProcedureTranslation, ...], Field(max_length=8)] = ()
    review_on: LeanDate | None = Field(default=None, exclude_if=_absent)
    folder: LeanLabel | None = Field(default=None, exclude_if=_absent)
    tags: tuple[LeanLabel, ...] = Field(default=(), max_length=8, exclude_if=_empty)
    paper: SopPaper | None = Field(default=None, exclude_if=_absent)
    thumbnail_sha256: SopDigest | None = Field(default=None, exclude_if=_absent)

    @model_validator(mode="after")
    def complete_translations(self):
        if len(self.steps) != 1 and any(s.document_source and s.document_source.manual for s in self.steps):
            raise ValueError("An entire manual uses one reference step")
        if self.thumbnail_sha256 and not any(step.thumbnail_source(self.thumbnail_sha256) for step in self.steps):
            raise ValueError("Choose a photo in this revision that is not a bad example")
        if self.paper and self.paper.cover_notes:
            self.paper.cover_notes.check_source(self.language, self.steps)
        if any(step.link and step.link.procedure_id == self.procedure_id for step in self.steps):
            raise ValueError("Link to a different procedure")
        if len({tag.casefold() for tag in self.tags}) != len(self.tags):
            raise ValueError("Use different tags")
        if sum(media.size for step in self.steps for media in step.media) > 24 * 1024 * 1024:
            raise ValueError("Keep media under 24 MiB per instruction")
        languages = {self.language}
        for translation in self.translations:
            if translation.language in languages or len(translation.steps) != len(self.steps):
                raise ValueError("Provide a complete translation in a distinct language")
            languages.add(translation.language)
            for source, local in zip(self.steps, translation.steps, strict=True):
                if source.warning and not local.warning:
                    raise ValueError("Translate every warning")
                if len(source.fields) != len(local.fields):
                    raise ValueError("Translate each supporting field")
                if len(local.choices) != (len(source.check.options) if source.check else 0) or len(
                    {o.casefold() for o in local.choices}
                ) != len(local.choices):
                    raise ValueError("Translate every choice separately")
                # Old photos had one shared caption. Keep those instructions readable.
                if (source.media or local.captions or source.photo_role) and len(local.captions) != (
                    len(source.media) + int(source.photo is not None)
                ):
                    raise ValueError("Translate every media description")
        return self

    def languages(self):
        return (self.language, *(item.language for item in self.translations))


class ProcedureAnswer(Model):
    step: StepNumber
    value: LeanText
    comment: LeanText | None = Field(default=None, exclude_if=_absent)
    evidence: SopMedia | None = Field(default=None, exclude_if=_absent)

    @model_validator(mode="after")
    def photo_only(self):
        if self.evidence and (self.evidence.role != "show" or not self.evidence.mime.startswith("image/")):
            raise ValueError("Evidence must be a photo")
        return self


def _require_operation_link(operation_id, job, operation):
    if operation_id is not None and not (job and operation):
        raise ValueError("An operation number requires its job and operation name")


class ProcedureRecord(LeanBody):
    procedure_id: LeanId
    revision: Revision
    expected_current: Revision
    action: Literal["read", "run", "feedback"]
    language: Language
    job: LeanLabel | None = None
    operation: Identity | None = None
    # Keep the original command digest for retries of older, unnumbered records.
    operation_id: OperationId | None = Field(default=None, exclude_if=lambda value: value is None)
    serial: LeanLabel | None = None
    answers: Annotated[tuple[ProcedureAnswer, ...], Field(max_length=40)] = ()
    note: LeanText | None = None
    step: StepNumber | None = None
    operator_name: LeanLabel | None = Field(default=None, exclude_if=_absent)
    quantity: int | None = Field(default=None, ge=1, le=999999, exclude_if=_absent)
    start_id: LeanId | None = Field(default=None, exclude_if=_absent)
    stopped: bool = Field(default=False, exclude_if=_empty)

    @model_validator(mode="after")
    def valid_action(self):
        _require_operation_link(self.operation_id, self.job, self.operation)
        if self.action == "run" and not (self.job and self.operation):
            raise ValueError("A run requires the job and operation")
        if self.action != "run" and (
            self.answers or self.operator_name or self.quantity or self.start_id or self.stopped
        ):
            raise ValueError("Only a run records results")
        if self.action == "feedback" and not self.note:
            raise ValueError("Feedback needs a description")
        if self.action != "feedback" and self.step:
            raise ValueError("Only feedback can refer to a single step")
        return self


class SopStart(LeanBody):
    procedure_id: LeanId
    revision: Revision
    expected_current: Revision
    language: Language
    job: LeanLabel
    operation: Identity
    operation_id: OperationId | None = None
    serial: LeanLabel | None = None
    operator_name: LeanLabel | None = None
    quantity: int | None = Field(default=None, ge=1, le=999999)


def evaluate_record(content: ProcedureContent, record: ProcedureRecord, current: str):
    """Check against the selected revision. Never apply the latest limits to earlier work."""
    if record.procedure_id != content.procedure_id or record.expected_current != current:
        raise LeanConflict("stale_lean")
    if record.language not in content.languages() or (record.step and record.step > len(content.steps)):
        raise LeanConflict("lean_check")
    if record.action != "run":
        return ()
    checks = {n: step.check for n, step in enumerate(content.steps, 1) if step.check}
    answers = {answer.step: answer for answer in record.answers}
    if (
        not answers.keys() <= checks.keys()
        or (not record.stopped and answers.keys() != checks.keys())
        or len(record.answers) != len(answers)
    ):
        raise LeanConflict("lean_check")
    failed = []
    for step, answer in sorted(answers.items()):
        check = checks[step]
        value = answer.value
        if content.steps[step - 1].require_photo and not answer.evidence:
            raise LeanConflict("lean_check")
        if check.kind == "choice" and value not in check.options:
            raise LeanConflict("lean_check")
        if check.kind == "confirm" and value != "confirmed":
            raise LeanConflict("lean_check")
        if check.kind == "pass":
            if value not in {"pass", "fail"}:
                raise LeanConflict("lean_check")
            if value == "fail":
                failed.append(step)
        elif check.kind == "measure":
            if not re.fullmatch(MEASUREMENT, value):
                raise LeanConflict("lean_check")
            if not Decimal(check.minimum) <= Decimal(value) <= Decimal(check.maximum):
                failed.append(step)
    if (failed and not record.note) or (record.stopped and not failed):
        raise LeanConflict("lean_check")
    return tuple(failed)


ProcedureStatus = Literal["draft", "reviewing", "returned", "approved"]


class SopOwnerChange(Model):
    """Omit the change to inherit. A present, null sid deliberately clears the owner."""

    sid: Identity | None


class SopTracking(Model):
    """New audit checks for this edition. They never change existing assignments."""

    worker_sids: tuple[PersonSid, ...] = Field(min_length=1, max_length=20)
    schedule: TaskSchedule
    instruction: LeanLabel | None = None

    @model_validator(mode="after")
    def distinct_workers(self):
        if len(set(self.worker_sids)) != len(self.worker_sids):
            raise ValueError("Choose each employee once")
        return self


class SopTrackingReview(Model):
    workers: tuple[SopPerson, ...]
    schedule: TaskSchedule
    instruction: LeanLabel | None
    checks_per_worker: int
    confirmation: SopDigest


class SaveProcedure(LeanBody):
    accountable_owner: SopOwnerChange | None = Field(default=None, exclude_if=_absent)
    site_copy: SopSiteCopy | None = Field(default=None, exclude_if=_absent)
    content: ProcedureContent
    expected_revision: Cursor
    expected_status: ProcedureStatus | None
    expect_no_holds: Literal[True] | None = Field(default=None, exclude_if=_absent)
    approvers: tuple[Identity, ...] = Field(default=(), max_length=2, exclude_if=_empty)
    pool_preview: SopDigest | None = Field(default=None, exclude_if=_absent)
    handoff: SopHandoff | None = Field(default=None, exclude_if=_absent)
    expected_source_snapshot: SopDigest | None = Field(default=None, exclude_if=_absent)
    tracking: SopTracking | None = Field(default=None, exclude_if=_absent)
    clear_tracking: Literal[True] | None = Field(default=None, exclude_if=_absent)

    @model_validator(mode="after")
    def reviewers(self):
        if self.tracking and self.clear_tracking:
            raise ValueError("Change or remove the proposed schedule in separate requests")
        if self.site_copy and self.accountable_owner:
            raise ValueError("Assign an owner separately in the destination site")
        if self.pool_preview and self.approvers:
            raise ValueError("Choose a reviewer pool or individual signers")
        if self.approvers and (
            len(set(self.approvers)) != len(self.approvers) or len(self.approvers) != self.content.signoffs
        ):
            raise ValueError("Choose one different supervisor for each signature")
        if self.handoff and self.handoff.ordered and len(self.approvers) != 2:
            raise ValueError("Name two reviewers before choosing a review order")
        return self


class ProcedureReview(LeanBody):
    procedure_id: LeanId
    revision: Revision
    decision: Literal["approve", "return", "withdraw"]
    reviewed_languages: Annotated[tuple[Language, ...], Field(max_length=9)]
    note: LeanText | Literal[""] = ""
    reviewed_tracking: SopDigest | None = Field(default=None, exclude_if=_absent)

    @model_validator(mode="after")
    def approve_checks(self):
        if self.decision != "approve" and not self.note:
            raise ValueError("Explain the return or withdrawal")
        if self.reviewed_tracking and self.decision != "approve":
            raise ValueError("Only an approval can confirm new assignments")
        return self


def review_outcome(content, review, approvers, actor):
    if actor in approvers:
        raise LeanConflict("lean_reviewed")
    if review.decision in ("return", "withdraw"):
        return "returned"
    if sorted(review.reviewed_languages) != sorted(content.languages()):
        raise LeanConflict("lean_check")
    return "approved" if len(approvers) + 1 == content.signoffs else "reviewing"


SopKind = Literal["advanced", "tracked", "checklist", "video", "photo", "manual", "critical", "translated"]


class ProceduresQuery(LeanQuery):
    suggest: Literal["station", "operation", "folder"] | None = Field(default=None, exclude_if=_absent)
    # For a selection, send zero-based positions in this authorized search,
    # not 10,000 potentially long IDs through the 256 KiB request boundary.
    archive_check: Literal["all"] | Annotated[tuple[LeanOffset, ...], Field(min_length=1, max_length=10_000)] | None = (
        Field(default=None, exclude_if=_absent)
    )
    exact_id: LeanId | None = Field(default=None, exclude_if=_absent)
    exact_title: LeanLabel | None = Field(default=None, exclude_if=_absent)
    created_from: LeanDate | None = Field(default=None, exclude_if=_absent)
    created_to: LeanDate | None = Field(default=None, exclude_if=_absent)
    include_created: bool = Field(default=False, exclude_if=_empty)
    site: LeanLabel | None = Field(default=None, exclude_if=_absent)
    part_number: PartNumber | None = None
    operation: Identity | None = None
    show: Literal[
        "all",
        "approved",
        "draft",
        "reviewing",
        "pending",
        "mine",
        "contributing",
        "returned",
        "returned_to_me",
        "unassigned",
        "due",
        "linked",
        "issues",
    ] = "all"
    sort: Literal["id", "id_desc", "title", "title_desc", "recent", "oldest", "due", "due_desc"] = "id"
    kind: Literal["all"] | SopKind = "all"
    kinds: tuple[SopKind, ...] = Field(default=(), max_length=8, exclude_if=_empty)
    finder: bool = Field(default=False, exclude_if=_empty)
    station: LeanLabel | None = Field(default=None, exclude_if=_absent)
    steps_only: bool = Field(default=False, exclude_if=_empty)
    header_colour: SopColour | None = Field(default=None, exclude_if=_absent)
    created_by: LeanLabel | None = Field(default=None, exclude_if=_absent)
    owned_by: LeanLabel | None = Field(default=None, exclude_if=_absent)
    written_by: LeanLabel | None = Field(default=None, exclude_if=_absent)
    date_field: Literal["changed", "review"] | None = Field(default=None, exclude_if=_absent)
    date_from: LeanDate | None = Field(default=None, exclude_if=_absent)
    date_to: LeanDate | None = Field(default=None, exclude_if=_absent)
    folder_scope: Literal["exact", "tree", "unfiled"] | None = Field(default=None, exclude_if=_absent)
    folder: LeanLabel | None = None
    tag: LeanLabel | None = None
    thumbnails: bool = False
    directory: bool = Field(default=False, exclude_if=_empty)
    label_code: Annotated[str, Field(pattern=r"^(FOLDER/[A-F0-9]{20}|REQUEST/SOP)$")] | None = Field(
        default=None, exclude_if=_absent
    )

    @model_validator(mode="after")
    def approved_directory(self):
        if self.suggest:
            expected = ProceduresQuery(
                expected_context=self.expected_context,
                show="approved",
                search=self.search,
                offset=self.offset,
                site=self.site,
                part_number=self.part_number if self.suggest == "operation" else None,
            )
            if self.model_copy(update={"suggest": None}) != expected:
                raise ValueError("Search approved choices within the current site and part")
        if self.archive_check is not None:
            entire = self.archive_check == "all"
            if not entire and tuple(sorted(set(self.archive_check))) != self.archive_check:
                raise ValueError("Choose each directory position once in increasing order")
            expected = ProceduresQuery(
                expected_context=self.expected_context,
                directory=True,
                show="approved",
                search="" if entire else self.search,
            )
            if self.model_copy(update={"archive_check": None}) != expected:
                raise ValueError("Check an approved directory or its selected search results")
        if self.directory and (self.show != "approved" or self.thumbnails or self.finder):
            raise ValueError("The folder directory lists approved instructions without images")
        if self.kinds and (self.kind != "all" or len(set(self.kinds)) != len(self.kinds)):
            raise ValueError("Choose each type once")
        if self.date_from and self.date_to and self.date_from > self.date_to:
            raise ValueError("Choose an end date on or after the start date")
        if self.created_from and self.created_to and self.created_from > self.created_to:
            raise ValueError("Choose creation dates in chronological order")
        if self.folder_scope == "tree" and (not self.folder or not self.folder.strip(" /")):
            raise ValueError("Choose a parent folder")
        if self.folder_scope == "unfiled" and self.folder:
            raise ValueError("Unfiled procedures have no folder")
        if self.label_code and not self.directory:
            raise ValueError("Choose a folder from the approved directory first")
        return self


class ProcedureSummary(Model):
    raised_on: LeanDate | None = Field(default=None, exclude_if=_absent)
    owner_name: str | None = Field(default=None, exclude_if=_absent)
    creator: str | None = Field(default=None, exclude_if=_absent)
    header_colour: SopColour | None = Field(default=None, exclude_if=_absent)
    writer: str | None = Field(default=None, exclude_if=_absent)
    return_note: LeanText | None = Field(default=None, exclude_if=_absent)
    procedure_id: LeanId
    revision: Revision
    title: LeanLabel
    station: LeanLabel
    part_number: PartNumber | None
    operation: Identity | None
    languages: tuple[Language, ...]
    status: ProcedureStatus
    requires_reverification: bool
    revision_note: LeanText
    changed_at: str
    approvals: int
    signoffs: int
    folder: LeanLabel | None = Field(default=None, exclude_if=_absent)
    tags: tuple[LeanLabel, ...] = Field(default=(), exclude_if=_empty)
    review_on: LeanDate | None = Field(default=None, exclude_if=_absent)
    step_count: int | None = Field(default=None, exclude_if=_absent)
    planned_seconds: int | None = Field(default=None, exclude_if=_absent)
    seconds_per_part: int | None = Field(default=None, exclude_if=_absent)
    open_issues: int | None = Field(default=None, exclude_if=_absent)
    thumbnail: LeanPhoto | None = Field(default=None, exclude_if=_absent)


class ProcedureSuggestion(Model):
    source: Literal["routing", "procedure"]
    value: Identity
    part_number: PartNumber | None = Field(default=None, exclude_if=_absent)
    station: LeanLabel | None = Field(default=None, exclude_if=_absent)


class ProceduresResponse(LeanResponse):
    suggestions: tuple[ProcedureSuggestion, ...] | None = Field(default=None, exclude_if=_absent)
    archive_snapshot: SopDigest | None = Field(default=None, exclude_if=_absent)
    managed_sites: tuple[LeanLabel, ...] = Field(default=(), exclude_if=_empty)
    sites: tuple[LeanLabel, ...] | None = Field(default=None, exclude_if=_absent)
    awaiting_me: int = Field(default=0, exclude_if=_empty)
    returned_to_me: int = Field(default=0, exclude_if=_empty)
    feedback_for_me: int = Field(default=0, ge=0, exclude_if=_empty)
    manage_access: bool = Field(default=False, exclude_if=_empty)
    reader_print: bool = Field(default=True, exclude_if=lambda value: value is True)
    items: tuple[ProcedureSummary, ...]
    next_offset: LeanOffset | None
    folder_codes: dict[str, str] | None = Field(default=None, exclude_if=_absent)
    directory_order: DirectoryOrder | None = Field(default=None, exclude_if=_absent)
    label_grid: LeanGrid | None = Field(default=None, exclude_if=_absent)


class ProcedureQuery(LeanBody):
    procedure_id: LeanId
    check_library_holds: Literal[True] | None = Field(default=None, exclude_if=_absent)
    require_current_approval: Literal[True] | None = Field(default=None, exclude_if=_absent)
    revision: Revision | None = None
    history_offset: LeanOffset = 0
    job: LeanLabel | None = None
    operation: Identity | None = None
    operation_id: OperationId | None = None

    @model_validator(mode="after")
    def valid_link(self):
        _require_operation_link(self.operation_id, self.job, self.operation)
        if self.require_current_approval and (
            self.job or self.operation or not self.revision or self.check_library_holds
        ):
            raise ValueError("Follow a current approval by exact revision without job or library details")
        if self.check_library_holds and (self.job or self.operation or not self.revision):
            raise ValueError("Check library holds on an exact revision without a job")
        return self


class ReviewEvidence(Model):
    decision: ProcedureStatus
    reviewer: str
    reviewer_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    note: LeanText | Literal[""]
    reviewed_at: str


class ProcedureResponse(LeanResponse):
    allow_blank_approval: bool = Field(default=False, exclude_if=_empty)
    tracking: SopTrackingReview | None = Field(default=None, exclude_if=_absent)
    accountable_owner: SopPerson | None = Field(default=None, exclude_if=_absent)
    owner_action: Literal["inherit", "set", "clear"] | None = Field(default=None, exclude_if=_absent)
    history_grid: LeanGrid | None = Field(default=None, exclude_if=_absent)
    raised_on: LeanDate | None = Field(default=None, exclude_if=_absent)
    saved_on: LeanDate | None = Field(default=None, exclude_if=_absent)
    link_review_required: bool = Field(default=False, exclude_if=_empty)
    sites: tuple[LeanLabel, ...] | None = Field(default=None, exclude_if=_absent)
    site_copy: SopSiteOrigin | None = Field(default=None, exclude_if=_absent)
    review_pool: bool = Field(default=False, exclude_if=_empty)
    manual: SopDocumentSource | None = Field(default=None, exclude_if=_absent)
    staff_manual_url: str | None = Field(default=None, exclude_if=_absent)
    staff_manual_grid: LeanGrid | None = Field(default=None, exclude_if=_absent)
    handoff: SopHandoffView | None = Field(default=None, exclude_if=_absent)
    approval_plan: SopApprovalPlan | None = Field(default=None, exclude_if=_absent)
    reader_print: bool = Field(default=True, exclude_if=lambda value: value is True)
    content: ProcedureContent
    selected: ProcedureSummary
    current: ProcedureSummary | None
    latest: ProcedureSummary
    history: tuple[ProcedureSummary, ...]
    next_offset: LeanOffset | None
    author: str | None
    author_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    reviews: tuple[ReviewEvidence, ...]
    grid: LeanGrid
    feedback_enabled: bool = True
    feedback_grid: LeanGrid | None = Field(default=None, exclude_if=_absent)
    held: bool
    approvers: tuple[SopPerson, ...] = Field(default=(), exclude_if=_empty)
    links_changed: tuple[SopLink, ...] = Field(default=(), exclude_if=_empty)
    link_grids: dict[str, LeanGrid] = Field(default_factory=dict, exclude_if=_empty)
    source_snapshot: SopDigest | None = Field(default=None, exclude_if=_absent)
    source_status: tuple[SopSourceStatus, ...] = Field(default=(), exclude_if=_empty)
    source_review_required: bool = Field(default=False, exclude_if=_empty)


class ProcedureLogQuery(LeanBody):
    procedure_id: LeanId | None = Field(default=None, exclude_if=_absent)
    offset: LeanOffset = 0
    open_only: bool = False
    start_date: LeanDate | None = None
    end_date: LeanDate | None = None
    show: Literal["all", "run", "read", "feedback", "failed", "critical", "feedback_for_me"] = "all"
    search: LeanLabel | None = None

    @model_validator(mode="after")
    def ordered(self):
        if self.show == "feedback_for_me":
            if not self.open_only or self.procedure_id or self.start_date or self.end_date or self.search:
                raise ValueError("Open author feedback across all procedures without extra filters")
        elif not self.procedure_id:
            raise ValueError("Choose a procedure for the activity log")
        if self.start_date and self.end_date and self.start_date > self.end_date:
            raise ValueError("Start with the earlier date")
        return self


class ProcedureLogEntry(Model):
    procedure_id: LeanId | None = Field(default=None, exclude_if=_absent)
    procedure_title: LeanLabel | None = Field(default=None, exclude_if=_absent)
    record_id: LeanId
    revision: Revision
    action: Literal["read", "run", "feedback"]
    language: Language
    job: LeanLabel | None
    operation: Identity | None
    operation_id: OperationId | None = Field(default=None, exclude_if=lambda value: value is None)
    serial: LeanLabel | None
    step: StepNumber | None
    note: LeanText | None
    answers: tuple[ProcedureAnswer, ...]
    failed: tuple[StepNumber, ...]
    actor: str
    actor_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    recorded_at: str
    resolution: LeanText | None
    resolved_by: str | None
    resolved_by_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    resolved_at: str | None
    operator_name: LeanLabel | None = Field(default=None, exclude_if=_absent)
    quantity: int | None = Field(default=None, exclude_if=_absent)
    started_at: str | None = Field(default=None, exclude_if=_absent)
    stopped: bool = Field(default=False, exclude_if=_empty)
    critical_failed: tuple[StepNumber, ...] = Field(default=(), exclude_if=_empty)
    assignee: SopPerson | None = Field(default=None, exclude_if=_absent)
    assignment_version: Cursor | None = Field(default=None, exclude_if=_absent)


class ProcedureLog(LeanResponse):
    entries: tuple[ProcedureLogEntry, ...]
    next_offset: LeanOffset | None


class ResolveRecord(LeanBody):
    procedure_id: LeanId
    revision: Revision
    record_id: LeanId
    resolution: LeanText
