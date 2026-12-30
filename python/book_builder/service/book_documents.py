"""Private Production Book replay using an admitted preparation and owned paths."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from typing import Literal
from uuid import UUID

from book_builder.book_templates import BookTemplateCapture, ChecklistConversion
from book_builder.contract_json import read_object
from book_builder.document_artifact import ArtifactError, describe_pdf_bytes
from book_builder.document_preparation import book_content_request, confirm_preparation_payload
from book_builder.pilot.enrollment_files import ordinary, read_bytes
from book_builder.production_book import ProductionBookPlan, capture_book_resources
from book_builder.production_book_planning import plan_book_unit_trees
from book_builder.production_book_rendering import ProductionBookRenderer
from book_builder.production_planning_service import ProductionPlanning
from book_builder.production_selections import ProductionSelections
from book_builder.retained_bytes import matches_bytes, valid_byte_description
from pcmrp.source_generation import PreparedSourceGeneration

from .book_plan import unpack_book_plan
from .book_queries import BookPreparationQuery
from .book_templates import MAX_TEMPLATE_BYTES, ApprovedBookTemplates
from .document_drawings import capture_book_drawings
from .library_resources import MAX_GENERATION_BYTES, MAX_ITEMS, PreparedLibraryGeneration
from .policy_values import PolicyValues
from .report_results import MAX_PREPARATION
from .report_work import MAX_PDF_BYTES


def plan_book_content(query, reader, planning):
    """Calculate the same complete Book in a dedicated or an already verified reader."""
    selections = ProductionSelections(reader, planning)

    def resolve_units(params):
        units = selections.book_units(params)
        if query.aerials and any(reader.get_part(part) is None for part in query.aerials):
            raise ValueError("A selected Book root is unavailable")
        if query.sales_order and set(query.sales_order) != {unit["sales_order"] for unit in units}:
            raise ValueError("A selected Book Sales Order is unavailable")
        return units

    def plan_trees(units):
        from .bom_packet_basis import capture_book_basis

        snapshot = planning.capture()
        plan, trees = plan_book_unit_trees(
            reader, snapshot, units, retained_lines=planning.current_book_lines(snapshot)
        )
        capture_book_basis(units, plan["selections"], snapshot)
        return plan, trees

    builder = ProductionBookPlan(
        source_reader=lambda: reader,
        source_offline=lambda: False,
        planning=planning,
        resolve_book_units=resolve_units,
        plan_book_unit_trees=plan_trees,
        plan_production_order_items=planning.production_orders,
    )
    return builder.plan_content(query.content(), require_all_units=True)


def prepare_book(
    query: BookPreparationQuery,
    generation: PreparedSourceGeneration,
    policy: PolicyValues | None,
    library: PreparedLibraryGeneration | None,
    *,
    preparation_id: UUID,
    policy_revision: int,
    directory: Path,
    templates: ApprovedBookTemplates | None,
    book_plan: str | None = None,
) -> dict:
    """Capture Book inputs from the service's pinned read-only generations."""
    if not isinstance(query, BookPreparationQuery):
        raise ValueError("A Book preparation selection is required")
    query = BookPreparationQuery.model_validate_json(query.model_dump_json())
    library_identity = (
        (library.resource.resource_id, library.generation_id)
        if isinstance(library, PreparedLibraryGeneration)
        else None
    )
    requested_library = (query.library.resource_id, query.library.generation_id) if query.library is not None else None
    if (
        not isinstance(generation, PreparedSourceGeneration)
        or (not isinstance(policy, PolicyValues) and not (policy is None and book_plan is not None))
        or type(policy_revision) is not int
        or policy_revision != query.policy_revision
        or generation.generation_id != query.generation_id
        or not isinstance(preparation_id, UUID)
        or not preparation_id.int
        or (library is not None and library_identity is None)
        or library_identity != requested_library
    ):
        raise ValueError("Book preparation basis differs from its admitted inputs")
    ordinary(directory)
    if not directory.is_dir():
        raise ValueError("An owned Book workspace is required")
    input_roots = [generation.directory]
    if library is not None:
        input_roots.append(library.directory)
    if templates is not None:
        if not isinstance(templates, ApprovedBookTemplates):
            raise ValueError("An approved Book template source is required")
        input_roots.extend((templates.directory, templates.manifest))
    if any(directory.is_relative_to(path) or path.is_relative_to(directory) for path in input_roots):
        raise ValueError("Book work must be outside retained input locations")
    if book_plan is None:
        with generation.open_reader() as (reader, purchases):
            planning = ProductionPlanning(
                snapshot_reader=reader,
                inputs=policy.inputs(),
                as_of=query.business_date,
                source_purchase_supply=purchases,
            )
            content = plan_book_content(query, reader, planning)
    else:
        content = unpack_book_plan(book_plan, query)
    run = directory / "capture"
    run.mkdir()

    def capture_templates(run_dir, *, checklist_models, include_shortage):
        originals = None
        if templates is not None and query.sections.checklist is not False:
            originals = templates.selected(checklist_models)
        return BookTemplateCapture(
            None,
            run_dir,
            checklist_models=checklist_models,
            include_shortage=include_shortage,
            verified_checklists=originals,
        )

    return capture_book_resources(
        content,
        preparation_id.hex,
        base_dir=str(directory),
        run_dir=str(run),
        capture_templates=capture_templates,
        capture_drawings=lambda parts, run: capture_book_drawings(library, parts, run),
        shared_output_path=None,
        overlap_resources=library is not None and templates is not None and bool(content["checklist_models"]),
    )


def _verify_resources(manifest, references, *, origin, folder, verify_pages, flush, docx_paths=frozenset()):
    files = manifest["files"]
    if manifest["version"] != 1 or len(files) > MAX_ITEMS:
        raise ValueError("Unsupported retained Book resource manifest")
    rows = {row["path"]: row for row in files}
    if len(rows) != len(files) or rows.keys() != references:
        raise ValueError("Retained Book resource manifest differs from its selections")

    total_bytes = 0
    selected = []
    for path, row in rows.items():
        format_name = row.get("format", "pdf")
        if format_name not in {"docx", "pdf"} or (format_name == "docx" and path not in docx_paths):
            raise ValueError("The service has no admitted renderer for the selected Production Checklist")
        artifact = row["artifact"]
        limit = MAX_TEMPLATE_BYTES if format_name == "docx" else MAX_PDF_BYTES
        if (
            not valid_byte_description(artifact)
            or artifact["byte_length"] > limit
            or (format_name == "docx" and artifact.get("format") != "docx")
        ):
            raise ValueError("Invalid retained Book PDF identity")
        total_bytes += artifact["byte_length"]
        if total_bytes > MAX_GENERATION_BYTES:
            raise ValueError("Retained Book PDF resources exceed their size limit")
        target = Path(path)
        if (
            not target.is_relative_to(origin)
            or len(target.relative_to(origin).parts) != 3
            or target.parent.name != folder
            or target.name != f"{artifact['artifact_id']}.{format_name}"
        ):
            raise ValueError("Retained Book resource is outside its owned capture directory")
        selected.append((target, artifact, format_name))

    def verify(entry):
        target, artifact, format_name = entry
        data = read_bytes(target, artifact["byte_length"], flush=flush)
        if not matches_bytes(data, artifact):
            raise ArtifactError("Retained Book PDF changed")
        if verify_pages and format_name == "pdf":
            pdf = describe_pdf_bytes(data)
            if pdf["page_count"] != artifact.get("page_count") or pdf["page_sizes"] != artifact.get("page_sizes"):
                raise ArtifactError("Retained Book PDF page description changed")

    if len(selected) >= 4 and not verify_pages:
        # File validation/flush is independent after all path and size bounds
        # are checked. Each task retains at most one admitted original.
        with ThreadPoolExecutor(max_workers=4) as pool:
            for _ in pool.map(verify, selected):
                pass
    else:
        for entry in selected:
            verify(entry)
    return rows


def verify_book_resources(payload, origin, *, verify_pages=False, flush=False, allow_checklists=False):
    """Bind only the selected retained resources to the preparation's owned origin."""
    if payload["output_dir"] != str(origin):
        raise ValueError("Retained Book input directory differs")
    checks = {"origin": origin, "verify_pages": verify_pages, "flush": flush}
    drawings, templates = payload["drawings"], payload["templates"]
    drawing_paths = {path for selection in drawings["selections"] for path in selection["resolution"]["files"]}
    _verify_resources(drawings["manifest"], drawing_paths, folder="drawing_resources", **checks)

    if templates["checklists"].keys() != templates["audits"].keys():
        raise ValueError("Retained Book template models differ")
    selected = [selection["resource"] for selection in templates["checklists"].values()]
    selected.extend(resource for resource in templates["audits"].values() if resource is not None)
    template_paths = {row["path"] for row in selected}
    if templates["shortage_path"] is not None:
        template_paths.add(templates["shortage_path"])
    docx_paths = (
        {selection["resource"]["path"] for selection in templates["checklists"].values()}
        if allow_checklists
        else frozenset()
    )
    rows = _verify_resources(
        templates["manifest"], template_paths, folder="template_resources", docx_paths=docx_paths, **checks
    )
    if any(rows[row["path"]] != row for row in selected):
        raise ValueError("Retained Book template identity differs from its manifest")


def render_retained_book(
    retained: bytes,
    *,
    preparation_sha256: str,
    confirmation: dict,
    origin: Path,
    directory: Path,
    delivery_mode: Literal["pdf", "print"],
    convert_checklist: ChecklistConversion | None = None,
) -> dict:
    """Compose verified originals inside a fresh attempt, without submitting print jobs.

    The service must obtain the preparation digest and origin from its durable
    preparation result. Confirmation and embedded paths grant no file access.
    """
    for root in (origin, directory):
        ordinary(root)
        if not root.is_dir():
            raise ValueError("An owned Book workspace is required")
    if origin.is_relative_to(directory) or directory.is_relative_to(origin):
        raise ValueError("Book generation requires a separate attempt directory")
    if delivery_mode not in {"pdf", "print"}:
        raise ValueError("Invalid Book delivery mode")
    if not 1 <= len(retained) <= MAX_PREPARATION or sha256(retained).hexdigest() != preparation_sha256:
        raise ValueError("Retained Book preparation changed")
    payload = confirm_preparation_payload(
        read_object(retained), confirmation, "production_book", book_content_request(confirmation)
    )
    if (
        payload["output_dir"] != str(origin)
        or payload["shared_output_path"]
        or payload["request"]["output_path"]
        or payload["request"]["drawings_path"]
    ):
        raise ValueError("Retained Book output or source is outside its owned attempt")
    verify_book_resources(payload, origin, verify_pages=True, allow_checklists=convert_checklist is not None)

    def make_run_dir(_base, _label):
        run = directory / "book"
        run.mkdir()
        return str(run)

    result = ProductionBookRenderer(
        make_run_dir, fixed_pdf_name="BOOK.pdf", convert_checklist=convert_checklist
    ).render(payload, {"delivery_mode": delivery_mode})
    originals = [result] if delivery_mode == "pdf" else result["print_jobs"]
    if not originals:
        raise ValueError("The selected Book sections produce no printable pages")
    for original in originals:
        path = Path(original["output_path"])
        if path.parent != directory / "book":
            raise ValueError("Generated Book PDF escaped its attempt directory")
        original["artifact"] = describe_pdf_bytes(read_bytes(path, MAX_PDF_BYTES))
    return result
