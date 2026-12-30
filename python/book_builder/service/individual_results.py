"""Verify retained Individual facts and durably seal owned drawing resources.

PDF parsing and flushing belong inside bounded native document work. This
module does not publish a result or grant authority over caller-selected paths.
"""

import base64
import json
import os
import re
import stat
from datetime import date
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, field_validator

from book_builder.contract_json import read_object
from book_builder.document_artifact import describe_pdf_bytes
from book_builder.document_drawing import print_part
from book_builder.document_preparation import individual_content_request, preparation_view
from book_builder.pilot.enrollment_files import ordinary, read_bytes
from book_builder.production_catalog import DrawingProblem, PrintResolution, print_exclusion
from book_builder.retained_bytes import matches_bytes, valid_byte_description

from .individual_queries import IndividualPreparationQuery, ManualWorkOrder
from .library_resources import MAX_GENERATION_BYTES, MAX_ITEMS
from .library_selection import LibrarySelection
from .policy_values import Model, PartNumber
from .report_results import MAX_PREPARATION, OriginalPDF, ResultIdentity, SourceFreshness
from .report_work import MAX_PDF_BYTES, MAX_RESULT_BYTES, Digest


class IndividualProblem(Model):
    part_number: PartNumber
    reason: Literal["root_unavailable", "no_association", "custom_file_missing", "file_missing", "unreadable_file"]
    filename: Annotated[str, Field(max_length=16384)]


class IndividualReview(Model):
    preparation_id: ResultIdentity
    source: SourceFreshness
    warning_ids: Annotated[
        tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:(source|drawings)$")], ...], Field(max_length=2)
    ]
    missing_drawings: Annotated[tuple[PartNumber, ...], Field(max_length=500)]
    drawing_problems: Annotated[tuple[IndividualProblem, ...], Field(max_length=MAX_ITEMS)]


class IndividualBasis(Model):
    generation_id: Digest
    policy_revision: Annotated[int, Field(ge=1, le=0x7FFFFFFFFFFFFFFF)]
    business_date: date
    library: LibrarySelection | None


class CapturedIndividualRequest(Model):
    items: Annotated[tuple[ManualWorkOrder, ...], Field(min_length=1, max_length=500)]
    output_path: Literal[""]
    drawings_path: Literal[""]


class CapturedIndividualNode(Model):
    part_number: PartNumber
    description: str
    model_no: str
    rev_level: str
    level: int
    qty_per: float
    qty_required: float
    on_hand: float
    effective_available: float
    part_assy: str
    locate: str
    uom: str
    item_number: str
    refdesmemo: str
    net_needed: float
    ticket_type: str
    children: tuple["CapturedIndividualNode", ...]
    is_override: bool
    override_notes: str
    override_has_print: bool | None
    override_print_file: str
    force_work_order: bool
    avail: float
    on_order: float
    system_demand: float
    comment: str
    planning_path_segment: str
    exact_net_needed: str | None
    work_order_total: str | None = None
    make_in_house: bool | None = None

    @field_validator("exact_net_needed")
    @classmethod
    def finite_exact_quantity(cls, value):
        if value is not None:
            try:
                quantity = Decimal(value)
            except InvalidOperation:
                raise ValueError("Invalid exact Individual quantity") from None
            if not quantity.is_finite():
                raise ValueError("Exact Individual quantities must be finite")
        return value

    @field_validator("work_order_total")
    @classmethod
    def nonnegative_work_order_total(cls, value):
        if value is not None:
            try:
                total = Decimal(value)
            except InvalidOperation:
                raise ValueError("Invalid captured Work Order total") from None
            if not total.is_finite() or total < 0:
                raise ValueError("Invalid captured Work Order total")
        return value


HostPath = Annotated[str, Field(min_length=1, max_length=4096)]


class CapturedIndividualDrawing(Model):
    part_number: PartNumber
    files: Annotated[tuple[HostPath, ...], Field(max_length=MAX_ITEMS)]
    exclusion: Literal["explicit_exclusion", "purchased_raw_material"] | None
    problems: Annotated[tuple[IndividualProblem, ...], Field(max_length=MAX_ITEMS)]


class CapturedIndividualPacket(Model):
    part_number: PartNumber
    qty: Annotated[int, Field(ge=1)]
    root: CapturedIndividualNode
    drawing: CapturedIndividualDrawing


class CapturedDrawingResource(Model):
    source: HostPath
    path: HostPath
    artifact: OriginalPDF


class CapturedDrawingResources(Model):
    version: Literal[1]
    files: Annotated[tuple[CapturedDrawingResource, ...], Field(max_length=MAX_ITEMS)]


class CapturedIndividualPlanning(Model):
    snapshot_id: Annotated[str, Field(min_length=1, max_length=256)]
    as_of_date: date
    policy_version: Annotated[str, Field(min_length=1, max_length=256)]
    source_time: Annotated[str, Field(max_length=64)] | None


class SkippedIndividual(Model):
    part_number: PartNumber
    reason: Literal["Part not found"]


class CapturedIndividualPreparation(Model):
    version: Literal[1]
    kind: Literal["individual_work_order"]
    request: CapturedIndividualRequest
    view: IndividualReview
    output_dir: HostPath
    planning: CapturedIndividualPlanning
    packets: Annotated[tuple[CapturedIndividualPacket, ...], Field(max_length=500)]
    skipped: Annotated[tuple[SkippedIndividual, ...], Field(max_length=500)]
    drawing_resources: CapturedDrawingResources


class IndividualResource(Model):
    schema_name: Literal["managed-individual-preparation-1"] = Field(alias="schema")
    sha256: Digest
    byte_length: Annotated[int, Field(ge=1, le=MAX_PREPARATION)]
    data_base64: Annotated[str, Field(max_length=((MAX_PREPARATION + 2) // 3) * 4)]


class IndividualPreparationResult(Model):
    basis: IndividualBasis
    view: IndividualReview
    resource: IndividualResource


def _drawing_paths(captured):
    root = Path(captured["output_dir"])
    if not root.is_absolute() or ".." in root.parts:
        raise ValueError("An absolute owned Individual output directory is required")
    parents, paths, identities, sources = set(), set(), set(), set()
    for row in captured["drawing_resources"]["files"]:
        artifact = row["artifact"]
        if not valid_byte_description(artifact):
            raise ValueError("Invalid captured drawing identity")
        target, source = Path(row["path"]), Path(row["source"])
        try:
            relative, staged = target.relative_to(root), source.relative_to(root)
        except ValueError:
            raise ValueError("Captured drawing escaped its preparation") from None
        if (
            len(relative.parts) != 3
            or re.fullmatch(r"[a-f0-9]{32}", relative.parts[0]) is None
            or relative.parts[1] != "drawing_resources"
            or relative.name != artifact["artifact_id"] + ".pdf"
            or len(staged.parts) != 2
            or staged.parts[0] != "selected-originals"
            or re.fullmatch(r"[a-f0-9]{32}\.pdf", staged.name) is None
            or row["path"] in paths
            or row["source"] in sources
            or artifact["artifact_id"] in identities
        ):
            raise ValueError("Captured drawing ownership differs")
        parents.add(str(target.parent))
        paths.add(row["path"])
        sources.add(row["source"])
        identities.add(artifact["artifact_id"])
    if (
        len(parents) > 1
        or sum(row["artifact"]["byte_length"] for row in captured["drawing_resources"]["files"]) > MAX_GENERATION_BYTES
    ):
        raise ValueError("Captured drawing resources exceed their owned preparation")
    references = {path for packet in captured["packets"] for path in packet["drawing"]["files"]}
    if references != paths:
        raise ValueError("Captured drawing references differ from their manifest")


def individual_preparation_result(payload: bytes, preparation_id: UUID, *, query=None) -> dict:
    """Validate exact retained bytes without reading any stored filesystem path."""
    if type(payload) is not bytes or not 1 <= len(payload) <= MAX_RESULT_BYTES:
        raise ValueError("Individual result exceeds its bound")
    result = read_object(payload)
    envelope = IndividualPreparationResult.model_validate_json(payload)
    if (
        not isinstance(preparation_id, UUID)
        or not preparation_id.int
        or envelope.view.preparation_id != preparation_id.hex
    ):
        raise ValueError("Individual preparation identity differs")
    original = base64.b64decode(envelope.resource.data_base64, validate=True)
    if len(original) != envelope.resource.byte_length or sha256(original).hexdigest() != envelope.resource.sha256:
        raise ValueError("Individual preparation bytes differ")
    captured = read_object(original)
    value = CapturedIndividualPreparation.model_validate_json(original)
    if (
        captured["view"] != result["view"]
        or type(captured["version"]) is not int
        or type(captured["drawing_resources"]["version"]) is not int
        or value.planning.as_of_date != envelope.basis.business_date
        or value.planning.source_time != value.view.source.last_load
        or value.view.source.offline
        or (envelope.basis.library is None and value.drawing_resources.files)
        or len({item.part_number for item in value.request.items}) != len(value.request.items)
    ):
        raise ValueError("Individual preparation review differs")
    requested = {item.part_number: item.qty for item in value.request.items}
    packets = {packet.part_number: packet for packet in value.packets}
    skipped = {item.part_number for item in value.skipped}
    if (
        len(packets) != len(value.packets)
        or len(skipped) != len(value.skipped)
        or set(packets) & skipped
        or set(packets) | skipped != set(requested)
        or [packet.part_number for packet in value.packets] != [part for part in requested if part not in skipped]
        or any(
            packet.qty != requested[part]
            or packet.root.part_number != part
            or packet.root.qty_required != packet.qty
            or packet.drawing.part_number != part
            or packet.drawing.exclusion != print_exclusion(print_part(packet.root))
            or any(problem.part_number != part for problem in packet.drawing.problems)
            or len(set(packet.drawing.files)) != len(packet.drawing.files)
            or (packet.drawing.exclusion is not None and (packet.drawing.files or packet.drawing.problems))
            or (packet.drawing.exclusion is None and not (packet.drawing.files or packet.drawing.problems))
            for part, packet in packets.items()
        )
    ):
        raise ValueError("Individual packet quantities or order differ")
    resolutions = tuple(
        PrintResolution(
            packet.part_number,
            problems=tuple(DrawingProblem(**problem.model_dump()) for problem in packet.drawing.problems),
        )
        for packet in value.packets
    )
    if preparation_view(preparation_id.hex, resolutions, captured["view"]["source"]) != captured["view"]:
        raise ValueError("Individual warning confirmation differs")
    _drawing_paths(captured)
    if query is not None:
        if not isinstance(query, IndividualPreparationQuery) or (
            result["basis"] != query.model_dump(mode="json", exclude={"items"})
            or captured["request"] != individual_content_request(query.model_dump(mode="json"))
        ):
            raise ValueError("Individual preparation basis differs")
    return result


def _flush_drawing(row):
    path, artifact = Path(row["path"]), row["artifact"]
    ordinary(path)
    before = path.stat()
    with path.open("r+b") as owned:
        info = os.fstat(owned.fileno())
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
            or (info.st_dev, info.st_ino) != (before.st_dev, before.st_ino)
            or info.st_size != artifact["byte_length"]
            or info.st_size > MAX_PDF_BYTES
        ):
            raise ValueError("Captured drawing file ownership differs")
        original = owned.read(info.st_size + 1)
        if not matches_bytes(original, artifact):
            raise ValueError("Captured drawing bytes differ")
        actual = describe_pdf_bytes(original)
        if any(actual[key] != artifact[key] for key in ("page_count", "page_sizes")):
            raise ValueError("Captured drawing page metadata differs")
        os.fsync(owned.fileno())


def managed_individual_preparation(prepared, query, directory):
    """Verify and flush owned originals before returning a completion envelope."""
    ordinary(directory)
    path, artifact = Path(prepared["resource"]["path"]), prepared["resource"]["artifact"]
    if not directory.is_dir() or not valid_byte_description(artifact):
        raise ValueError("An owned Individual preparation is required")
    relative = path.relative_to(directory)
    if (
        len(relative.parts) != 2
        or re.fullmatch(r"[a-f0-9]{32}", relative.parts[0]) is None
        or relative.name != artifact["artifact_id"] + ".json"
    ):
        raise ValueError("Individual preparation escaped its owned workspace")
    original = read_bytes(path, MAX_PREPARATION)
    if not matches_bytes(original, artifact):
        raise ValueError("Individual preparation bytes changed")
    captured = read_object(original)
    if captured.get("output_dir") != str(directory):
        raise ValueError("Individual output ownership differs")
    result = {
        "basis": query.model_dump(mode="json", exclude={"items"}),
        "view": prepared["view"],
        "resource": {
            "schema": "managed-individual-preparation-1",
            "sha256": sha256(original).hexdigest(),
            "byte_length": len(original),
            "data_base64": base64.b64encode(original).decode("ascii"),
        },
    }
    identity = UUID(hex=prepared["view"]["preparation_id"])
    individual_preparation_result(json.dumps(result, allow_nan=False).encode(), identity, query=query)
    for row in captured["drawing_resources"]["files"]:
        _flush_drawing(row)
    return result


def verify_individual_resources(result, directory):
    """Check completion bytes under the actual attempt without PDF parsing.

    The coordinator uses its independently retained attempt root as authority.
    Native work already parsed and flushed these originals before completion.
    """
    ordinary(directory)
    identity = UUID(hex=result["view"]["preparation_id"])
    individual_preparation_result(json.dumps(result, allow_nan=False).encode(), identity)
    captured = read_object(base64.b64decode(result["resource"]["data_base64"], validate=True))
    if captured["output_dir"] != str(directory):
        raise ValueError("Individual completion belongs to another attempt directory")
    for row in captured["drawing_resources"]["files"]:
        original = read_bytes(Path(row["path"]), min(MAX_PDF_BYTES, row["artifact"]["byte_length"]))
        if not matches_bytes(original, row["artifact"]):
            raise ValueError("Individual completion drawing bytes differ")
