"""Typed Individual document routes; identity and enrollment remain with the service."""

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
from .individual_bom import IndividualBomView
from .individual_queries import IndividualPreparationQuery, IndividualSeparateRequest, ManualWorkOrder
from .individual_results import SkippedIndividual
from .individual_review import IndividualPreparationView
from .policy_values import Model, PartNumber
from .report_artifacts import ReportContentQuery, ReportOriginalUnavailable
from .report_jobs import ReportConflict
from .report_results import OriginalPDF, ResultIdentity, SourceFreshness
from .report_work import OPERATION_ERRORS, CalculateIndividualBom, GenerateIndividual, PrepareIndividual
from .store import StoreConflict
from .work_order_evidence import PacketNumber
from .work_order_overlap import BookOverlap
from .work_order_status import PacketInspection


class PrepareIndividualBody(IndividualPreparationQuery):
    expected_context: ServiceContext
    policy_revision: Revision


class CalculateIndividualBomBody(Model):
    expected_context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    business_date: date
    part_number: PartNumber


class GenerateIndividualBody(Model):
    expected_context: ServiceContext
    preparation_id: ResultIdentity
    separate_request: IndividualSeparateRequest | None = None
    accepted_warning_ids: Annotated[
        tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:(source|drawings)$")], ...], Field(max_length=2)
    ] = ()


class IndividualStatusQuery(Model):
    job_id: ResultIdentity
    compare_book_id: ResultIdentity | None = None
    packet_number: PacketNumber | None = None

    @model_validator(mode="after")
    def one_inspection(self):
        if self.compare_book_id is not None and self.packet_number is not None:
            raise ValueError("Select either a Book comparison or a generated sheet")
        return self


class IndividualContentQuery(ReportContentQuery):
    pass


class IndividualContentResponse(OriginalContentResponse):
    pass


class IndividualPacketPDFView(ManualWorkOrder):
    artifact: OriginalPDF
    has_drawing: bool


class IndividualPDFView(Model):
    preparation_id: ResultIdentity
    source: SourceFreshness
    artifact: OriginalPDF
    packets: Annotated[tuple[IndividualPacketPDFView, ...], Field(min_length=1, max_length=500)]
    skipped: Annotated[tuple[SkippedIndividual, ...], Field(max_length=500)]


class IndividualWorkResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    job_id: ResultIdentity
    operation: Literal["table", "prepare", "generate"]
    generation_id: Digest
    policy_revision: Revision
    business_date: date
    state: Literal["queued", "running", "completed", "failed", "uncertain", "cancelled"]
    state_revision: Revision
    # Keep Report's order: typing reuses equivalent nullable Literal unions.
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
            "table_failed",
            "table_limit",
            "generation_failed",
            "preparation_unavailable",
            "warnings_changed",
            "source_now_stale",
            "artifact_limit",
        ]
        | None
    )
    bom: IndividualBomView | None
    reviewed: IndividualPreparationView | None
    pdf: IndividualPDFView | None
    overlap: BookOverlap | None = None
    separate_request: IndividualSeparateRequest | None = None
    packet_status: PacketInspection | None = None

    @model_validator(mode="after")
    def matching_outcome(self):
        present = tuple(name for name in ("bom", "reviewed", "pdf") if getattr(self, name) is not None)
        expected = (
            ({"table": "bom", "prepare": "reviewed", "generate": "pdf"}[self.operation],)
            if self.state == "completed"
            else ()
        )
        if (
            present != expected
            or ((self.state in {"failed", "uncertain"}) != (self.error is not None))
            or (self.error is not None and self.error not in OPERATION_ERRORS[self.operation])
            or (self.reviewed is not None and self.reviewed.preparation_id != self.job_id)
            or (self.bom is not None and self.bom.bom_id != self.job_id)
            or (self.overlap is not None and self.reviewed is None)
            or (self.separate_request is not None and self.pdf is None)
            or (self.packet_status is not None and self.pdf is None)
        ):
            raise ValueError("Individual document outcome differs")
        return self


class IndividualConflictResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    reason: Literal["changed_command", "stale_basis", "preparation_unavailable"]


INDIVIDUAL_ROUTES = (
    ("/work-orders/bom", "calculateServiceWorkOrderBom", CalculateIndividualBomBody, IndividualWorkResponse),
    ("/work-orders/prepare", "prepareServiceWorkOrders", PrepareIndividualBody, IndividualWorkResponse),
    ("/work-orders/generate", "generateServiceWorkOrders", GenerateIndividualBody, IndividualWorkResponse),
    ("/work-orders/job-status", "readServiceWorkOrders", IndividualStatusQuery, IndividualWorkResponse),
    ("/work-orders/pdf-content", "readServiceWorkOrderPDF", IndividualContentQuery, IndividualContentResponse),
)


def _review(reports, actor, job_id):
    return IndividualPreparationView.model_validate_json(json.dumps(reports.individual_reviewed(actor, job_id)))


def execute_individual(reports, actor, context, request):
    if reports is None:
        raise StoreConflict("Individual document runtime is not enrolled")
    try:
        comparison_id = None
        packet_number = None
        if request.path == "/work-orders/pdf-content":
            value = reports.individual_content(actor, parse_body(request.body, IndividualContentQuery))
            response = IndividualContentResponse.model_validate_json(
                json.dumps(value | {"contract": CONTRACT, "context": context.model_dump()})
            )
            return 200, response.model_dump(mode="json")
        if request.path in {"/work-orders/bom", "/work-orders/prepare", "/work-orders/generate"}:
            model = {
                "/work-orders/bom": CalculateIndividualBomBody,
                "/work-orders/prepare": PrepareIndividualBody,
                "/work-orders/generate": GenerateIndividualBody,
            }[request.path]
            value = parse_body(request.body, model)
            if value.expected_context != context:
                raise ContextChanged
            command_id = UUID(request.command_id)
            if not command_id.int:
                raise Rejected("request_command")
            if isinstance(value, (CalculateIndividualBomBody, PrepareIndividualBody)):
                command_type = (
                    CalculateIndividualBom if isinstance(value, CalculateIndividualBomBody) else PrepareIndividual
                )
                command = command_type(
                    command_id=command_id,
                    policy_revision=int(value.policy_revision),
                    **value.model_dump(exclude={"expected_context", "policy_revision"}),
                )
            else:
                basis, digest, items = reports.individual_preparation_basis(actor, UUID(hex=value.preparation_id))
                separate = value.separate_request
                if separate is not None:
                    reviewed = _review(reports, actor, basis.job_id)
                    overlap = reports.book_overlap(actor, UUID(hex=separate.book_job_id), reviewed)
                    if not overlap.contains(separate.packet_number):
                        raise DocumentNotFound
                command = GenerateIndividual(
                    command_id=command_id,
                    generation_id=basis.generation_id,
                    policy_revision=basis.policy_revision,
                    business_date=basis.business_date,
                    preparation_id=basis.job_id,
                    preparation_result_sha256=digest,
                    items=items,
                    separate_request=separate,
                    accepted_warning_ids=value.accepted_warning_ids,
                )
            try:
                job = reports.admit(actor, command)
            except ReportConflict as error:
                return 409, IndividualConflictResponse(
                    contract=CONTRACT, context=context, reason=error.code
                ).model_dump(mode="json")
        else:
            query = parse_body(request.body, IndividualStatusQuery)
            job = reports.read(actor, UUID(hex=query.job_id), document_kind="individual")
            comparison_id = query.compare_book_id
            packet_number = query.packet_number
        bom, reviewed, pdf = None, None, None
        extra = {}
        if job.state == "completed":
            if job.operation == "table":
                retained = reports.result(actor, job.job_id)
                bom = IndividualBomView.model_validate_json(
                    json.dumps({name: retained[name] for name in IndividualBomView.model_fields})
                )
            elif job.operation == "prepare":
                reviewed = _review(reports, actor, job.job_id)
            else:
                retained, separate = reports.individual_original(actor, job.job_id)
                if separate is not None:
                    extra["separate_request"] = separate
                fields = {name: retained[name] for name in ("preparation_id", "source", "artifact", "skipped")}
                fields["packets"] = [
                    {name: row[name] for name in ("part_number", "qty", "artifact", "has_drawing")}
                    for row in retained["packets"]
                ]
                pdf = IndividualPDFView.model_validate_json(json.dumps(fields))
        if comparison_id is not None:
            if reviewed is None:
                raise DocumentNotFound
            extra["overlap"] = reports.book_overlap(actor, UUID(hex=comparison_id), reviewed)
        if packet_number is not None:
            if pdf is None:
                raise DocumentNotFound
            preparation = _review(reports, actor, UUID(hex=pdf.preparation_id))
            extra["packet_status"] = reports.inspect_packet(actor, job, pdf, preparation, packet_number)
        fields = asdict(job) | {
            "job_id": job.job_id.hex,
            "policy_revision": str(job.policy_revision),
            "state_revision": str(job.state_revision),
        }
        return 200, IndividualWorkResponse(
            contract=CONTRACT, context=context, bom=bom, reviewed=reviewed, pdf=pdf, **fields, **extra
        ).model_dump(mode="json", exclude={"overlap", "separate_request", "packet_status"} - extra.keys())
    except (KeyError, ReportOriginalUnavailable) as error:
        raise DocumentNotFound from error
