"""Private Book receipts and original identities for the bounded document worker."""

import base64
import json
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field, model_validator

from book_builder.contract_json import read_object
from book_builder.document_preparation import PreparationReviewError, book_content_request, supported_preparation
from book_builder.pilot.enrollment_files import read_bytes, write_new
from book_builder.retained_bytes import matches_bytes

from .book_queries import BookPreparationQuery
from .individual_results import IndividualBasis, IndividualProblem
from .library_resources import MAX_ITEMS
from .policy_values import Identity, Model, PartNumber
from .report_results import MAX_PREPARATION, OriginalPDF, ResultIdentity, SourceFreshness
from .report_work import MAX_PDF_BYTES, MAX_PDF_PAGES, Digest

MAX_PRINT_GROUPS = 500
BookSectionPageCounts = Annotated[
    tuple[Annotated[int, Field(ge=1, le=MAX_PDF_PAGES)], ...], Field(min_length=1, max_length=MAX_PDF_PAGES)
]


class BookReview(Model):
    preparation_id: ResultIdentity
    source: SourceFreshness
    warning_ids: Annotated[
        tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:(source|drawings)$")], ...], Field(max_length=2)
    ]
    missing_drawings: Annotated[tuple[PartNumber, ...], Field(max_length=MAX_ITEMS)]
    drawing_problems: Annotated[tuple[IndividualProblem, ...], Field(max_length=MAX_ITEMS)]

    @model_validator(mode="after")
    def warnings_match(self):
        expected = []
        if self.missing_drawings or self.drawing_problems:
            expected.append(self.preparation_id + ":drawings")
        if self.source.is_stale or self.source.offline:
            expected.append(self.preparation_id + ":source")
        if tuple(expected) != self.warning_ids:
            raise ValueError("Book preparation warnings differ from retained problems")
        return self


class BookPreparationResource(Model):
    sha256: Digest
    byte_length: Annotated[int, Field(ge=1, le=MAX_PREPARATION)]
    data_base64: Annotated[str, Field(max_length=((MAX_PREPARATION + 2) // 3) * 4)]


class BookPreparationResult(Model):
    schema_name: Literal["managed-book-preparation-1"] = Field(alias="schema")
    basis: IndividualBasis
    view: BookReview
    resource: BookPreparationResource


class BookOriginal(Model):
    artifact: OriginalPDF
    relative_path: Annotated[str, Field(pattern=r"^originals/[a-f0-9]{32}.pdf$")]
    section_names: Annotated[tuple[Identity, ...], Field(min_length=1, max_length=MAX_PDF_PAGES)]
    staple: bool


class BookGenerationResult(Model):
    schema_name: Literal["managed-book-originals-1"] = Field(alias="schema")
    preparation_id: ResultIdentity
    source: SourceFreshness
    delivery_mode: Literal["pdf", "print"]
    originals: Annotated[tuple[BookOriginal, ...], Field(min_length=1, max_length=MAX_PRINT_GROUPS)]
    section_page_counts: BookSectionPageCounts | None = None

    @model_validator(mode="after")
    def original_identity(self):
        counts = self.section_page_counts
        if counts is not None and (
            self.delivery_mode != "pdf"
            or len(counts) != len(self.originals[0].section_names)
            or sum(counts) != self.originals[0].artifact.page_count
        ):
            raise ValueError("Section pages differ from the retained Book")
        if (
            (self.delivery_mode == "pdf" and (len(self.originals) != 1 or self.originals[0].staple))
            or any(row.relative_path != f"originals/{row.artifact.artifact_id}.pdf" for row in self.originals)
            or len({row.artifact.artifact_id for row in self.originals}) != len(self.originals)
            or sum(row.artifact.byte_length for row in self.originals) > MAX_PDF_BYTES
            or sum(row.artifact.page_count for row in self.originals) > MAX_PDF_PAGES
        ):
            raise ValueError("Book original identity or capacity differs")
        return self


def book_preparation_result(payload: bytes, preparation_id, *, query=None):
    result = read_object(payload)
    model = BookPreparationResult.model_validate_json(payload)
    resource = model.resource
    data = base64.b64decode(resource.data_base64, validate=True)
    if len(data) != resource.byte_length or sha256(data).hexdigest() != resource.sha256:
        raise ValueError("Retained Book capture bytes differ")
    captured = read_object(data)
    if (
        set(captured)
        != {
            "version",
            "kind",
            "request",
            "view",
            "output_dir",
            "shared_output_path",
            "root_parts",
            "planning",
            "part_types",
            "work_order_types",
            "shipout_types",
            "packets",
            "drawings",
            "templates",
            "report",
        }
        | ({"work_order_count"} if captured.get("version") == 2 else set())
        or not supported_preparation(captured, "production_book")
        or captured["view"] != result["view"]
        or model.view.preparation_id != preparation_id.hex
        or captured["shared_output_path"] is not None
        or not isinstance(captured["planning"], dict)
        or captured["planning"].get("writes_permitted") is not False
        or captured["planning"].get("as_of_date") != model.basis.business_date.isoformat()
        or captured["planning"].get("freshness") != result["view"]["source"]
    ):
        raise ValueError("Retained Book capture differs from its result")
    if query is not None and (
        model.basis.model_dump(mode="json")
        != query.model_dump(mode="json", include={"generation_id", "policy_revision", "business_date", "library"})
        or captured["request"] != book_content_request(query.content())
    ):
        raise ValueError("Retained Book capture differs from its admitted selection")
    return result, data, captured


def managed_book_preparation(prepared, query: BookPreparationQuery, directory: Path, *, allow_checklists=False):
    from .book_documents import verify_book_resources

    resource = prepared["resource"]
    path = Path(resource["path"])
    if path.parent != directory / "capture":
        raise ValueError("Book preparation escaped its attempt directory")
    data = read_bytes(path, MAX_PREPARATION)
    if not matches_bytes(data, resource["artifact"]):
        raise ValueError("Book preparation changed before sealing")
    verify_book_resources(read_object(data), directory, flush=True, allow_checklists=allow_checklists)
    return {
        "schema": "managed-book-preparation-1",
        "basis": query.model_dump(
            mode="json", include={"generation_id", "policy_revision", "business_date", "library"}
        ),
        "view": prepared["view"],
        "resource": {
            "sha256": sha256(data).hexdigest(),
            "byte_length": len(data),
            "data_base64": base64.b64encode(data).decode("ascii"),
        },
    }


def _confirmed_capture(retained, command):
    if sha256(retained).hexdigest() != command.preparation_result_sha256:
        raise ValueError("Book generation preparation bytes differ")
    prepared, data, captured = book_preparation_result(retained, command.preparation_id)
    basis = prepared["basis"]
    if any(
        basis[name] != item
        for name, item in (
            ("generation_id", command.generation_id),
            ("policy_revision", command.policy_revision),
            ("business_date", command.business_date.isoformat()),
        )
    ):
        raise ValueError("Book generation basis differs")
    if set(command.accepted_warning_ids) != set(prepared["view"]["warning_ids"]):
        raise PreparationReviewError("warnings_changed", "Confirm the retained Production Book warnings.")
    return prepared, data, captured


def book_generation_result(payload, command, *, retained_preparation):
    if type(retained_preparation) is not bytes:
        raise ValueError("Book completion requires its retained preparation")
    value = BookGenerationResult.model_validate_json(payload)
    prepared, _, _ = _confirmed_capture(retained_preparation, command)
    if (
        value.preparation_id != command.preparation_id.hex
        or value.delivery_mode != command.delivery_mode
        or value.source.model_dump() != prepared["view"]["source"]
    ):
        raise ValueError("Book generation differs from its retained preparation")
    return read_object(payload)


def generate_book(attempt, retained, *, origin: Path, directory: Path, renderer=None):
    """Materialize the selected delivery's originals before publishing a receipt."""
    from .book_documents import render_retained_book

    command = attempt.command
    prepared, data, captured = _confirmed_capture(retained, command)
    converter = None
    if renderer is not None and captured["templates"]["checklists"]:
        from .book_checklist_renderer import BookChecklistRenderer

        converter = BookChecklistRenderer(
            Path(renderer.admission),
            renderer.admission_sha256,
            Path(renderer.template_manifest),
            Path(renderer.workspace),
            directory,
            attempt.deadline,
        )
    result = render_retained_book(
        data,
        preparation_sha256=prepared["resource"]["sha256"],
        confirmation=captured["request"]
        | {
            "preparation_id": command.preparation_id.hex,
            "accepted_warning_ids": list(command.accepted_warning_ids),
        },
        origin=origin,
        directory=directory,
        delivery_mode=command.delivery_mode,
        convert_checklist=converter,
    )
    if command.delivery_mode == "pdf":
        groups = [
            {
                "artifact": result["artifact"],
                "output_path": result["output_path"],
                "section_names": [row["name"] for row in result["sections"]],
                "staple": False,
            }
        ]
    else:
        groups = result["print_jobs"]
    originals = [
        {
            "relative_path": f"originals/{group['artifact']['artifact_id']}.pdf",
            "artifact": group["artifact"],
            "section_names": group["section_names"],
            "staple": group["staple"],
        }
        for group in groups
    ]
    output = {
        "schema": "managed-book-originals-1",
        "preparation_id": command.preparation_id.hex,
        "source": result["source"],
        "delivery_mode": command.delivery_mode,
        "originals": originals,
    }
    if command.delivery_mode == "pdf":
        output["section_page_counts"] = result["section_page_counts"]
    if len(originals) > MAX_PRINT_GROUPS:
        from .report_documents import ReportWorkError

        raise ReportWorkError("artifact_limit")
    BookGenerationResult.model_validate_json(json.dumps(output, allow_nan=False))
    (directory / "originals").mkdir()
    for group, original in zip(groups, originals, strict=True):
        artifact = group["artifact"]
        path = Path(group["output_path"])
        payload = read_bytes(path, artifact["byte_length"])
        if not matches_bytes(payload, artifact):
            raise ValueError("Book original changed before retention")
        write_new(directory / original["relative_path"], payload)
        path.unlink()
    return output
