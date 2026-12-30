"""Authenticated Production Book work and verified original downloads."""

import json
from dataclasses import asdict
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, model_validator

from book_builder.bridge_assertions import Rejected

from .admission import CONTRACT
from .api_contract import (
    ContextChanged,
    Digest,
    DocumentNotFound,
    OriginalContentResponse,
    Revision,
    ServiceContext,
    parse_body,
)
from .book_comparison import BookChanges
from .book_components import BookComponentPage, BookComponentQuery
from .book_inspection import BookForces, BookInspectionQuery, BookUnits
from .book_queries import BookPreparationQuery
from .book_results import MAX_PRINT_GROUPS, BookReview, BookSectionPageCounts
from .individual_api import IndividualConflictResponse
from .library_selection import LibrarySelection
from .policy_values import Identity, Model, PartNumber
from .report_artifacts import ReportContentQuery, ReportOriginalUnavailable
from .report_jobs import ReportConflict
from .report_results import OriginalPDF, ReportPlanning, ResultIdentity, SourceFreshness
from .report_work import MAX_PDF_PAGES, OPERATION_ERRORS, GenerateBook, PrepareBook
from .store import StoreConflict


class PrepareBookBody(BookPreparationQuery):
    expected_context: ServiceContext
    policy_revision: Revision
    check_current_library: Literal[True] | None = None


class GenerateBookBody(Model):
    expected_context: ServiceContext
    preparation_id: ResultIdentity
    delivery_mode: Literal["pdf", "print"]
    accepted_warning_ids: Annotated[
        tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:(source|drawings)$")], ...], Field(max_length=2)
    ] = ()


class BookStatusQuery(Model):
    job_id: ResultIdentity
    components: BookComponentQuery | None = None
    inspection: BookInspectionQuery | None = Field(default=None, exclude_if=lambda value: value is None)
    wait_ms: Annotated[int, Field(strict=True, ge=0, le=750)] = 0
    wait_for: Literal["components", "completion"] | None = None

    @model_validator(mode="after")
    def component_selection(self):
        if self.inspection is not None and (self.components is not None or self.wait_ms or self.wait_for):
            raise ValueError("Inspect completed Book decisions separately from component browsing")
        if self.wait_for is not None and self.components is None:
            raise ValueError("A Book page is required for in-progress browsing")
        return self


class BookPrintClaim(Model):
    expected_context: ServiceContext
    job_id: ResultIdentity
    artifact_id: ResultIdentity
    sha256: Digest
    device_id: UUID


class BookPrintClaimResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    job_id: ResultIdentity
    device_id: UUID
    group_id: UUID


class BookPrintClaimConflict(Model):
    error: Literal["already_claimed"] = "already_claimed"


class BookPreparationView(BookReview):
    root_parts: Annotated[tuple[PartNumber, ...], Field(min_length=1, max_length=10000)]
    library: LibrarySelection | None = None
    planning: ReportPlanning
    components: BookComponentPage | None = None
    inspection: BookUnits | BookForces | BookChanges | None = Field(default=None, exclude_if=lambda value: value is None)


class BookOriginalView(Model):
    artifact: OriginalPDF
    section_names: Annotated[tuple[Identity, ...], Field(min_length=1, max_length=MAX_PDF_PAGES)]
    staple: bool


class BookDeliveryView(Model):
    preparation_id: ResultIdentity
    source: SourceFreshness
    delivery_mode: Literal["pdf", "print"]
    originals: Annotated[tuple[BookOriginalView, ...], Field(min_length=1, max_length=MAX_PRINT_GROUPS)]


class BookWorkResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    job_id: ResultIdentity
    operation: Literal["prepare", "generate"]
    generation_id: Digest
    policy_revision: Revision
    business_date: date
    state: Literal["queued", "running", "completed", "failed", "uncertain", "cancelled"]
    state_revision: Revision
    error: (
        Literal[
            "worker_lost",
            "deadline_exceeded",
            "invalid_result",
            "cleanup_unverified",
            "preparation_failed",
            "no_units",
            "stale_table",
            "invalid_rows",
            "generation_failed",
            "preparation_unavailable",
            "warnings_changed",
            "source_now_stale",
            "artifact_limit",
        ]
        | None
    )
    reviewed: BookPreparationView | None
    delivery: BookDeliveryView | None
    planned_components: BookComponentPage | None = None
    # Keep the native print client's closed delivery and original shapes unchanged.
    section_page_counts: BookSectionPageCounts | None = None

    @model_validator(mode="after")
    def matching_outcome(self):
        reviewed = self.state == "completed" and self.operation == "prepare"
        delivered = self.state == "completed" and self.operation == "generate"
        failed = self.state in {"failed", "uncertain"}
        if (
            reviewed != (self.reviewed is not None)
            or delivered != (self.delivery is not None)
            or failed != (self.error is not None)
            or (failed and self.error not in OPERATION_ERRORS[self.operation])
            or (reviewed and self.reviewed.preparation_id != self.job_id)
            or (self.planned_components is not None and (self.state != "running" or self.operation != "prepare"))
        ):
            raise ValueError("Book work outcome differs")
        return self


BOOK_ROUTES = (
    ("/books/prepare", "prepareServiceBook", PrepareBookBody, BookWorkResponse),
    ("/books/generate", "generateServiceBook", GenerateBookBody, BookWorkResponse),
    ("/books/job-status", "readServiceBook", BookStatusQuery, BookWorkResponse),
    ("/books/pdf-content", "readServiceBookPDF", ReportContentQuery, OriginalContentResponse),
    ("/books/print-claim", "claimServiceBookPrint", BookPrintClaim, BookPrintClaimResponse),
)


def _view(reports, actor, job, components=None):
    if job.operation == "prepare":
        return BookPreparationView.model_validate_json(reports.book_review(actor, job.job_id, components)), None, None
    retained = reports.result(actor, job.job_id)
    delivery = BookDeliveryView.model_validate_json(
        json.dumps(
            {name: retained[name] for name in ("preparation_id", "source", "delivery_mode")}
            | {
                "originals": [
                    {name: row[name] for name in ("artifact", "section_names", "staple")}
                    for row in retained["originals"]
                ]
            }
        )
    )
    counts = retained.get("section_page_counts")
    return None, delivery, tuple(counts) if counts is not None else None


def execute_book(reports, actor, context, request):
    if reports is None:
        raise StoreConflict("Book document runtime is not enrolled")
    components = None
    planned = None
    try:
        if request.path == "/books/print-claim":
            value = parse_body(request.body, BookPrintClaim)
            if value.expected_context != context:
                raise ContextChanged
            group_id = UUID(request.command_id)
            if not group_id.int or not value.device_id.int:
                raise Rejected("request_command")
            try:
                reports.claim_book_print(actor, value, group_id)
            except StoreConflict:
                return 409, BookPrintClaimConflict().model_dump(mode="json")
            return 200, BookPrintClaimResponse(
                contract=CONTRACT, context=context, job_id=value.job_id, device_id=value.device_id, group_id=group_id
            ).model_dump(mode="json")
        if request.path == "/books/pdf-content":
            value = reports.book_content(actor, parse_body(request.body, ReportContentQuery))
            response = OriginalContentResponse.model_validate_json(
                json.dumps(value | {"contract": CONTRACT, "context": context.model_dump()})
            )
            return 200, response.model_dump(mode="json")
        if request.path == "/books/job-status":
            query = parse_body(request.body, BookStatusQuery)
            job_id = UUID(hex=query.job_id)
            job = (
                reports.wait_for_book(actor, job_id, query.wait_ms, until_components=query.wait_for == "components")
                if query.wait_ms
                else reports.read(actor, job_id, document_kind="book")
            )
            components = query.inspection or query.components
            if query.wait_for is not None and job.operation == "prepare" and job.state == "running":
                planned = reports.planned_book_components(actor, job_id, components)
                if planned is None:
                    # Completion may have committed while the page was being read.
                    job = reports.read(actor, job_id, document_kind="book")
        else:
            model = PrepareBookBody if request.path == "/books/prepare" else GenerateBookBody
            value = parse_body(request.body, model)
            if value.expected_context != context:
                raise ContextChanged
            command_id = UUID(request.command_id)
            if not command_id.int:
                raise Rejected("request_command")
            if isinstance(value, PrepareBookBody):
                command = PrepareBook(
                    command_id=command_id,
                    policy_revision=int(value.policy_revision),
                    **value.model_dump(exclude={"expected_context", "policy_revision", "check_current_library"}),
                )
            else:
                basis, digest = reports.book_preparation_basis(actor, UUID(hex=value.preparation_id))
                command = GenerateBook(
                    command_id=command_id,
                    generation_id=basis.generation_id,
                    policy_revision=basis.policy_revision,
                    business_date=basis.business_date,
                    preparation_id=basis.job_id,
                    preparation_result_sha256=digest,
                    accepted_warning_ids=value.accepted_warning_ids,
                    delivery_mode=value.delivery_mode,
                )
            try:
                if isinstance(value, PrepareBookBody) and value.check_current_library:
                    job = reports.admit(actor, command, check_current_library=True)
                else:
                    job = reports.admit(actor, command)
            except ReportConflict as error:
                return 409, IndividualConflictResponse(
                    contract=CONTRACT, context=context, reason=error.code
                ).model_dump(mode="json")
        reviewed, delivery, counts = (
            _view(reports, actor, job, components) if job.state == "completed" else (None, None, None)
        )
        fields = asdict(job) | {
            "job_id": job.job_id.hex,
            "policy_revision": str(job.policy_revision),
            "state_revision": str(job.state_revision),
        }
        response = BookWorkResponse(
            contract=CONTRACT,
            context=context,
            reviewed=reviewed,
            delivery=delivery,
            planned_components=planned,
            section_page_counts=counts,
            **fields,
        ).model_dump(mode="json")
        if counts is None:
            del response["section_page_counts"]
        if planned is None:
            del response["planned_components"]
        if reviewed is not None and not isinstance(components, BookComponentQuery):
            del response["reviewed"]["components"]
        return 200, response
    except (KeyError, ReportOriginalUnavailable) as error:
        raise DocumentNotFound from error
