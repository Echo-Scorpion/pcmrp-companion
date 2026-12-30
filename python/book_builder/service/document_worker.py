"""One typed Report operation inside the native document Job.

No backend SQL, Windows actor or public publication authority enters this process.
Generation keeps a private local Operations journal and a verified original.
"""

import argparse
import base64
import json
import re
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path

from book_builder.contract_json import read_object
from book_builder.document_preparation import PreparationReviewError, ReportSelectionError
from book_builder.pilot.enrollment_files import ordinary, read_bytes, write_new
from book_builder.retained_bytes import matches_bytes

from .document_protocol import MAX_COMPLETION, MAX_CONFIGURATION, MAX_PREPARATION, DocumentWork
from .report_documents import ReportWorkError, calculate_table, generate_report, prepare_report
from .report_results import validate_result
from .report_work import OPERATION_ERRORS


def _write(path, value, limit=8192):
    payload = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    if not 1 <= len(payload) <= limit:
        raise ValueError("Document evidence exceeds its limit")
    write_new(path, payload)


def managed_preparation(prepared, directory):
    path = Path(prepared["resource"]["path"])
    if not path.is_relative_to(directory):
        raise ValueError("Report preparation escaped its owned workspace")
    payload = read_bytes(path, MAX_PREPARATION)
    if not matches_bytes(payload, prepared["resource"]["artifact"]):
        raise ValueError("Report preparation bytes changed")
    stored = read_object(payload)
    if stored.get("kind") != "production_orders_report" or stored.get("view") != prepared["view"]:
        raise ValueError("Report preparation view differs")
    return {
        "view": prepared["view"],
        "resource": {
            "schema": "managed-report-preparation-1",
            "sha256": sha256(payload).hexdigest(),
            "byte_length": len(payload),
            "data_base64": base64.b64encode(payload).decode("ascii"),
        },
    }


def configuration(root, digest):
    ordinary(root)
    if not root.is_dir() or re.fullmatch(r"[a-f0-9]{64}", digest) is None:
        raise ValueError("Invalid document configuration identity")
    payload = read_bytes(root / "request.json", MAX_CONFIGURATION)
    if sha256(payload).hexdigest() != digest:
        raise ValueError("Document configuration changed")
    # The common decoder rejects duplicate fields before strict model parsing.
    read_object(payload)
    work = DocumentWork.model_validate_json(payload)
    if work.attempt_id != root.name or work.instance_id != root.parent.name:
        raise ValueError("Document attempt directory differs")
    inputs = work.book or work.individual
    if inputs is not None and inputs.kind == "generate":
        origin = Path(inputs.origin.directory)
        ordinary(origin)
        if origin.parent != root.parent or origin.resolve(strict=True) != origin:
            raise ValueError("Individual origin is outside its enrolled workspace")
    return work


def run(root: Path, digest: str, *, standby: str | None = None) -> int:
    identity = None
    started = False
    try:
        work = configuration(root, digest)
        if standby is not None:
            book_preparation = work.book is not None and work.operation == "prepare"
            report = standby == "document" and work.schema_name == "companion-report-request-2"
            if not (book_preparation or report):
                raise ValueError("Standby received a different document operation")
        identity = work.identity(digest)
        attempt = work.attempt()
        _write(root / "started.json", {"schema": "companion-report-started-2", **identity})
        started = True
        if datetime.now(UTC) >= attempt.deadline:
            _write(
                root / "failed.json", {"schema": "companion-report-failed-2", **identity, "error": "deadline_exceeded"}
            )
            return 1
        if work.operation == "generate":
            retained = base64.b64decode(work.retained_preparation_base64, validate=True)
            if work.book is not None:
                from .book_results import generate_book

                result = generate_book(
                    attempt,
                    retained,
                    origin=Path(work.book.origin.directory),
                    directory=root,
                    renderer=work.book.checklist,
                )
            elif work.individual is not None:
                from .individual_documents import generate_individual

                result = generate_individual(
                    attempt, retained, origin=Path(work.individual.origin.directory), directory=root
                )
            else:
                result = generate_report(attempt, retained, directory=root)
        elif work.operation == "table":
            if work.individual is not None:
                from .individual_documents import calculate_individual_bom

                result = calculate_individual_bom(
                    attempt,
                    work.generation.descriptor(),
                    work.policy,
                    policy_revision=work.policy_revision,
                    directory=root,
                )
            else:
                result = calculate_table(
                    attempt,
                    work.generation.descriptor(),
                    work.policy,
                    policy_revision=work.policy_revision,
                    directory=root,
                )
        elif work.book is not None:
            from .book_documents import prepare_book
            from .book_queries import BookPreparationQuery
            from .book_results import managed_book_preparation
            from .book_templates import ApprovedBookTemplates

            query = BookPreparationQuery.model_validate_json(
                work.selection.model_dump_json(exclude={"command_id", "document_kind"})
            )
            checklist = work.book.checklist
            templates = (
                ApprovedBookTemplates(Path(checklist.templates), Path(checklist.template_manifest))
                if checklist is not None
                else None
            )
            prepared = prepare_book(
                query,
                work.generation.descriptor(),
                work.policy,
                work.book.library.descriptor() if work.book.library is not None else None,
                preparation_id=attempt.job_id,
                policy_revision=work.policy_revision,
                directory=root,
                templates=templates,
                book_plan=work.book.plan,
            )
            result = managed_book_preparation(prepared, query, root, allow_checklists=templates is not None)
        elif work.individual is not None:
            from .individual_documents import prepare_individual
            from .individual_queries import IndividualPreparationQuery
            from .individual_results import managed_individual_preparation

            query = IndividualPreparationQuery.model_validate_json(
                work.selection.model_dump_json(exclude={"command_id", "document_kind"})
            )
            prepared = prepare_individual(
                query,
                work.generation.descriptor(),
                work.policy,
                work.individual.library.descriptor() if work.individual.library is not None else None,
                preparation_id=attempt.job_id,
                policy_revision=work.policy_revision,
                directory=root,
            )
            result = managed_individual_preparation(prepared, query, root)
        else:
            prepared = prepare_report(
                attempt, work.generation.descriptor(), work.policy, policy_revision=work.policy_revision, directory=root
            )
            result = managed_preparation(prepared, root)
        validate_result(
            json.dumps(result, allow_nan=False).encode(),
            attempt.job_id,
            attempt.command,
            retained_preparation=retained if work.operation == "generate" else None,
        )
        _write(
            root / "completed.json",
            {"schema": "companion-report-completed-2", **identity, "result": result},
            MAX_COMPLETION,
        )
        return 0
    except Exception as error:
        if started:
            reason = {"table": "table_failed", "prepare": "preparation_failed", "generate": "generation_failed"}[
                work.operation
            ]
            if (
                isinstance(error, (PreparationReviewError, ReportSelectionError, ReportWorkError))
                and error.code in OPERATION_ERRORS[work.operation]
            ):
                reason = error.code
            try:
                _write(root / "failed.json", {"schema": "companion-report-failed-2", **identity, "error": reason})
            except Exception:
                pass  # Native exit and exact Job receipt remain authoritative.
        return 1


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--root", type=Path)
    mode.add_argument("--standby", type=Path)
    mode.add_argument("--document-standby", type=Path)
    parser.add_argument("--configuration-sha256")
    args = parser.parse_args()
    if args.standby or args.document_standby:
        if args.configuration_sha256 is not None:
            parser.error("standby requires a native dispatch")
        from .document_standby import await_dispatch

        slot = args.standby or args.document_standby
        return run(*await_dispatch(slot), standby="book" if args.standby else "document")
    if args.configuration_sha256 is None:
        parser.error("a configured attempt requires its digest")
    return run(args.root, args.configuration_sha256)


if __name__ == "__main__":
    raise SystemExit(main())
