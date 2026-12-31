"""Closed wire values for Engineering Documents and Dynamic Forms."""

import re
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, StringConstraints, model_validator

from .api_contract import Cursor, Digest, Revision, ServiceContext
from .policy_values import Model

MAX_ORIGINAL = 8 * 1024 * 1024  # Historical originals and Skills evidence
MAX_DOCUMENT = 32 * 1024 * 1024
MAX_TRANSFER = (1 << 53) - 1  # Exact byte offsets across JavaScript and PostgreSQL
CHUNK_BYTES = 180 * 1024
PAGE_SIZE = 30
ControlledError = Literal[
    "stale_publication",
    "stale_document_type",
    "duplicate_label",
    "invalid_original",
    "upload_limit",
    "upload_changed",
    "scope_mismatch",
    "source_mismatch",
    "already_issued",
    "stale_response",
    "invalid_response",
    "exception_note_required",
    "withdrawn_form",
]
WORD_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
CertificateType = Literal["application/pdf", "image/png", "image/jpeg"]
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
VIDEO_TYPES = ("video/mp4", "video/webm", "video/quicktime")
TEXT_TYPES = ("text/plain", "text/csv", "text/tab-separated-values", "text/vtt", "application/x-subrip")
MediaType = (
    CertificateType
    | Literal[
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "video/mp4",
        "video/webm",
        "video/quicktime",
        "text/plain",
        "text/csv",
        "text/tab-separated-values",
        "text/vtt",
        "application/x-subrip",
    ]
)
TransferOffset = Annotated[int, Field(ge=0, lt=MAX_TRANSFER, multiple_of=CHUNK_BYTES)]
Kind = Literal["drawing", "sop", "checklist", "form"]
System = Literal["documents", "forms"]
Stage = Literal["draft", "complete", "correct"]
Origin = Literal["Engineering", "SharePoint", "Vault", "Supplier", "Other"]


class ControlledConflict(ValueError):
    """A stable, operator-actionable conflict. Never include submitted values."""


def _plain(value):
    if any(ord(c) < 32 and c != "\n" for c in value) or re.search(
        r"\\|://|(?:^|\s)(?:file:|data:|javascript:|mailto:|https?:|(?:[a-z]:|\.\.?)?/\S|www\.|bearer\s+)|"
        r"(?:password|access_token|api_key|client_secret|authorization|sharedaccesssignature)\s*[=:]",
        value,
        re.IGNORECASE,
    ):
        raise ValueError("Use plain text with no paths, links or credentials")
    return value


def _single_line(value):
    if "\n" in _plain(value):
        raise ValueError("Use a single line")
    return value


def _identifier(value):
    if not UUID(value).int or str(UUID(value)) != value:
        raise ValueError("Expected a canonical identity")
    return value


def _date(value):
    if date.fromisoformat(value).isoformat() != value:
        raise ValueError("Use a calendar date")
    return value


Identifier = Annotated[str, AfterValidator(_identifier), Field(json_schema_extra={"format": "uuid"})]
Code = Annotated[
    str, StringConstraints(strip_whitespace=True, to_upper=True, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$")
]
Label = Annotated[Code, Field(max_length=20)]
Short = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), AfterValidator(_single_line)
]
ReleasedReference = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256), AfterValidator(_single_line)
]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000), AfterValidator(_plain)]
Reason = Annotated[Note, Field(min_length=1)]
Key = Annotated[str, Field(pattern=r"^[a-zA-Z][a-zA-Z0-9_]{0,39}$")]
Number = Annotated[str, Field(pattern=r"^-?[0-9]{1,15}(\.[0-9]{1,8})?$")]


class ControlledScope(Model):
    part: ReleasedReference | None = None
    job: Short | None = None
    serial: ReleasedReference | None = None
    operation: Short | None = None
    order_number: ReleasedReference | None = None
    model: Short | None = None
    bom_revision: ReleasedReference | None = None
    occurrence: (
        Annotated[
            str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500), AfterValidator(_single_line)
        ]
        | None
    ) = None

    def keys_only(self):
        # Preserve exact occurrence identities. Similar part or line names are not matches.
        return self.model_dump(exclude_none=True)

    def operation_identity(self):
        # My Work adds descriptive part, order and design data to an issued
        # job/serial/operation. Never infer a missing identity or placement.
        if not (self.job and self.serial and self.operation):
            return None
        identity = {"job": self.job, "serial": self.serial, "operation": self.operation}
        if self.occurrence:
            identity["occurrence"] = self.occurrence
        return identity

    def require_target(self, system):
        if system == "forms" and not (self.job and self.operation and self.serial):
            raise ControlledConflict("scope_mismatch")
        if not (self.part or self.job or self.serial):
            raise ControlledConflict("scope_mismatch")
        if self.occurrence and not (self.part and self.bom_revision and self.operation):
            raise ControlledConflict("scope_mismatch")


class ControlledField(Model):
    key: Key
    label: Short
    kind: Literal["text", "measurement", "integer", "date", "choice", "pass_fail", "signoff"]
    required: bool
    unit: Annotated[Short, Field(max_length=30)] | None = None
    minimum: Number | None = None
    maximum: Number | None = None
    choices: Annotated[tuple[Short, ...], Field(max_length=20)] = ()
    hint: Short | None = None

    @model_validator(mode="after")
    def valid_options(self):
        if self.kind == "choice":
            if len({c.casefold() for c in self.choices}) != len(self.choices) or len(self.choices) < 2:
                raise ValueError("Provide at least two distinct choices")
        elif self.choices:
            raise ValueError("Only a choice field has options")
        if self.kind == "measurement" and not self.unit:
            raise ValueError("Measurements need a unit")
        if self.kind not in ("measurement", "integer") and (self.unit or self.minimum or self.maximum):
            raise ValueError("Only numbers have units or limits")
        if self.kind == "integer" and any(v and "." in v for v in (self.minimum, self.maximum)):
            raise ValueError("Use integer bounds")
        if self.minimum and self.maximum and Decimal(self.minimum) > Decimal(self.maximum):
            raise ValueError("Reversed limits")
        return self

    def exception(self, value):
        """Check type before interpreting a value. Preserve exact decimal text including trailing zeros."""
        if self.kind == "signoff":
            if value is not True:
                raise ControlledConflict("invalid_response")
            return False
        if not isinstance(value, str) or not value:
            raise ControlledConflict("invalid_response")
        if self.kind in ("measurement", "integer"):
            if not re.fullmatch(r"-?[0-9]{1,15}(\.[0-9]{1,8})?", value) or (self.kind == "integer" and "." in value):
                raise ControlledConflict("invalid_response")
            return (self.minimum is not None and Decimal(value) < Decimal(self.minimum)) or (
                self.maximum is not None and Decimal(value) > Decimal(self.maximum)
            )
        if self.kind == "date":
            try:
                _date(value)
            except ValueError as error:
                raise ControlledConflict("invalid_response") from error
        if self.kind == "choice" and value not in self.choices:
            raise ControlledConflict("invalid_response")
        if self.kind == "pass_fail":
            if value not in ("Pass", "Fail"):
                raise ControlledConflict("invalid_response")
            return value == "Fail"
        return False


Fields = Annotated[tuple[ControlledField, ...], Field(max_length=60)]


class ControlledAnswer(Model):
    key: Key
    value: Reason | bool


Answers = Annotated[tuple[ControlledAnswer, ...], Field(max_length=60)]


class ControlledRequest(Model):
    expected_context: ServiceContext


def _category(value):
    if "/" in value or "," in value:
        raise ValueError("Use one folder or tag name")
    return value


Folder = Annotated[Short, Field(max_length=60), AfterValidator(_category)]
Tag = Annotated[Short, Field(max_length=36), AfterValidator(_category)]
ReviewDate = Annotated[str, AfterValidator(_date)]


DocumentTypeId = Literal["drawing", "sop", "checklist"] | Identifier


class DocumentType(Model):
    """An immutable ID and file policy with the label as it was at approval."""

    id: DocumentTypeId
    name: Annotated[Short, Field(max_length=60)]
    kind: Literal["drawing", "sop", "checklist"]


class ControlledOrganization(Model):
    """Revision metadata only. A folder or tag cannot grant or remove system access."""

    document_type: DocumentType | None = Field(default=None, exclude_if=lambda value: value is None)
    folder: Folder | None = None
    tags: Annotated[tuple[Tag, ...], Field(max_length=12)] = ()
    review_on: ReviewDate | None = None

    @model_validator(mode="after")
    def distinct_tags(self):
        if len({tag.casefold() for tag in self.tags}) != len(self.tags):
            raise ValueError("Use distinct tags")
        return self


class ControlledQuery(ControlledRequest):
    view: Literal["catalog", "history", "links"] = "catalog"
    code: Code | None = None
    search: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120), AfterValidator(_single_line)] = ""
    scope: ControlledScope = ControlledScope()
    kind: Kind | None = None
    type_id: DocumentTypeId | None = None
    media_types: Annotated[tuple[MediaType, ...], Field(max_length=16)] = ()
    folder_search: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=60), AfterValidator(_single_line)
    ] = ""
    status: Literal["all", "review", "open", "finished", "exception"] = "all"
    offset: Annotated[int, Field(ge=0, le=2147483647)] = 0
    include_summary: bool = False
    for_export: bool = False
    all_revisions: bool = False
    state: Literal["current", "superseded", "withdrawn", "due"] | None = None
    stage: Literal["issued", "draft", "complete", "correct"] | None = None
    revision: Revision | None = None
    source: Origin | None = None
    folder: Folder | Literal[""] | None = Field(default=None, description="An empty string selects unfiled records.")
    tag: Tag | None = None
    after: ReviewDate | None = Field(default=None, description="First UTC activity date, inclusive.")
    before: ReviewDate | None = Field(default=None, description="Last UTC activity date, inclusive.")
    order: Literal["recent", "oldest", "number", "title", "review"] = "recent"

    @model_validator(mode="after")
    def valid_view(self):
        if (self.view == "history" and not self.code) or (self.view != "links" and self.status != "all"):
            raise ValueError("Invalid library query")
        if self.all_revisions and self.view != "catalog":
            raise ValueError("Only the catalog can include all revisions")
        if (self.stage or self.revision) and self.view != "links":
            raise ValueError("Select work records to filter by issue")
        if self.revision and not self.code:
            raise ValueError("Select the document number with its revision")
        if self.status != "all" and self.state:
            raise ValueError("Choose one work or publication status")
        if self.after and self.before and self.after > self.before:
            raise ValueError("Use a date range in order")
        return self


class ControlledSelection(ControlledRequest):
    for_export: bool = False
    code: Code | None = None
    revision: Revision | None = None
    link_id: Identifier | None = None
    version: Revision | None = None

    @model_validator(mode="after")
    def exact_selection(self):
        if self.link_id:
            if self.code or self.revision:
                raise ValueError("Use the issued reference alone")
        elif not self.code or self.version:
            raise ValueError("Select one document or issue")
        return self


class ControlledFile(Model):
    sha256: Digest
    byte_length: Annotated[int, Field(ge=1, le=MAX_TRANSFER)]
    media_type: MediaType

    @model_validator(mode="after")
    def bounded_parser(self):
        if self.media_type == WORD_MIME and self.byte_length > MAX_ORIGINAL:
            raise ValueError("The manual exceeds the Word import limit")
        if self.media_type not in VIDEO_TYPES and self.byte_length > MAX_DOCUMENT:
            raise ValueError("The document exceeds the decoder limit")
        return self

    @property
    def streamed(self):
        return self.byte_length > MAX_ORIGINAL or self.media_type in (*VIDEO_TYPES, *TEXT_TYPES, XLSX_MIME)


class CertificateFile(ControlledFile):
    """Evidence uses only the original image and PDF formats."""

    byte_length: Annotated[int, Field(ge=1, le=MAX_ORIGINAL)]
    media_type: CertificateType


class ControlledUpload(ControlledRequest):
    upload_id: Identifier
    file: ControlledFile
    offset: TransferOffset
    data_base64: Annotated[str, Field(min_length=4, max_length=CHUNK_BYTES * 4 // 3)]


class ControlledApproval(ControlledRequest):
    code: Code
    expected_revision: Cursor
    label: Label
    title: Short
    scope: ControlledScope
    instructions: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000), AfterValidator(_plain)] = ""
    reason: Reason
    confirmed: bool
    # Omitting the field preserves the exact command fingerprint of earlier clients.
    organization: ControlledOrganization | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def valid_approval(self):
        if not self.confirmed:
            raise ValueError("Confirm approval")
        if self.scope.occurrence:
            self.scope.require_target("documents")
        return self


VERSIONED_SOURCES = ("SharePoint", "Vault")


class ControlledDocumentApproval(ControlledApproval):
    reason: Note = ""
    kind: Literal["drawing", "sop", "checklist"]
    source: Origin
    reference: Short | None = Field(default=None, description="Internal source ID, required for SharePoint and Vault.")
    source_version: Short | None = Field(
        default=None, description="Permitted source version, required for SharePoint and Vault."
    )
    upload_id: Identifier | None = None
    reuse_revision: Revision | None = None
    sha256: Digest

    @model_validator(mode="after")
    def exact_file(self):
        if bool(self.upload_id) == bool(self.reuse_revision):
            raise ValueError("Choose one managed file or upload")
        if self.source in VERSIONED_SOURCES and not (self.reference and self.source_version):
            raise ValueError("Provide both the source reference and the source version")
        return self


class ControlledFormApproval(ControlledApproval):
    fields: Annotated[Fields, Field(min_length=1)]

    @model_validator(mode="after")
    def unique_fields(self):
        if self.organization and self.organization.document_type:
            raise ValueError("Only documents have configurable types")
        for items in ([field.key for field in self.fields], [field.label for field in self.fields]):
            if len({item.casefold() for item in items}) != len(items):
                raise ValueError("Each field needs a distinct name")
        return self


class ControlledVersion(ControlledRequest):
    code: Code
    revision: Revision


class ControlledWithdrawal(ControlledVersion):
    reason: Reason


class ControlledPin(ControlledVersion):
    scope: ControlledScope
    note: Note = ""


class ControlledContentQuery(ControlledVersion):
    sha256: Digest
    offset: TransferOffset | None = None


class ControlledSubmission(ControlledRequest):
    link_id: Identifier
    expected_version: Cursor
    stage: Stage
    answers: Answers
    signed: bool
    note: Note = ""
    reason: Note = ""

    @model_validator(mode="after")
    def valid_stage(self):
        if len({answer.key for answer in self.answers}) != len(self.answers):
            raise ValueError("Duplicate answer")
        if (self.stage == "correct") != bool(self.reason) or self.signed != (self.stage != "draft"):
            raise ValueError("Completed responses require signoff and corrections require a reason")
        return self

    def validate_transition(self, version: int, stage: Stage | None, *, withdrawn: bool):
        finished = stage in ("complete", "correct")
        if version != int(self.expected_version) or finished != (self.stage == "correct"):
            raise ControlledConflict("stale_response")
        if withdrawn and not finished:
            raise ControlledConflict("withdrawn_form")

    def validate_answers(self, fields):
        answers = {answer.key: answer.value for answer in self.answers}
        exceptions = []
        for field in fields:
            if field.key not in answers:
                if field.required and self.signed:
                    raise ControlledConflict("invalid_response")
                continue
            if field.kind == "signoff" and not self.signed:
                raise ControlledConflict("invalid_response")
            if field.exception(answers.pop(field.key)):
                exceptions.append(field.key)
        if answers:
            raise ControlledConflict("invalid_response")
        if self.signed and exceptions and not self.note:
            raise ControlledConflict("exception_note_required")
        return exceptions


class ControlledEnvelope(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext


class ControlledActor(Model):
    sid: str
    name: str | None
    at: str


class ControlledPublication(Model):
    code: Code
    revision: Revision
    label: Label
    title: Short
    kind: Kind
    document_type: DocumentType | None = Field(default=None, exclude_if=lambda value: value is None)
    scope: ControlledScope
    reason: Note
    approved: ControlledActor
    withdrawn: ControlledActor | None
    withdrawal_reason: Reason | None
    latest_revision: Revision
    latest_label: Label
    status: Literal["current", "superseded", "withdrawn"]


class ControlledDefinition(Model):
    instructions: str
    fields: Fields
    file: ControlledFile | None
    pages: int | None
    source: Origin | None
    reference: Short | None
    # Older approvals can lack a recorded source version. Never infer it from
    # the Companion label or apply today's approval rules to historical reads.
    source_version: Short | None = None
    organization: ControlledOrganization | None = Field(default=None, exclude_if=lambda value: value is None)


class ControlledLink(Model):
    link_id: Identifier
    scope: ControlledScope
    note: Note
    issued: ControlledActor
    version: Cursor
    stage: Stage | None
    updated: ControlledActor | None
    exceptions: tuple[Key, ...]


class ControlledEntry(Model):
    version: Revision
    stage: Stage
    answers: Answers
    exceptions: tuple[Key, ...]
    note: Note
    reason: Note
    recorded: ControlledActor


class ControlledCard(Model):
    organization: ControlledOrganization | None
    review_due: bool
    work_count: int
    file: ControlledFile | None
    pages: int | None
    source: Origin | None
    reference: Short | None
    source_version: Short | None
    field_count: int
    field_labels: tuple[Short, ...]


class ControlledSummary(Model):
    next_code: Code | None = Field(default=None, exclude_if=lambda value: value is None)
    folder_browse: bool = True
    allow_blank_reason: bool = False
    media_uploads: bool = False
    total: int
    counts: dict[str, int]
    folders: tuple[Folder, ...]
    tags: tuple[Tag, ...]
    more_folders: bool
    more_tags: bool
    snapshot: str


class ControlledItem(Model):
    publication: ControlledPublication
    link: ControlledLink | None
    card: ControlledCard | None = Field(default=None, exclude_if=lambda value: value is None)


class ControlledPage(ControlledEnvelope):
    items: tuple[ControlledItem, ...]
    next_offset: int | None
    summary: ControlledSummary | None = Field(default=None, exclude_if=lambda value: value is None)


class ControlledDetail(ControlledEnvelope, ControlledItem):
    definition: ControlledDefinition
    entry: ControlledEntry | None


class ControlledContent(ControlledEnvelope):
    offset: TransferOffset | None = Field(default=None, exclude_if=lambda value: value is None)
    file: ControlledFile
    code: Code
    revision: Revision
    data_base64: str


class ControlledUploadReceipt(ControlledEnvelope):
    upload_id: Identifier
    received: int
    resume_at: int | None = Field(default=None, exclude_if=lambda value: value is None)


class ControlledReceipt(ControlledEnvelope):
    code: Code
    revision: Revision
    link_id: Identifier | None = None
    version: Cursor | None = None


CONTROLLED_ROUTES = (
    ("/documents/list", "listControlledDocuments", ControlledQuery, ControlledPage),
    ("/documents/detail", "readControlledDocument", ControlledSelection, ControlledDetail),
    ("/documents/content", "readControlledContent", ControlledContentQuery, ControlledContent),
    ("/documents/upload", "uploadControlledChunk", ControlledUpload, ControlledUploadReceipt),
    ("/documents/approve", "approveControlledDocument", ControlledDocumentApproval, ControlledReceipt),
    ("/documents/withdraw", "withdrawControlledDocument", ControlledWithdrawal, ControlledReceipt),
    ("/documents/pin", "pinControlledDocument", ControlledPin, ControlledReceipt),
    ("/forms/list", "listDynamicForms", ControlledQuery, ControlledPage),
    ("/forms/detail", "readDynamicForm", ControlledSelection, ControlledDetail),
    ("/forms/approve", "approveDynamicForm", ControlledFormApproval, ControlledReceipt),
    ("/forms/withdraw", "withdrawDynamicForm", ControlledWithdrawal, ControlledReceipt),
    ("/forms/issue", "issueDynamicForm", ControlledPin, ControlledReceipt),
    ("/forms/respond", "recordDynamicForm", ControlledSubmission, ControlledReceipt),
)
