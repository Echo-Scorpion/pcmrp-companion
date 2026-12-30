"""Stage the original drawings selected from an admitted library generation."""

from pathlib import Path
from uuid import uuid4

from book_builder.document_artifact import ArtifactError, valid_pdf_description
from book_builder.drawing_capture import DrawingCapture
from book_builder.pilot.enrollment_files import write_new
from book_builder.production_catalog import DrawingProblem, PrintResolution, print_exclusion
from book_builder.retained_bytes import retain_bytes

from .library_catalog import LibraryCatalog


def _resolve_document(library, retain):
    """Match one pinned Catalog and open only unique, included original PDFs."""
    selected_files = {}

    def resolve(parts):
        parts = tuple(parts)
        matches = {}
        if library is not None:
            matches = LibraryCatalog.capture_document(
                library,
                ((part.part_number.upper(), part.print_file) for part in parts if print_exclusion(part) is None),
                selected_files,
                retain,
            )
        results = []
        for part in parts:
            number = part.part_number.upper()
            exclusion = print_exclusion(part)
            if exclusion is not None:
                results.append(PrintResolution(number, exclusion=exclusion))
                continue
            if library is None:
                results.append(PrintResolution(number, problems=(DrawingProblem(number, "root_unavailable"),)))
                continue
            drawings = matches[number, part.print_file]
            if not drawings:
                reason = "custom_file_missing" if part.print_file else "no_association"
                filename = part.print_file if part.print_file else ""
                results.append(PrintResolution(number, problems=(DrawingProblem(number, reason, filename),)))
                continue
            results.append(
                PrintResolution(number, files=tuple(selected_files[drawing.item_id] for drawing in drawings))
            )
        return tuple(results)

    return resolve


def selected_prints(library, directory):
    """Stage originals for the individual Work Order capture."""
    staging = directory / "selected-originals"
    created = False

    def stage(_record, data):
        nonlocal created
        if not created:
            staging.mkdir()  # Never adopt a prior attempt's staging directory.
            created = True
        target = staging / (uuid4().hex + ".pdf")
        write_new(target, data)
        return str(target)

    return _resolve_document(library, stage)


def capture_book_drawings(library, parts, run_dir):
    """Copy each hash-verified library PDF directly into the private Book.

    Library publication already measured the pages of these exact bytes. Book
    sealing flushes and rechecks the final files, and generation verifies their
    page geometry before use, including for preparations saved by older releases.
    """
    files = []
    destination = Path(run_dir) / "drawing_resources"

    def retain(record, data):
        if not valid_pdf_description(record["artifact"]):
            raise ArtifactError("Invalid published drawing page description")
        if not files:
            destination.mkdir()
        artifact = {**record["artifact"], "artifact_id": uuid4().hex}
        path = retain_bytes(data, artifact, destination, "pdf")
        files.append({"source": record["relativePath"], "path": path, "artifact": artifact})
        return path

    unique = tuple(dict.fromkeys(parts))
    selected = _resolve_document(library, retain)(unique)
    return DrawingCapture.from_selections(zip(unique, selected, strict=True), files)
