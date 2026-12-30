"""Prepare manual packets inside an owned child without SQL or publication.

The coordinator supplies admitted immutable source, policy and library identities.
This callable neither launches work nor admits caller-selected filesystem roots.
"""

from pathlib import Path
from uuid import UUID, uuid4

from book_builder.pilot.enrollment_files import ordinary
from book_builder.production_planning_service import ProductionPlanning
from book_builder.production_work_orders import (
    IndividualDocuments,
    capture_individual_inputs,
    individual_planning_metadata,
)
from pcmrp.source_generation import PreparedSourceGeneration

from .document_drawings import selected_prints
from .individual_queries import IndividualPreparationQuery
from .library_resources import PreparedLibraryGeneration
from .policy_values import PolicyValues


def prepare_individual(
    query: IndividualPreparationQuery,
    generation: PreparedSourceGeneration,
    policy: PolicyValues,
    library: PreparedLibraryGeneration | None,
    *,
    preparation_id: UUID,
    policy_revision: int,
    directory: Path,
) -> dict:
    if not isinstance(query, IndividualPreparationQuery):
        raise ValueError("An Individual preparation selection is required")
    query = IndividualPreparationQuery.model_validate_json(query.model_dump_json())
    if (
        not isinstance(generation, PreparedSourceGeneration)
        or not isinstance(policy, PolicyValues)
        or type(policy_revision) is not int
        or policy_revision != query.policy_revision
        or generation.generation_id != query.generation_id
        or not isinstance(preparation_id, UUID)
        or not preparation_id.int
        or (query.library is None and library is not None)
        or (
            query.library is not None
            and (
                not isinstance(library, PreparedLibraryGeneration)
                or query.library.resource_id != library.resource.resource_id
                or query.library.generation_id != library.generation_id
            )
        )
    ):
        raise ValueError("Individual preparation basis differs from its admitted inputs")
    ordinary(directory)
    if not directory.is_absolute() or directory.resolve(strict=True) != directory or not directory.is_dir():
        raise ValueError("An owned Individual workspace is required")
    policy = PolicyValues.model_validate_json(policy.model_dump_json())
    resolve = selected_prints(library, directory)

    def make_run_dir(base, _label):
        if base != str(directory):
            raise ValueError("Individual output ownership changed")
        ordinary(directory)
        child = directory / uuid4().hex
        child.mkdir()
        return str(child)

    with generation.open_reader() as (reader, purchases):
        planning = ProductionPlanning(
            snapshot_reader=reader,
            inputs=policy.inputs(),
            as_of=query.business_date,
            source_purchase_supply=purchases,
        )
        documents = IndividualDocuments(
            capture_inputs=lambda items: capture_individual_inputs(reader, planning, items),
            planning_metadata=lambda: individual_planning_metadata(planning.capture(), reader, offline=False),
            resolve_prints=lambda parts, _params: resolve(parts),
            resolve_output_dir=lambda _params: str(directory),
            make_run_dir=make_run_dir,
        )
        with planning.operation():
            return documents.prepare({"items": [item.model_dump() for item in query.items]}, preparation_id.hex)


def calculate_individual_bom(attempt, generation, policy, *, policy_revision, directory):
    """Calculate the same descriptive unit root used by retained Individual packets."""
    import json

    from book_builder.document_preparation import prepared_node

    from .individual_bom import individual_bom_result, public_individual_node
    from .report_documents import ReportWorkError
    from .report_work import CalculateIndividualBom, ReportAttempt

    if (
        not isinstance(attempt, ReportAttempt)
        or not isinstance(attempt.command, CalculateIndividualBom)
        or not isinstance(generation, PreparedSourceGeneration)
        or not isinstance(policy, PolicyValues)
        or type(policy_revision) is not int
        or policy_revision != attempt.command.policy_revision
        or generation.generation_id != attempt.command.generation_id
    ):
        raise ValueError("Manual BOM basis differs from its admitted calculation")
    ordinary(directory)
    if not directory.is_absolute() or directory.resolve(strict=True) != directory or not directory.is_dir():
        raise ValueError("An owned Individual BOM workspace is required")
    policy = PolicyValues.model_validate_json(policy.model_dump_json())
    with generation.open_reader() as (reader, purchases):
        planning = ProductionPlanning(
            snapshot_reader=reader,
            inputs=policy.inputs(),
            as_of=attempt.command.business_date,
            source_purchase_supply=purchases,
        )
        with planning.operation():
            roots, _skipped = capture_individual_inputs(
                reader, planning, [{"part_number": attempt.command.part_number, "qty": 1}]
            )
            if not roots:
                raise ReportWorkError("no_units")
            result = {
                "schema": "managed-individual-bom-1",
                "bom_id": attempt.job_id.hex,
                "unit_quantity": 1,
                "basis": attempt.command.model_dump(
                    mode="json", include={"generation_id", "policy_revision", "business_date"}
                ),
                "root": public_individual_node(prepared_node(roots[0][2])),
                **individual_planning_metadata(planning.capture(), reader, offline=False),
            }
            return individual_bom_result(json.dumps(result, allow_nan=False).encode(), attempt.job_id, attempt.command)


def generate_individual(attempt, retained: bytes, *, origin: Path, directory: Path):
    """Render only retained inputs under an independently owned origin root.

    The coordinator supplies origin from the completed preparation attempt;
    paths embedded in retained JSON never grant filesystem authority.
    """
    import base64
    import json
    from hashlib import sha256

    from book_builder.contract_json import read_object
    from book_builder.document_artifact import describe_pdf, read_verified_pdf
    from book_builder.document_preparation import PreparationReviewError
    from book_builder.pilot.enrollment_files import read_bytes, write_new
    from book_builder.production_operations import ProductionOperations
    from book_builder.production_work_orders import render_work_orders
    from book_builder.retained_bytes import describe_bytes
    from pcmrp.db import LocalDB

    from .individual_generation import individual_generation_result
    from .individual_results import individual_preparation_result, verify_individual_resources
    from .report_documents import ReportWorkError
    from .report_results import OriginalPDF
    from .report_work import MAX_PDF_BYTES, GenerateIndividual, ReportAttempt

    if not isinstance(attempt, ReportAttempt) or not isinstance(attempt.command, GenerateIndividual):
        raise ValueError("A retained Individual generation claim is required")
    command = attempt.command
    if sha256(retained).hexdigest() != command.preparation_result_sha256:
        raise ReportWorkError("preparation_unavailable")
    prepared = individual_preparation_result(retained, command.preparation_id)
    original = base64.b64decode(prepared["resource"]["data_base64"], validate=True)
    captured = read_object(original)
    basis = prepared["basis"]
    if (
        basis["generation_id"] != command.generation_id
        or basis["policy_revision"] != command.policy_revision
        or basis["business_date"] != command.business_date.isoformat()
        or captured["request"]["items"] != [row.model_dump() for row in command.items]
    ):
        raise ReportWorkError("preparation_unavailable")
    for root in (origin, directory):
        ordinary(root)
        if not root.is_absolute() or root.resolve(strict=True) != root or not root.is_dir():
            raise ValueError("An owned Individual workspace is required")
    if origin == directory or origin.is_relative_to(directory) or directory.is_relative_to(origin):
        raise ValueError("Individual generation requires its own attempt directory")
    verify_individual_resources(prepared, origin)
    resource_path = directory / "retained-preparation.json"
    write_new(resource_path, original)
    resource = {"path": str(resource_path), "artifact": describe_bytes(original)}
    params = captured["request"] | {
        "preparation_id": command.preparation_id.hex,
        "accepted_warning_ids": list(command.accepted_warning_ids),
        "idempotency_key": attempt.job_id.hex,
        "delivery_mode": "pdf",
    }

    def import_preparation(_params, identity):
        if identity != command.preparation_id.hex:
            raise ReportWorkError("preparation_unavailable")
        return {"view": prepared["view"], "resource": resource}

    def make_run_dir(base, _label):
        if base != str(origin):
            raise ReportWorkError("preparation_unavailable")
        child = directory / uuid4().hex
        child.mkdir()
        return str(child)

    rejection = None

    def render(resource, request):
        nonlocal rejection
        try:
            return render_work_orders(resource, request, make_run_dir=make_run_dir, document_job_id=attempt.job_id)
        except PreparationReviewError as error:
            rejection = error.code if error.code != "selection_changed" else "preparation_unavailable"
            raise

    originals = directory / "originals"
    total = 0

    def retain(path):
        nonlocal total
        path = Path(path)
        ordinary(path)
        if not path.is_relative_to(directory) or not 1 <= path.stat().st_size <= MAX_PDF_BYTES:
            raise ReportWorkError("artifact_limit")
        artifact = describe_pdf(str(path))
        try:
            OriginalPDF.model_validate_json(json.dumps(artifact))
        except ValueError as error:
            raise ReportWorkError("artifact_limit") from error
        total += artifact["byte_length"]
        if total > 2 * MAX_PDF_BYTES:
            raise ReportWorkError("artifact_limit")
        data = read_verified_pdf(str(path), artifact)
        target = originals / (artifact["artifact_id"] + ".pdf")
        write_new(target, data)
        if read_bytes(target, MAX_PDF_BYTES) != data:
            raise ReportWorkError("generation_failed")
        return {"artifact": artifact, "relative_path": target.relative_to(directory).as_posix()}

    database = LocalDB(str(directory / "operations.db"))
    try:
        database.conn.execute("PRAGMA synchronous=FULL")
        operations = ProductionOperations(
            db=database, packet_preparer=import_preparation, prepared_packet_renderer=render
        )
        operations.prepare_individual_work_orders(params, preparation_id=command.preparation_id.hex)
        result = operations.deliver_individual_work_orders(params)
        if result["status"] != "completed":
            raise ReportWorkError(rejection or "generation_failed")
        originals.mkdir()
        packets = [
            {
                "part_number": row["part_number"],
                "qty": row["qty"],
                "has_drawing": row["has_drawing"],
                **retain(row["output_path"]),
            }
            for row in result["packets"]
        ]
        outcome = {
            "schema": "managed-individual-pdf-1",
            "preparation_id": command.preparation_id.hex,
            "source": result["source"],
            **retain(result["merged_path"]),
            "packets": packets,
            "skipped": result["skipped"],
        }
        return individual_generation_result(
            json.dumps(outcome, allow_nan=False).encode(), command, retained_preparation=retained
        )
    finally:
        database.close()
