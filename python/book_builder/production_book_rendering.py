"""Render Production Books exclusively from retained packet content."""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

from book_builder.book_templates import BookTemplateCapture, ChecklistConversion
from book_builder.document_artifact import pdf_resource_artifacts, pdf_resource_source
from book_builder.document_preparation import (
    book_content_request,
    captured_book_work_order_types,
    confirmed_preparation,
    restored_node,
)
from book_builder.drawing_capture import DrawingCapture
from book_builder.path_utils import compress_serials, sanitize_path_component
from pcmrp.models import AerialInfo


def _compress_serial(aerial_parts: list[str]) -> str:
    return compress_serials(aerial_parts, separator="_", empty="")


class ProductionBookRenderer:
    """Compose the Book PDF or its ordered print-group PDFs."""

    def __init__(
        self,
        make_run_dir: Callable[[str, str], str],
        *,
        fixed_pdf_name: str | None = None,
        convert_checklist: ChecklistConversion | None = None,
    ):
        self._make_run_dir = make_run_dir
        self._fixed_pdf_name = fixed_pdf_name
        self._convert_checklist = convert_checklist

    def render_prepared_book(self, resource: dict, params: dict) -> dict:
        payload = confirmed_preparation(resource, params, "production_book", book_content_request(params))
        return self.render(payload, params)

    def render(self, payload: dict, params: dict) -> dict:
        result = self._generate_production_book(params, payload)
        return {
            **result,
            "preparation_id": payload["view"]["preparation_id"],
            "accepted_warning_ids": payload["view"]["warning_ids"],
            "source": payload["view"]["source"],
        }

    @staticmethod
    def _planning_pdf_metadata(planning: dict[str, Any] | None) -> dict[str, str]:
        """Return immutable planning provenance for a generated or spooled PDF."""
        if not planning:
            return {}
        return {
            "/Subject": (
                f"Planning snapshot: {planning['snapshot_id']} | "
                f"As of: {planning['as_of_date']} | "
                f"Policy: {planning['policy_version']}"
            )
        }

    def _generate_packet_sections(self, payload: dict, run_dir: str):
        """Render retained packet inputs without reading newer source/configuration."""
        from book_builder.book_assembler import BookAssembler

        packets = [
            (
                index,
                {
                    **packet,
                    "tree": [restored_node(node) for node in packet["tree"]],
                    "infos": [AerialInfo(**info) for info in packet["infos"]],
                },
            )
            for index, packet in payload["packets"]
        ]
        captured = DrawingCapture.from_prepared(payload["drawings"])
        templates = BookTemplateCapture.from_prepared(payload["templates"], self._convert_checklist)
        work_order_types = captured_book_work_order_types(payload)
        shipout_types = payload["shipout_types"]
        forced_work_order_part_numbers = payload["request"]["forced_work_order_part_numbers"]
        section_list = []
        pdf_paths = []
        drawings_found = 0
        drawings_missing = 0
        missing_parts = []
        drawing_problems = []
        for idx, packet in packets:
            packet_units = packet["units"]
            packet_tree = packet["tree"]
            packet_infos = packet["infos"]
            packet_part_numbers = packet["part_numbers"]
            packet_wo_unit_qty = packet["wo_unit_qty"]
            cover_subtitle, cover_reference, cover_serial_numbers, top_level_bom_mode = packet["cover_options"]
            packet_type = str(packet.get("packet_type", "")).lower() or "aerial"
            packet_sales_order = str(packet.get("sales_order", "")).strip()
            packet_id = packet_sales_order or "_".join(packet_part_numbers)
            safe_packet = sanitize_path_component(
                f"{idx:02d}_{packet_type}_{packet_id}",
                fallback=f"{idx:02d}_packet",
            )
            packet_dir = os.path.join(run_dir, safe_packet)
            os.makedirs(packet_dir, exist_ok=True)

            if bool(packet.get("combined")) and packet_type in ("kit", "part_order"):
                # Avoid showing noisy first-word descriptions like "ASSY," on shared packet covers.
                for info in packet_infos:
                    info.model_prefix = ""

            shipout_title = None
            shipout_subtitle = None
            if bool(packet.get("combined")) and packet_type in ("kit", "part_order"):
                if cover_serial_numbers and cover_serial_numbers[0]:
                    shipout_title = f"SHIPOUT LIST - {cover_serial_numbers[0]}"
                elif packet_sales_order:
                    so_prefix = (
                        packet_sales_order
                        if packet_sales_order.upper().startswith("SO")
                        else f"SO {packet_sales_order}"
                    )
                    shipout_title = f"SHIPOUT LIST - {so_prefix}"
                if cover_reference:
                    shipout_subtitle = cover_reference
                elif packet_sales_order:
                    shipout_subtitle = f"Sales Order: {packet_sales_order}"

            scoped_sections = packet["scoped_sections"]

            assembler = BookAssembler(
                packet_dir,
                captured_templates=templates,
                resolve_prints=captured.resolve_many,
                part_types=payload["part_types"],
                as_of_date=payload["planning"]["as_of_date"],
            )
            packet_sections, packet_pdfs, packet_draw = assembler.generate_sections(
                packet_tree,
                packet_infos,
                sections=scoped_sections,
                work_order_types=work_order_types,
                shipout_types=shipout_types,
                forced_work_order_part_numbers=forced_work_order_part_numbers,
                cover_subtitle=cover_subtitle,
                cover_reference=cover_reference,
                cover_serial_numbers=cover_serial_numbers,
                top_level_bom_mode=top_level_bom_mode,
                shipout_title=shipout_title,
                shipout_subtitle=shipout_subtitle,
            )
            for sec in packet_sections:
                sec["unit_type"] = packet_type
                sec["unit_id"] = packet_id
                sec["unit_part_number"] = packet_part_numbers[0] if len(packet_part_numbers) == 1 else ""
                sec["unit_part_numbers"] = packet_part_numbers
                sec["parent_aerial_id"] = packet_units[0].get("parent_aerial_id", "")
                sec["sales_order"] = packet_sales_order
                sec_name = str(sec.get("name", "")).strip()
                if sec_name.lower().startswith("wo_"):
                    wo_part = sec_name[3:].strip().upper()
                    pegged_qty_map = packet_wo_unit_qty.get(wo_part, {})
                    if pegged_qty_map:
                        pegged_units = sorted(pegged_qty_map.keys())
                        sec["pegged_unit_qty_map"] = {unit: int(pegged_qty_map[unit]) for unit in pegged_units}
                        sec["unit_part_numbers"] = pegged_units
                        sec["unit_part_number"] = pegged_units[0] if len(pegged_units) == 1 else ""
            section_list.extend(packet_sections)
            pdf_paths.extend(packet_pdfs)
            drawings_found += packet_draw.get("drawings_found", 0)
            drawings_missing += packet_draw.get("drawings_missing", 0)
            missing_parts.extend(packet_draw.get("missing_part_numbers", []))
            drawing_problems.extend(packet_draw.get("drawing_problems", []))

        return (
            section_list,
            pdf_paths,
            {
                "drawings_found": drawings_found,
                "drawings_missing": drawings_missing,
                "missing_part_numbers": missing_parts,
                "drawing_problems": drawing_problems,
                "drawing_resources": captured.manifest,
                "template_resources": templates.manifest,
                "planning": payload["planning"],
            },
        )

    @staticmethod
    def _append_production_orders_report(report, run_dir, section_list, pdf_paths):
        if report is None:
            return
        from book_builder.make_report import generate_make_report

        report_path = generate_make_report(
            [],
            report["root_parts"],
            run_dir,
            output_filename="PRODUCTION_ORDERS_ALL.pdf",
            filter_needs_only=False,
            production_order_items=report["items"],
            planning_metadata=report["planning"],
        )

        section_list.append({"name": "production_orders_report", "path": report_path})
        pdf_paths.append(report_path)

    def _generate_book_pdf(self, params: dict[str, Any], payload: dict) -> Any:
        """Handle generate_book request.

        Params:
            aerials: list of part numbers.
            sales_order: optional list of SO# strings (resolves to part numbers).
            scope_mode: optional "unit_only" to generate only one targeted unit.
            unit_selector: optional selector object for unit_only mode.
            output_path: directory for the generated book.
            sections: optional dict of section toggles (e.g. {"cover": True, "checklist": False}).
                Supports "production_orders_report" to append the Production Orders report.
            work_order_types: optional list of work order type names to include.
            forced_work_order_part_numbers: optional list of part numbers to force into only this book.

        Returns the result dict from BookAssembler.assemble().
        """
        from pypdf import PdfWriter

        root_parts = payload["root_parts"]
        serial = _compress_serial(root_parts) if root_parts else "book"
        run_dir = self._make_run_dir(payload["output_dir"], serial)
        section_list, pdf_paths, draw_stats = self._generate_packet_sections(payload, run_dir)
        self._append_production_orders_report(payload["report"], run_dir, section_list, pdf_paths)

        # Merge all generated section PDFs into one packet.
        filename = self._fixed_pdf_name or f"BOOK_{sanitize_path_component('_'.join(root_parts), fallback='book')}.pdf"
        book_path = os.path.join(run_dir, filename)
        writer = PdfWriter()
        artifacts = pdf_resource_artifacts(draw_stats["drawing_resources"])
        template_resources = draw_stats.get("template_resources")
        if template_resources is not None:
            artifacts.update(pdf_resource_artifacts(template_resources))
        # Record the actual contribution of each section while merging. A checklist
        # can already contain an audit sheet, so neither filenames nor totals suffice.
        section_page_counts = []
        for section, p in zip(section_list, pdf_paths, strict=True):
            if section["path"] != p:
                raise ValueError("Book section order differs from its PDF inputs")
            start = len(writer.pages)
            writer.append(pdf_resource_source(p, artifacts))
            section_page_counts.append(len(writer.pages) - start)
        planning = draw_stats.get("planning")
        planning_pdf_metadata = self._planning_pdf_metadata(planning)
        if planning_pdf_metadata:
            writer.add_metadata(planning_pdf_metadata)
        with open(book_path, "wb") as f:
            writer.write(f)

        # Clean up intermediates generated under this run directory.
        run_dir_abs = os.path.abspath(run_dir)
        for p in pdf_paths:
            if p in artifacts:
                continue
            if not os.path.exists(p):
                continue
            if os.path.abspath(p) == os.path.abspath(book_path):
                continue
            if Path(p).resolve().is_relative_to(Path(run_dir_abs).resolve()):
                try:
                    os.remove(p)
                except OSError:
                    pass

        # E10-S11: Copy to shared output path if configured
        shared_path = payload["shared_output_path"]
        shared_copy = None
        if shared_path and os.path.isdir(shared_path):
            import shutil

            shared_run_dir = os.path.join(shared_path, os.path.basename(run_dir))
            os.makedirs(shared_run_dir, exist_ok=True)
            if os.path.isfile(book_path):
                dest = os.path.join(shared_run_dir, os.path.basename(book_path))
                shutil.copy2(book_path, dest)
                shared_copy = dest

        return {
            "output_path": book_path,
            "shared_copy": shared_copy,
            "sections": section_list,
            "section_page_counts": section_page_counts,
            "drawings_found": draw_stats.get("drawings_found", 0),
            "drawings_missing": draw_stats.get("drawings_missing", 0),
            "missing_part_numbers": draw_stats.get("missing_part_numbers", []),
            "drawing_problems": draw_stats.get("drawing_problems", []),
            "drawing_resources": draw_stats["drawing_resources"],
            "template_resources": template_resources,
            "planning": planning,
        }

    def _generate_production_book(self, params: dict[str, Any], payload: dict) -> dict[str, Any]:
        """Generate a Production Book PDF or its ordered physical-print groups.

        Staple groups:
        - WO + subsequent drawings -> stapled together
        - shipout_list + subsequent shipout_bom_* -> stapled together
        - checklist_* -> stapled
        - production_orders_report -> stapled
        - Everything else -> loose (no staple)

        Params:
            aerials: list of part numbers
            sections: optional dict of section toggles
            forced_work_order_part_numbers: optional list of part numbers to force into only this book
            printer_name: printer queue name
            copies: number of copies (default 1)
            staple_position: staple position for stapled groups (default "StapleTopLeft")
            staple: master staple toggle (default True). When False, all
                groups print without stapling.

        Returns ordered, generated print-group PDFs without submitting them to
        the spooler. ProductionOperations owns durable submission and recovery.
        """
        import tempfile

        from pypdf import PdfReader, PdfWriter

        if str(params.get("delivery_mode", "pdf")).strip().lower() == "pdf":
            return self._generate_book_pdf(params, payload)

        root_parts = payload["root_parts"]
        serial = _compress_serial(root_parts) if root_parts else "book"
        run_dir = self._make_run_dir(payload["output_dir"], serial)
        section_list, pdf_paths, draw_stats = self._generate_packet_sections(payload, run_dir)
        self._append_production_orders_report(payload["report"], run_dir, section_list, pdf_paths)

        artifacts = pdf_resource_artifacts(draw_stats["drawing_resources"])
        template_resources = draw_stats.get("template_resources")
        if template_resources is not None:
            artifacts.update(pdf_resource_artifacts(template_resources))

        # --- Build ordered print jobs (preserving section sequence) ---
        # Each job: {"paths": [...], "staple": bool}
        print_jobs: list[dict[str, Any]] = []
        current_loose: list[tuple[str, str]] = []  # consecutive (path, name) pages
        current_group: list[tuple[str, str]] | None = None

        def _append_print_job(entries: list[tuple[str, str]], *, staple: bool):
            print_jobs.append(
                {
                    "paths": [path for path, _name in entries],
                    "section_names": [name for _path, name in entries],
                    "staple": staple,
                }
            )

        def _flush_loose():
            if current_loose:
                _append_print_job(current_loose, staple=False)
                current_loose.clear()

        def _flush_stapled():
            nonlocal current_group
            if current_group:
                _append_print_job(current_group, staple=True)
            current_group = None

        for sec in section_list:
            name = sec["name"]
            path = sec["path"]

            if name.startswith("wo_"):
                # Flush loose pages, flush prior staple group, start new WO group
                _flush_loose()
                _flush_stapled()
                current_group = [(path, name)]
            elif name.startswith("drawing_") and current_group is not None:
                current_group.append((path, name))
            elif name == "shipout_list":
                _flush_loose()
                _flush_stapled()
                current_group = [(path, name)]
            elif name.startswith("shipout_bom_") and current_group is not None:
                current_group.append((path, name))
            elif name == "production_orders_report":
                _flush_loose()
                _flush_stapled()
                current_group = [(path, name)]
            elif name.startswith("checklist_"):
                _flush_loose()
                _flush_stapled()
                current_group = [(path, name)]
            else:
                # Flush any pending staple group, accumulate loose page
                _flush_stapled()
                current_loose.append((path, name))

        # Flush remainders
        _flush_stapled()
        _flush_loose()

        # --- Materialize durable print-group PDFs in order ---
        generated_print_jobs: list[dict[str, Any]] = []

        def _merge_pdfs(paths: list[str]) -> str:
            writer = PdfWriter()
            for p in paths:
                reader = PdfReader(pdf_resource_source(p, artifacts))
                for page in reader.pages:
                    writer.add_page(page)
            planning_pdf_metadata = self._planning_pdf_metadata(draw_stats.get("planning"))
            if planning_pdf_metadata:
                writer.add_metadata(planning_pdf_metadata)
            fd, tmp = tempfile.mkstemp(suffix=".pdf", dir=run_dir)
            os.close(fd)
            with open(tmp, "wb") as f:
                writer.write(f)
            return tmp

        for index, job in enumerate(print_jobs, start=1):
            merged = _merge_pdfs(job["paths"])
            generated_print_jobs.append(
                {
                    "output_path": merged,
                    "document_name": f"Production Book group {index} of {len(print_jobs)}",
                    "section_names": job["section_names"],
                    "staple": job["staple"],
                }
            )

        # Cleanup section PDFs after the durable group artifacts are complete.
        run_dir_abs = os.path.abspath(run_dir)
        for p in pdf_paths:
            if p in artifacts:
                continue
            if os.path.exists(p) and Path(p).resolve().is_relative_to(Path(run_dir_abs).resolve()):
                try:
                    os.remove(p)
                except OSError:
                    pass

        stapled_count = sum(1 for j in print_jobs if j["staple"])
        loose_count = sum(1 for j in print_jobs if not j["staple"])
        return {
            "print_jobs": generated_print_jobs,
            "drawing_problems": draw_stats.get("drawing_problems", []),
            "drawing_resources": draw_stats["drawing_resources"],
            "template_resources": template_resources,
            "stapled_groups": stapled_count,
            "loose_sections": loose_count,
            "planning": draw_stats.get("planning"),
            "message": (
                f"Prepared {len(generated_print_jobs)} print jobs ({stapled_count} stapled, {loose_count} loose)"
            ),
        }
