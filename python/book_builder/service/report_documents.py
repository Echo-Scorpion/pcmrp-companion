"""Canonical Report work inside an owned child, without backend SQL or actor.

The coordinator supplies a durable attempt and its admitted retained inputs.
This callable does not launch processes or publish a public outcome.
"""

import json
from pathlib import Path
from uuid import uuid4

from book_builder.document_preparation import ReportSelectionError, planning_document_metadata
from book_builder.pilot.enrollment_files import ordinary
from book_builder.production_planning_service import ProductionPlanning
from book_builder.production_report import ReportDocuments
from book_builder.production_selections import ProductionSelections
from pcmrp.source_generation import PreparedSourceGeneration

from .policy_values import PolicyValues
from .report_allocation import retain_explanations
from .report_queries import ReportPreparationQuery
from .report_results import OriginalPDF, preparation_result
from .report_work import MAX_PDF_BYTES, MAX_RESULT_BYTES, CalculateReportTable, PrepareReport, ReportAttempt


class ReportWorkError(ValueError):
    """A finite domain rejection, without exception text crossing the worker."""

    def __init__(self, code):
        from .report_work import ERRORS

        if code not in ERRORS:
            raise ValueError("Unknown Report work rejection")
        self.code = code
        super().__init__(code)


def calculate_table(attempt, generation, policy, *, policy_revision, directory):
    if (
        not isinstance(attempt, ReportAttempt)
        or not isinstance(attempt.command, CalculateReportTable)
        or not isinstance(generation, PreparedSourceGeneration)
        or not isinstance(policy, PolicyValues)
        or type(policy_revision) is not int
        or policy_revision != attempt.command.policy_revision
        or generation.generation_id != attempt.command.generation_id
    ):
        raise ValueError("Report table basis differs from its durable claim")
    ordinary(directory)
    params = attempt.command.model_dump(mode="json")
    with generation.open_reader() as (reader, purchases):
        planning = ProductionPlanning(
            snapshot_reader=reader,
            inputs=policy.inputs(),
            as_of=attempt.command.business_date,
            source_purchase_supply=purchases,
        )
        with planning.operation(context="Production Orders"):
            inputs = ProductionSelections(reader, planning).report_inputs(params, calculate=planning.production_orders)
            if not inputs["aerial_parts"]:
                raise ReportWorkError("no_units")
            if len(inputs["items"]) > 10000 or len(inputs["aerial_parts"]) > 10000:
                raise ReportWorkError("table_limit")
            metadata = planning_document_metadata(
                inputs["plan"],
                {"last_load": reader.get_snapshot_time(), "is_stale": reader.is_stale(), "offline": False},
            )
            result = {
                "schema": "managed-report-table-1",
                "view": {
                    "table_id": inputs["table_id"],
                    "aerial_parts": inputs["aerial_parts"],
                    "items": inputs["items"],
                    "planning": metadata,
                },
            }
            retain_explanations(
                result, inputs["plan"], () if params["aerials"] else params["sales_order"], maximum=MAX_RESULT_BYTES
            )
            return result


def generate_report(attempt, retained: bytes, *, directory: Path):
    """Deliver one original through Operations using only the retained capture."""
    import base64
    from hashlib import sha256

    from book_builder.contract_json import read_object
    from book_builder.document_artifact import read_verified_pdf
    from book_builder.document_preparation import PreparationReviewError
    from book_builder.pilot.enrollment_files import read_bytes, write_new
    from book_builder.production_operations import ProductionOperations
    from book_builder.production_report import render_report
    from book_builder.retained_bytes import describe_bytes
    from pcmrp.db import LocalDB

    from .report_work import GenerateReport

    if not isinstance(attempt, ReportAttempt) or not isinstance(attempt.command, GenerateReport):
        raise ValueError("A retained Report generation claim is required")
    command = attempt.command
    if sha256(retained).hexdigest() != command.preparation_result_sha256:
        raise ReportWorkError("preparation_unavailable")
    prepared = preparation_result(retained, command.preparation_id)
    original = base64.b64decode(prepared["resource"]["data_base64"], validate=True)
    captured = read_object(original)
    if captured["planning"]["as_of_date"] != command.business_date.isoformat():
        raise ReportWorkError("preparation_unavailable")
    ordinary(directory)
    if not directory.is_absolute() or directory.resolve(strict=True) != directory:
        raise ValueError("An owned Report workspace is required")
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
        if base != captured["output_dir"]:
            raise ReportWorkError("preparation_unavailable")
        child = directory / uuid4().hex
        child.mkdir()
        return str(child)

    rejection = None

    def render(resource, request):
        nonlocal rejection
        try:
            return render_report(resource, request, make_run_dir=make_run_dir)
        except PreparationReviewError as error:
            rejection = error.code if error.code != "selection_changed" else "preparation_unavailable"
            raise

    database = LocalDB(str(directory / "operations.db"))
    try:
        database.conn.execute("PRAGMA synchronous=FULL")
        operations = ProductionOperations(
            db=database, report_preparer=import_preparation, prepared_report_renderer=render
        )
        operations.prepare_make_report(params, preparation_id=command.preparation_id.hex)
        result = operations.deliver_prepared_report(params)
        if result["status"] != "completed":
            raise ReportWorkError(rejection or "generation_failed")
        artifact = result["artifact"]
        try:
            OriginalPDF.model_validate_json(json.dumps(artifact))
        except ValueError as error:
            raise ReportWorkError("artifact_limit") from error
        # Bound before the shared verifier reads the immutable generated file.
        path = Path(result["output_path"])
        ordinary(path)
        if not path.is_relative_to(directory) or not 1 <= path.stat().st_size <= MAX_PDF_BYTES:
            raise ReportWorkError("artifact_limit")
        data = read_verified_pdf(str(path), artifact)
        originals = directory / "originals"
        originals.mkdir()
        target = originals / (artifact["artifact_id"] + ".pdf")
        write_new(target, data)  # Flush the original before any completion receipt.
        if read_bytes(target, MAX_PDF_BYTES) != data:
            raise ReportWorkError("generation_failed")
        return {
            "schema": "managed-report-pdf-1",
            "preparation_id": command.preparation_id.hex,
            "source": result["source"],
            "artifact": artifact,
            "relative_path": target.relative_to(directory).as_posix(),
        }
    finally:
        database.close()


def prepare_report(
    attempt: ReportAttempt,
    generation: PreparedSourceGeneration,
    policy: PolicyValues,
    *,
    policy_revision: int,
    directory: Path,
) -> dict:
    if (
        not isinstance(attempt, ReportAttempt)
        or not isinstance(attempt.command, PrepareReport)
        or not isinstance(generation, PreparedSourceGeneration)
        or not isinstance(policy, PolicyValues)
        or type(policy_revision) is not int
        or policy_revision != attempt.command.policy_revision
        or generation.generation_id != attempt.command.generation_id
    ):
        raise ValueError("Report preparation basis differs from its durable claim")
    ordinary(directory)
    if not directory.is_absolute() or not directory.is_dir() or directory.resolve(strict=True) != directory:
        raise ValueError("An owned Report workspace is required")
    policy = PolicyValues.model_validate_json(policy.model_dump_json())
    params = ReportPreparationQuery.model_validate_json(
        attempt.command.model_dump_json(
            exclude={"command_id", "generation_id", "policy_revision", "business_date"},
        )
    ).model_dump(mode="json")

    def output_dir(_params):
        return str(directory)

    def make_run_dir(base, _label):
        if base != str(directory):
            raise ValueError("Report output ownership changed")
        ordinary(directory)
        child = directory / uuid4().hex
        child.mkdir()
        return str(child)

    with generation.open_reader() as (reader, purchases):
        planning = ProductionPlanning(
            snapshot_reader=reader,
            inputs=policy.inputs(),
            as_of=attempt.command.business_date,
            source_purchase_supply=purchases,
        )
        selections = ProductionSelections(reader, planning)

        def report_inputs(params):
            inputs = selections.report_inputs(
                params,
                calculate=planning.production_orders,
            )
            if inputs["aerial_parts"] and inputs["table_id"] != params["table_id"]:
                raise ReportSelectionError("stale_table")
            return inputs

        def metadata(plan):
            return planning_document_metadata(
                plan,
                {
                    "last_load": reader.get_snapshot_time(),
                    "is_stale": reader.is_stale(),
                    "offline": False,
                },
            )

        documents = ReportDocuments(
            report_inputs=report_inputs,
            planning_metadata=metadata,
            resolve_output_dir=output_dir,
            make_run_dir=make_run_dir,
        )
        with planning.operation(context="Production Orders"):
            return documents.prepare(params, attempt.job_id.hex)
