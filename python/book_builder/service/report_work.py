"""Closed Report commands and attempt identities, without SQL or process I/O."""

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, model_validator

from book_builder.contract_json import read_object
from book_builder.document_preparation import REPORT_SELECTION_ERRORS

from .book_queries import BookPreparationQuery
from .individual_queries import IndividualPreparationQuery, IndividualSeparateRequest, ManualWorkOrder
from .policy_values import Model, PartNumber
from .report_queries import ReportPreparationQuery, ReportScope

QUEUE_CAPACITY = 8
ATTEMPT_SECONDS = 120
MAX_RESULT_BYTES = 16 * 1024 * 1024
MAX_PDF_BYTES = 64 * 1024 * 1024
MAX_PDF_PAGES = 2000
Operation = Literal["table", "prepare", "generate"]
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]

COMMON_ERRORS = frozenset({"worker_lost", "deadline_exceeded", "invalid_result", "cleanup_unverified"})
PREPARATION_ERRORS = COMMON_ERRORS | {"preparation_failed", *REPORT_SELECTION_ERRORS}
TABLE_ERRORS = COMMON_ERRORS | {"table_failed", "table_limit", "no_units"}
GENERATION_ERRORS = COMMON_ERRORS | {
    "generation_failed",
    "preparation_unavailable",
    "warnings_changed",
    "source_now_stale",
    "artifact_limit",
}
ERRORS = PREPARATION_ERRORS | TABLE_ERRORS | GENERATION_ERRORS
OPERATION_ERRORS = {"table": TABLE_ERRORS, "prepare": PREPARATION_ERRORS, "generate": GENERATION_ERRORS}


class ReportBasis(Model):
    command_id: UUID
    generation_id: Digest
    policy_revision: Annotated[int, Field(ge=1, le=0x7FFFFFFFFFFFFFFF)]
    business_date: date


class CalculateReportTable(ReportScope, ReportBasis):
    """The existing visible table uses assembly membership without expansion."""


class PrepareReport(ReportPreparationQuery, ReportBasis):
    table_id: Digest


class PrepareIndividual(IndividualPreparationQuery):
    document_kind: Literal["individual"] = "individual"
    command_id: UUID


class CalculateIndividualBom(ReportBasis):
    document_kind: Literal["individual"] = "individual"
    part_number: PartNumber


class PrepareBook(BookPreparationQuery):
    document_kind: Literal["book"] = "book"
    command_id: UUID


class GenerateReport(ReportBasis):
    preparation_id: UUID
    preparation_result_sha256: Digest
    accepted_warning_ids: Annotated[
        tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:source$")], ...], Field(max_length=1)
    ] = ()


class GenerateIndividual(ReportBasis):
    """Generation uses the server-retained selection, never a new manual order."""

    document_kind: Literal["individual"] = "individual"
    preparation_id: UUID
    preparation_result_sha256: Digest
    items: Annotated[tuple[ManualWorkOrder, ...], Field(min_length=1, max_length=500)]
    separate_request: IndividualSeparateRequest | None = None
    accepted_warning_ids: Annotated[
        tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:(source|drawings)$")], ...], Field(max_length=2)
    ] = ()

    @model_validator(mode="after")
    def unique_roots(self):
        if len({item.part_number for item in self.items}) != len(self.items):
            raise ValueError("Individual generation roots must be unique")
        return self


class GenerateBook(ReportBasis):
    document_kind: Literal["book"] = "book"
    preparation_id: UUID
    preparation_result_sha256: Digest
    delivery_mode: Literal["pdf", "print"]
    accepted_warning_ids: Annotated[
        tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:(source|drawings)$")], ...], Field(max_length=2)
    ] = ()


ReportCommand = (
    CalculateReportTable
    | PrepareReport
    | GenerateReport
    | PrepareIndividual
    | GenerateIndividual
    | CalculateIndividualBom
    | PrepareBook
    | GenerateBook
)
GENERATE_COMMANDS = (GenerateReport, GenerateIndividual, GenerateBook)
CAPTURED_ORIGIN_COMMANDS = (GenerateIndividual, GenerateBook)
COMMANDS = {
    "report": {"table": CalculateReportTable, "prepare": PrepareReport, "generate": GenerateReport},
    "individual": {"table": CalculateIndividualBom, "prepare": PrepareIndividual, "generate": GenerateIndividual},
    "book": {"prepare": PrepareBook, "generate": GenerateBook},
}


def operation(command: ReportCommand) -> Operation:
    for name, model in COMMANDS.get(getattr(command, "document_kind", "report"), {}).items():
        if type(command) is model:
            return name
    raise ValueError("A closed typed Report command is required")


def decode_command(kind: Operation, payload: bytes) -> ReportCommand:
    value = read_object(payload)
    document_kind = value.get("document_kind", "report")
    if not isinstance(document_kind, str):
        raise ValueError("Unknown document kind")
    model = COMMANDS.get(document_kind, {}).get(kind)
    if model is None:
        raise ValueError("Unknown Report operation")
    command = model.model_validate_json(payload)
    if not command.command_id.int or (isinstance(command, GENERATE_COMMANDS) and not command.preparation_id.int):
        raise ValueError("Nonzero Report command and preparation identities are required")
    return command


@dataclass(frozen=True)
class ReportJob:
    job_id: UUID
    operation: Operation
    generation_id: str
    policy_revision: int
    business_date: date
    state: str
    state_revision: int
    error: str | None


@dataclass(frozen=True)
class ReportAttempt:
    instance_id: UUID
    job_id: UUID
    attempt_id: UUID
    boot_id: UUID
    deadline: datetime
    command: ReportCommand = field(repr=False)

    @property
    def operation(self) -> Operation:
        return operation(self.command)
