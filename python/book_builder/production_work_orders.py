"""Individual packet composition shared by desktop Documents and owned service work.

Manual quantities, retained drawings and packet order keep one implementation.
The caller owns the Planning operation and source/output adapters.
"""

import os
from dataclasses import asdict
from pathlib import Path
from uuid import UUID

from book_builder.document_artifact import pdf_resource_artifacts, pdf_resource_source
from book_builder.document_drawing import print_part
from book_builder.document_preparation import (
    confirmed_preparation,
    individual_content_request,
    preparation_view,
    prepared_node,
    restored_node,
    retain_preparation,
)
from book_builder.drawing_capture import DrawingCapture
from book_builder.production_catalog import DrawingProblem, PrintResolution
from book_builder.work_order_requirements import capture_manual_requirements
from pcmrp.models import BomNode


class IndividualDocuments:
    def __init__(self, *, capture_inputs, planning_metadata, resolve_prints, resolve_output_dir, make_run_dir):
        self._individual_inputs = capture_inputs
        self._planning_metadata = planning_metadata
        self._resolve_prints = resolve_prints
        self._resolve_output_dir = resolve_output_dir
        self._make_run_dir = make_run_dir

    def prepare(self, params: dict, preparation_id: str) -> dict:
        """Retain the actual inputs and resources before showing their warning."""
        base_dir = self._resolve_output_dir(params)
        run_dir = self._make_run_dir(base_dir, "prepared_work_orders")
        prepared, skipped = self._individual_inputs(params["items"])
        parts = tuple(print_part(root) for _, _, root in prepared)
        captured = DrawingCapture(parts, lambda parts: self._resolve_prints(parts, params), run_dir)
        resolutions = captured.resolve_many(parts)
        metadata = self._planning_metadata()
        view = preparation_view(preparation_id, resolutions, metadata["source"])
        payload = {
            "version": 1,
            "kind": "individual_work_order",
            "request": individual_content_request(params),
            "view": view,
            "output_dir": base_dir,
            "planning": metadata["planning"],
            "packets": [
                {"part_number": part, "qty": qty, "root": prepared_node(root), "drawing": asdict(resolution)}
                for (part, qty, root), resolution in zip(prepared, resolutions, strict=True)
            ],
            "skipped": skipped,
            "drawing_resources": captured.manifest,
        }
        return {"view": view, "resource": retain_preparation(payload, Path(run_dir))}

    def render(self, resource: dict, params: dict) -> dict:
        return render_work_orders(resource, params, make_run_dir=self._make_run_dir)


def packet_reference(document_job_id: UUID, packet_number: int) -> str:
    """Public lookup, stable across reprints. Only a generated document has this identity."""
    if not document_job_id.int or not 1 <= packet_number <= 500:
        raise ValueError("Invalid Work Order sheet identity")
    digits = document_job_id.hex.upper()
    groups = "-".join(digits[i : i + 8] for i in range(0, 32, 8))
    return f"WO-{groups}-{packet_number:03d}"


def render_work_orders(resource: dict, params: dict, *, make_run_dir, document_job_id: UUID | None = None) -> dict:
    """Render retained inputs without entering a fresh Planning operation."""
    payload = confirmed_preparation(resource, params, "individual_work_order", individual_content_request(params))
    view = payload["view"]
    prepared = [(packet["part_number"], packet["qty"], restored_node(packet["root"])) for packet in payload["packets"]]
    resolutions = [
        PrintResolution(
            part_number=packet["drawing"]["part_number"],
            files=tuple(packet["drawing"]["files"]),
            exclusion=packet["drawing"]["exclusion"],
            problems=tuple(DrawingProblem(**problem) for problem in packet["drawing"]["problems"]),
        )
        for packet in payload["packets"]
    ]
    run_dir = make_run_dir(payload["output_dir"], "work_orders")
    result = _render_individual_packets(
        prepared,
        payload["skipped"],
        resolutions,
        payload["drawing_resources"],
        run_dir,
        payload["planning"]["as_of_date"],
        document_job_id,
    )
    return {
        **result,
        "preparation_id": view["preparation_id"],
        "preparation_resource": resource,
        "accepted_warning_ids": view["warning_ids"],
        "source": view["source"],
        "planning": payload["planning"],
    }


def _render_individual_packets(prepared, skipped, resolutions, drawing_resources, run_dir, as_of_date, document_job_id):
    from pypdf import PdfReader, PdfWriter

    from book_builder.pdf_generator import generate_standalone_work_order

    artifacts = pdf_resource_artifacts(drawing_resources)
    packets = []
    drawing_problems = []
    for (part_number, qty, root), resolution in zip(prepared, resolutions, strict=True):
        # Generate work order PDF
        wo_path = generate_standalone_work_order(
            root,
            qty=qty,
            output_dir=run_dir,
            as_of_date=as_of_date,
            reference=packet_reference(document_job_id, len(packets) + 1) if document_job_id is not None else None,
        )

        # Find and append drawing
        drawing_result = resolution.files
        has_drawing = bool(drawing_result)
        drawing_problems.extend(asdict(problem) for problem in resolution.problems)

        if drawing_result:
            # Merge work order + drawing into one PDF
            drawing_pages = drawing_result
            writer = PdfWriter()

            # Add work order pages
            wo_reader = PdfReader(wo_path)
            for page in wo_reader.pages:
                writer.add_page(page)

            # Add drawing pages
            for dp in drawing_pages:
                dr = PdfReader(pdf_resource_source(dp, artifacts))
                for page in dr.pages:
                    writer.add_page(page)

            # Overwrite the work order file with merged version
            with open(wo_path, "wb") as f:
                writer.write(f)

        packets.append(
            {
                "part_number": part_number,
                "qty": qty,
                "output_path": wo_path,
                "has_drawing": has_drawing,
                "drawing_exclusion": resolution.exclusion,
                "drawing_problems": [asdict(problem) for problem in resolution.problems],
            }
        )

    # Merge all packets into a single PDF (like book builder)
    merged_path = ""
    if packets:
        merged_writer = PdfWriter()
        for pkt in packets:
            pkt_reader = PdfReader(pkt["output_path"])
            for page in pkt_reader.pages:
                merged_writer.add_page(page)
        merged_path = os.path.join(run_dir, "WORK_ORDERS.pdf")
        with open(merged_path, "wb") as f:
            merged_writer.write(f)

    result = {
        "packets": packets,
        "merged_path": merged_path,
        "drawing_problems": drawing_problems,
        "drawing_resources": drawing_resources,
    }
    if skipped:
        result["skipped"] = skipped
    return result


def capture_individual_inputs(reader, planning, items):
    """Build the same classified manual roots for preflight and rendering."""
    from book_builder.bom_exploder import BomExploder
    from pcmrp.classifier import classify_bom_node

    snapshot = planning.capture()
    exploder = BomExploder(reader, snapshot.configuration, ref_date=snapshot.as_of_date, sourcing=snapshot.sourcing)

    overrides = {row["part_number"].upper(): row for row in snapshot.configuration.list_overrides()}
    valid_types = {pt["name"].upper() for pt in snapshot.configuration.list_part_types()}

    prepared = []
    skipped = []
    for item in items:
        part_number = str(item.get("part_number", "")).strip().upper()
        if not part_number:
            skipped.append({"part_number": "", "reason": "Missing part number"})
            continue
        qty = int(item.get("qty", 1))

        part = reader.get_part(part_number) or {}
        if not part:
            skipped.append({"part_number": part_number, "reason": "Part not found"})
            continue

        # Explode BOM — returns list of child nodes, not the root.
        # Empty children are still valid for standalone work orders.
        children = exploder.explode_descriptive(part_number)

        # Build root BomNode from part master data with proper classification
        root = BomNode(
            part_number=part_number,
            description=str(part.get("DESCRIPT", "")).strip(),
            model_no=str(part.get("MODEL_NO", "") or part.get("MODELNO", "")).strip(),
            rev_level=str(part.get("REV_LEVEL", "") or part.get("REVLEVEL", "")).strip(),
            level=0,
            qty_per=1.0,
            qty_required=float(qty),
            on_hand=float(part.get("ONHAND", 0) or 0),
            effective_available=float(part.get("ONHAND", 0) or 0),
            part_assy=str(part.get("PART_ASSY", "A")).strip(),
            locate=str(part.get("LOCATE", "")).strip(),
            uom=str(part.get("UOM", "")).strip(),
            item_number="0000",
            refdesmemo="",
            net_needed=0.0,
            children=children,
        )
        root.retain_sourcing(snapshot.sourcing.get(part_number))
        classify_bom_node(root, part, overrides, valid_types)
        capture_manual_requirements(root, qty)

        prepared.append((part_number, qty, root))
    return prepared, skipped


def individual_planning_metadata(planning, reader, *, offline):
    """Read freshness after drawing capture while the same Planning capture is held."""
    return {
        "source": {"last_load": planning.source_time, "is_stale": reader.is_stale(), "offline": offline},
        "planning": {
            "snapshot_id": planning.snapshot_id,
            "as_of_date": planning.as_of_date,
            "policy_version": planning.policy.version,
            "source_time": planning.source_time,
        },
    }
