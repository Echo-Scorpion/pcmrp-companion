"""Typed retained Report results; public adapters select only their view fields."""

import base64
import json
from datetime import date
from hashlib import sha256
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, JsonValue, model_validator

from book_builder.contract_json import read_object
from book_builder.document_preparation import report_content_request, report_table_id

from .policy_values import Identity, Model, PartNumber
from .report_allocation import ReportExplanation
from .report_queries import ReportPreparationQuery, ReportScope
from .report_work import (
    MAX_PDF_BYTES,
    MAX_PDF_PAGES,
    MAX_RESULT_BYTES,
    CalculateIndividualBom,
    CalculateReportTable,
    Digest,
    GenerateBook,
    GenerateIndividual,
    GenerateReport,
    PrepareBook,
    PrepareIndividual,
    PrepareReport,
)

MAX_PREPARATION = 8 * 1024 * 1024


def _nonzero(value):
    if not UUID(hex=value).int:
        raise ValueError("Nonzero Report result identity required")
    return value


ResultIdentity = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$"), AfterValidator(_nonzero)]


class SourceFreshness(Model):
    last_load: Annotated[str, Field(max_length=64)] | None
    is_stale: bool
    offline: bool


class ReportReview(Model):
    preparation_id: ResultIdentity
    source: SourceFreshness
    warning_ids: Annotated[tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:source$")], ...], Field(max_length=1)]
    missing_drawings: tuple[()]
    drawing_problems: tuple[()]

    @model_validator(mode="after")
    def warnings_match(self):
        expected = (self.preparation_id + ":source",) if self.source.is_stale or self.source.offline else ()
        if self.warning_ids != expected:
            raise ValueError("Report warning identity differs")
        return self


class ReportPlanning(Model):
    mode: Literal["canonical"]
    authoritative_path: Literal["canonical"]
    writes_permitted: Literal[False]
    snapshot_id: Annotated[str, Field(min_length=1, max_length=256)]
    as_of_date: date
    policy_version: Annotated[str, Field(min_length=1, max_length=256)]
    freshness: SourceFreshness


class ReportTableRow(Model):
    part_number: PartNumber
    description: Annotated[str, Field(max_length=4096)]
    ticket_type: Identity
    qty_required: float
    on_hand: float
    net_needed: float
    lead_days: Annotated[float, Field(ge=0)]
    lead_source: Literal["override", "pcmrp", "type_default", "global_default"]


class ReportTableView(Model):
    table_id: Digest
    aerial_parts: Annotated[tuple[PartNumber, ...], Field(min_length=1, max_length=10000)]
    items: Annotated[tuple[ReportTableRow, ...], Field(max_length=10000)]
    planning: ReportPlanning

    @model_validator(mode="after")
    def unique_membership(self):
        if len({item.part_number for item in self.items}) != len(self.items):
            raise ValueError("Report table membership must be unique")
        return self


class TableResult(Model):
    schema_name: Literal["managed-report-table-1"] = Field(alias="schema")
    view: ReportTableView
    explanations: Annotated[dict[PartNumber, ReportExplanation], Field(max_length=10000)] = Field(default_factory=dict)


class ReportSnapshot(Model):
    """Public comparison metadata and visible rows. A table already carries its rows."""

    table_id: Digest
    scope: ReportScope
    root_parts: Annotated[tuple[PartNumber, ...], Field(min_length=1, max_length=10000)]
    filter_types: Annotated[tuple[Identity, ...], Field(max_length=500)]
    filter_needs_only: bool
    filter_search: Annotated[str, Field(max_length=4096)] | None
    items: Annotated[tuple[ReportTableRow, ...], Field(max_length=10000)] | None


def report_snapshot(command, result):
    """Project only the reviewed membership. Never reopen a source or expose the managed envelope."""
    scope = ReportScope(aerials=command.aerials, sales_order=command.sales_order, unit_types=command.unit_types)
    if isinstance(command, CalculateReportTable):
        view = result["view"]
        return ReportSnapshot(
            table_id=view["table_id"],
            scope=scope,
            root_parts=tuple(view["aerial_parts"]),
            filter_types=(),
            filter_needs_only=False,
            filter_search="",
            items=None,
        )
    if not isinstance(command, PrepareReport):
        raise KeyError("Report capture unavailable")
    captured = read_object(base64.b64decode(result["resource"]["data_base64"], validate=True))
    return ReportSnapshot(
        table_id=command.table_id,
        scope=scope,
        root_parts=tuple(captured["aerial_parts"]),
        filter_types=command.filter_types,
        filter_needs_only=command.filter_needs_only,
        filter_search=command.filter_search,
        items=tuple(ReportTableRow.model_validate(row) for row in captured["items"]),
    )


class RetainedReportRequest(ReportPreparationQuery):
    output_path: Literal[""]


class RetainedReportPreparation(Model):
    version: Literal[1]
    kind: Literal["production_orders_report"]
    request: RetainedReportRequest
    view: ReportReview
    output_dir: Annotated[str, Field(min_length=1, max_length=4096)]
    aerial_parts: Annotated[tuple[PartNumber, ...], Field(min_length=1, max_length=10000)]
    items: Annotated[tuple[ReportTableRow, ...], Field(max_length=10000)]
    planning: ReportPlanning
    source_selections: Annotated[
        tuple[dict[Annotated[str, Field(max_length=256)], JsonValue], ...], Field(max_length=100000)
    ]

    @model_validator(mode="after")
    def captured_view_matches(self):
        if self.view.source != self.planning.freshness:
            raise ValueError("Retained Report freshness differs")
        if len({item.part_number for item in self.items}) != len(self.items):
            raise ValueError("Retained Report membership differs")
        return self


class OriginalPDF(Model):
    version: Literal[1]
    artifact_id: ResultIdentity
    sha256: Digest
    byte_length: Annotated[int, Field(ge=1, le=MAX_PDF_BYTES)]
    page_count: Annotated[int, Field(ge=1, le=MAX_PDF_PAGES)]
    page_sizes: Annotated[
        tuple[tuple[Annotated[float, Field(gt=0)], Annotated[float, Field(gt=0)]], ...],
        Field(min_length=1, max_length=MAX_PDF_PAGES),
    ]

    @model_validator(mode="after")
    def pages_match(self):
        if self.page_count != len(self.page_sizes):
            raise ValueError("Report page metadata differs")
        return self


class GenerationResult(Model):
    schema_name: Literal["managed-report-pdf-1"] = Field(alias="schema")
    preparation_id: ResultIdentity
    source: SourceFreshness
    artifact: OriginalPDF
    relative_path: Annotated[str, Field(pattern=r"^originals/[a-f0-9]{32}\.pdf$")]

    @model_validator(mode="after")
    def original_name_matches(self):
        if self.relative_path != f"originals/{self.artifact.artifact_id}.pdf":
            raise ValueError("Report original identity differs")
        return self


def preparation_result(payload: bytes, preparation_id: UUID) -> dict:
    """Verify the original outer result and its original retained JSON bytes."""
    result = read_object(payload)
    if set(result) != {"view", "resource"} or not isinstance(result["view"], dict):
        raise ValueError("Retained Report preparation differs")
    resource = result["resource"]
    if (
        result["view"].get("preparation_id") != preparation_id.hex
        or not isinstance(resource, dict)
        or set(resource) != {"schema", "sha256", "byte_length", "data_base64"}
        or resource["schema"] != "managed-report-preparation-1"
        or type(resource["byte_length"]) is not int
        or not 1 <= resource["byte_length"] <= MAX_PREPARATION
        or not isinstance(resource["data_base64"], str)
        or len(resource["data_base64"]) > ((MAX_PREPARATION + 2) // 3) * 4
    ):
        raise ValueError("Retained Report preparation identity differs")
    original = base64.b64decode(resource["data_base64"], validate=True)
    if len(original) != resource["byte_length"] or sha256(original).hexdigest() != resource["sha256"]:
        raise ValueError("Retained Report preparation bytes differ")
    captured = read_object(original)
    if (
        captured.get("version") != 1
        or captured.get("kind") != "production_orders_report"
        or captured.get("view") != result["view"]
    ):
        raise ValueError("Retained Report preparation content differs")
    json.dumps(captured, allow_nan=False)
    RetainedReportPreparation.model_validate_json(original)
    return result


def confirmed_book_preparation(payload, job_id, command: PrepareBook):
    from .book_queries import BookPreparationQuery
    from .book_results import book_preparation_result

    if type(payload) is not bytes or not 1 <= len(payload) <= MAX_RESULT_BYTES:
        raise ValueError("Report result exceeds its bound")
    query = BookPreparationQuery.model_validate_json(command.model_dump_json(exclude={"command_id", "document_kind"}))
    return book_preparation_result(payload, job_id, query=query)


def validate_result(payload, job_id, command, *, retained_preparation=None):
    """Private result validation cannot turn an arbitrary dictionary into a view."""
    if isinstance(command, PrepareBook):
        return confirmed_book_preparation(payload, job_id, command)[0]
    if type(payload) is not bytes or not 1 <= len(payload) <= MAX_RESULT_BYTES:
        raise ValueError("Report result exceeds its bound")
    decoded = read_object(payload)
    if isinstance(command, GenerateBook):
        from .book_results import book_generation_result

        return book_generation_result(payload, command, retained_preparation=retained_preparation)
    if isinstance(command, CalculateIndividualBom):
        from .individual_bom import individual_bom_result

        return individual_bom_result(payload, job_id, command)
    if isinstance(command, GenerateIndividual):
        from .individual_generation import individual_generation_result

        if type(retained_preparation) is not bytes:
            raise ValueError("Individual completion requires its retained preparation")
        return individual_generation_result(payload, command, retained_preparation=retained_preparation)
    if isinstance(command, PrepareIndividual):
        from .individual_queries import IndividualPreparationQuery
        from .individual_results import individual_preparation_result

        query = IndividualPreparationQuery.model_validate_json(
            command.model_dump_json(exclude={"command_id", "document_kind"})
        )
        return individual_preparation_result(payload, job_id, query=query)
    if isinstance(command, PrepareReport):
        result = preparation_result(payload, job_id)
        captured = read_object(base64.b64decode(result["resource"]["data_base64"], validate=True))
        if (
            captured.get("request") != report_content_request(command.model_dump(mode="json"))
            or not isinstance(captured.get("planning"), dict)
            or captured["planning"].get("as_of_date") != command.business_date.isoformat()
            or captured["planning"].get("writes_permitted") is not False
        ):
            raise ValueError("Retained Report preparation basis differs")
        return result
    if isinstance(command, GenerateReport):
        result = GenerationResult.model_validate_json(payload)
        if result.preparation_id != command.preparation_id.hex:
            raise ValueError("Generated Report preparation differs")
    elif isinstance(command, CalculateReportTable):
        result = TableResult.model_validate_json(payload)
        if result.view.planning.as_of_date != command.business_date:
            raise ValueError("Report table business date differs")
        rows = {item.part_number: item for item in result.view.items}
        orders = set() if command.aerials else set(command.sales_order)
        for part, explanation in result.explanations.items():
            if part not in rows:
                raise ValueError("Report explanation is outside the canonical table")
            explanation.check_row(rows[part], orders)
        original = decoded["view"]
        if original["table_id"] != report_table_id(
            command.model_dump(mode="json"), original["planning"], original["items"]
        ):
            raise ValueError("Report table identity differs from its canonical rows")
    else:
        raise ValueError("Unknown Report result operation")
    # Keep original numeric representation: DTO float normalization must not
    # change the identity calculated by the shared canonical table owner.
    return decoded
