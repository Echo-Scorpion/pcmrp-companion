"""Assembles all generated PDFs into a complete book in the correct section order.

Section order:
1. Cover page (book label)
2. Shortage list (blank template)
3. Shipout list (shipping list)
4. Production checklist
5. Top Level BOM (one per aerial for multi-aerial)
6. Expanded BOMs (full recursive BOM for each level-1 assembly)
7. Work orders by type (dynamic from registry)
8. BOM comments
"""

import json
import logging
import os
from dataclasses import asdict
from io import BytesIO

from pypdf import PdfReader, PdfWriter

from book_builder.book_templates import audit_template, shortage_template
from book_builder.checklist_manager import ChecklistManager
from book_builder.document_drawing import print_part
from book_builder.path_utils import sanitize_path_component
from book_builder.pdf_generator import (
    generate_blank_shortage_template,
    generate_bom_comments,
    generate_cover_page,
    generate_expanded_bom,
    generate_master_bom,
    generate_section_divider,
    generate_shipout_bom,
    generate_shipout_list,
    generate_work_order,
)
from book_builder.production_catalog import PrintResolver
from pcmrp.db import DatabaseBackend
from pcmrp.models import AerialInfo, BomNode, book_work_order_groups, flatten_bom_nodes, resolve_work_order_types

logger = logging.getLogger("sidecar")


class BookAssembler:
    def __init__(
        self,
        output_dir: str,
        templates_path: str | None = None,
        drawings_path: str | None = None,
        company_name: str = "UTEM",
        db: DatabaseBackend | None = None,
        resolve_prints=None,
        captured_templates=None,
        part_types: list[dict] | None = None,
        as_of_date: str | None = None,
    ):
        self.output_dir = output_dir
        self.templates_path = templates_path
        self._captured_templates = captured_templates
        self._resolve_prints = resolve_prints or PrintResolver(drawings_path).resolve_many
        self.company_name = company_name
        self._db = db
        self._part_types = part_types
        self._as_of_date = as_of_date

    def _load_part_types(self) -> list[dict] | None:
        """Standalone callers can omit the registry. A supplied empty registry disables all types."""
        if self._part_types is not None:
            return self._part_types
        if not self._db:
            return None
        try:
            return self._db.list_part_types()
        except Exception as e:
            logger.info(json.dumps({"event": "part_types_load_error", "error": str(e)}))
            return []

    def generate_sections(
        self,
        bom_tree: list[BomNode],
        aerials: list[AerialInfo],
        sections=None,
        work_order_types=None,
        shipout_types=None,
        forced_work_order_part_numbers: list[str] | set[str] | None = None,
        cover_subtitle: str = "PRODUCTION BOOK",
        cover_reference: str | None = None,
        cover_serial_numbers: list[str] | None = None,
        top_level_bom_mode: str = "master",
        shipout_title: str | None = None,
        shipout_subtitle: str | None = None,
    ):
        """Generate all section PDFs without merging.

        Args:
            bom_tree: List of top-level BomNode trees.
            aerials: List of AerialInfo for the selected aerials.
            sections: Optional dict controlling which sections to include.
            work_order_types: Optional list of work order type names.
            shipout_types: Optional list of part type names for shipout filtering.
            forced_work_order_part_numbers: Optional list of part numbers to force into this book only.

        Returns:
            tuple of (section_list, pdf_paths, drawing_stats_dict)
            where drawing_stats_dict = {"drawings_found": int, "drawings_missing": int}
        """
        primary = aerials[0]
        section_list = []
        pdf_paths = []

        def _include(key, default=True):
            return sections is None or sections.get(key, default)

        # Pre-load part types once for all sections that need them
        all_part_types = self._load_part_types()

        # 1. Cover page (book label)
        if _include("cover"):
            serial_numbers = (
                cover_serial_numbers if cover_serial_numbers is not None else [a.part_number for a in aerials]
            )
            customer_name = primary.customer_name
            path = generate_cover_page(
                serial_numbers,
                customer_name,
                self.output_dir,
                model_prefix=primary.model_prefix,
                sales_order=primary.sales_order,
                book_subtitle=cover_subtitle,
                reference_line=cover_reference,
                as_of_date=self._as_of_date,
            )
            section_list.append({"name": "cover", "path": path})
            pdf_paths.append(path)

        # 2. Shortage list (blank template)
        if _include("shortage"):
            serial_numbers = [a.part_number for a in aerials]
            path = self._add_shortage_section(self.output_dir, serial_numbers=serial_numbers)
            section_list.append({"name": "shortage_list", "path": path})
            pdf_paths.append(path)

        # 3. Shipout list (shipping list) + single-level BOMs for shipout assemblies
        if _include("shipout"):
            all_flat = flatten_bom_nodes(bom_tree)
            shipout_type_set = self._resolve_shipout_types(shipout_types, all_part_types)
            if shipout_type_set is not None:
                shipout_nodes = [n for n in all_flat if self._match_type(n, shipout_type_set)]
            else:
                from pcmrp.shipout import is_shipout

                shipout_nodes = [n for n in all_flat if is_shipout(n.description)]

            path = generate_shipout_list(
                bom_tree,
                primary,
                self.output_dir,
                shipout_nodes=shipout_nodes,
                title_override=shipout_title,
                subtitle_override=shipout_subtitle,
            )
            section_list.append({"name": "shipout_list", "path": path})
            pdf_paths.append(path)
            # Generate single-level BOMs for shipout items that are assemblies
            shipout_assemblies = [n for n in shipout_nodes if n.part_assy == "A" and n.children]
            for index, sa in enumerate(shipout_assemblies, start=1):
                bom_path = generate_shipout_bom(sa, self.output_dir, filename_suffix=str(index))
                section_list.append({"name": f"shipout_bom_{sa.part_number}", "path": bom_path})
                pdf_paths.append(bom_path)

        # 4. Production checklist (if templates available)
        #    If an audit checklist PDF also exists, merge both into a combined document.
        if _include("checklist") and (self._captured_templates or self.templates_path):
            checklist_mgr = self._captured_templates or ChecklistManager(self.templates_path)
            for aerial in aerials:
                checklist_path = checklist_mgr.fill_checklist(aerial.model_prefix, aerial.part_number, self.output_dir)
                if checklist_path:
                    merged = self._merge_with_audit_checklist(checklist_path, aerial.model_prefix, aerial.part_number)
                    final_path = merged or checklist_path
                    section_list.append({"name": f"checklist_{aerial.part_number}", "path": final_path})
                    pdf_paths.append(final_path)

        # 5. Top Level BOM — one per aerial for multi-aerial
        if _include("top_level_bom"):
            if top_level_bom_mode == "root_expanded":
                top_level_pdfs = self._generate_root_expanded_boms(bom_tree, self.output_dir)
                for part_number, path in top_level_pdfs:
                    section_list.append({"name": f"top_level_bom_{part_number}", "path": path})
                    pdf_paths.append(path)
            else:
                for aerial in aerials:
                    path = generate_master_bom(
                        bom_tree,
                        aerial,
                        self.output_dir,
                        filename_suffix=aerial.part_number,
                    )
                    section_list.append({"name": f"top_level_bom_{aerial.part_number}", "path": path})
                    pdf_paths.append(path)

        # 6. Expanded BOMs — full recursive BOM for each level-1 assembly
        if _include("expanded_boms"):
            expanded_pdfs = self._generate_expanded_boms(bom_tree, self.output_dir)
            for path in expanded_pdfs:
                section_list.append({"name": f"expanded_bom_{os.path.basename(path)}", "path": path})
                pdf_paths.append(path)

        # 7. Work orders by type (dynamic)
        groups = self.work_order_groups(bom_tree, work_order_types, forced_work_order_part_numbers, all_part_types)
        resolutions = iter(self._resolve_prints(tuple(print_part(node) for _, nodes in groups for node in nodes)))
        drawings_found = 0
        drawings_missing = 0
        missing_parts = []
        drawing_problems = []
        work_order_sequence = 0

        # Look up part type colors for dividers (using pre-loaded types)
        type_color_map = {t["name"].upper(): t["color"] for t in all_part_types or ()}

        for wo_type, nodes in groups:
            wo_list = [{"part_number": n.part_number, "description": n.description} for n in nodes]
            ticket_color = type_color_map.get(wo_type.upper())
            div_path = generate_section_divider(
                wo_type, self.output_dir, ticket_color=ticket_color, work_orders=wo_list
            )
            section_list.append({"name": f"divider_{wo_type}", "path": div_path})
            pdf_paths.append(div_path)

            for node in nodes:
                wo_path = generate_work_order(node, primary, self.output_dir, self.company_name)
                # Repeated parts can have different occurrence quantities. Keep
                # each PDF before the next occurrence reuses the generator name.
                work_order_sequence += 1
                unique_path = os.path.join(self.output_dir, f"{work_order_sequence:04d}_{os.path.basename(wo_path)}")
                os.replace(wo_path, unique_path)
                wo_path = unique_path
                section_list.append({"name": f"wo_{node.part_number}", "path": wo_path})
                pdf_paths.append(wo_path)
                resolution = next(resolutions)
                drawing_pages = resolution.files
                if drawing_pages:
                    for i, dp in enumerate(drawing_pages):
                        drawing_str = str(dp)
                        suffix = f"_p{i + 1}" if len(drawing_pages) > 1 else ""
                        section_list.append({"name": f"drawing_{node.part_number}{suffix}", "path": drawing_str})
                        pdf_paths.append(drawing_str)
                    drawings_found += 1
                    logger.info(json.dumps({"event": "drawing_hit", "part": node.part_number, "paths": drawing_pages}))
                if resolution.problems:
                    drawings_missing += 1
                    missing_parts.append(node.part_number)
                    drawing_problems.extend(asdict(problem) for problem in resolution.problems)
                    logger.info(json.dumps({"event": "drawing_miss", "part": node.part_number, "type": wo_type}))

        # 8. BOM comments
        if _include("bom_comments"):
            path = generate_bom_comments(bom_tree, primary, self.output_dir)
            section_list.append({"name": "bom_comments", "path": path})
            pdf_paths.append(path)

        draw_stats = {
            "drawings_found": drawings_found,
            "drawings_missing": drawings_missing,
            "missing_part_numbers": missing_parts,
            "drawing_problems": drawing_problems,
        }
        return section_list, pdf_paths, draw_stats

    def work_order_groups(self, tree, work_order_types=None, forced_part_numbers=None, all_part_types=None):
        """Use exactly the same occurrence/type/quantity selection for preflight and rendering."""
        if all_part_types is None:
            all_part_types = self._load_part_types()
        # Prepared Books pass the already-resolved section list from their reviewed capture.
        kinds = work_order_types if work_order_types is not None else resolve_work_order_types(None, all_part_types)
        return book_work_order_groups(tree, kinds, forced_part_numbers)

    def _generate_expanded_boms(self, tree: list[BomNode], output_dir: str) -> list[str]:
        """Generate a full recursive BOM table for each level-1 assembly."""
        pdfs = []
        for index, node in enumerate(tree, start=1):
            if node.children:  # Only assemblies with children
                pdf = generate_expanded_bom(node, output_dir, filename_suffix=str(index))
                pdfs.append(pdf)
        return pdfs

    def _generate_root_expanded_boms(self, tree: list[BomNode], output_dir: str) -> list[tuple[str, str]]:
        """Generate one exploded BOM page per root node (includes leaf roots)."""
        pdfs: list[tuple[str, str]] = []
        for idx, node in enumerate(tree, start=1):
            pdf = generate_expanded_bom(node, output_dir, filename_suffix=str(idx))
            pdfs.append((node.part_number, pdf))
        return pdfs

    def _add_shortage_section(self, output_dir: str, serial_numbers: list[str] | None = None) -> str:
        """Embed blank shortage template or generate empty one."""
        template_path = (
            self._captured_templates.shortage_path
            if self._captured_templates is not None
            else shortage_template(self.templates_path)
        )
        if template_path:
            return template_path  # Use as-is, no data overlay
        # Fallback: generate blank template with empty rows
        return generate_blank_shortage_template(output_dir, serial_numbers=serial_numbers)

    def _resolve_shipout_types(
        self, shipout_types: list[str] | None, all_part_types: list[dict] | None = None
    ) -> set[str] | None:
        """Resolve shipout type set from param, registry, or None for fallback."""
        if shipout_types is not None:
            return {t.upper() for t in shipout_types}

        if all_part_types:
            types = {t["name"].upper() for t in all_part_types if t.get("show_in_shipout")}
            if types:
                return types

        return None  # Signals caller to use description heuristic fallback

    @staticmethod
    def _match_type(node: BomNode, type_name: str | set[str]) -> bool:
        """Check if a node's ticket_type matches a type name string or set of names."""
        tt = node.ticket_type
        node_type = tt.value if hasattr(tt, "value") else str(tt)
        if isinstance(type_name, set):
            return node_type.upper() in type_name
        return node_type.upper() == type_name.upper()

    def _merge_with_audit_checklist(
        self,
        production_checklist_path: str,
        model_prefix: str,
        serial: str,
    ) -> str | None:
        """Merge production checklist with audit checklist PDF if it exists.

        Looks for an audit checklist in the templates directory matching the
        model prefix. If found, combines both into a single PDF.
        Returns the merged path, or None if no audit checklist exists.
        """
        if self._captured_templates is None and not self.templates_path:
            return None

        audit_data = None
        if self._captured_templates is not None:
            captured = self._captured_templates.audit(model_prefix)
            audit_path, audit_data = captured if captured is not None else (None, None)
        else:
            audit_path = audit_template(self.templates_path, model_prefix)

        if not audit_path:
            return None

        safe_serial = sanitize_path_component(serial, fallback="checklist")
        merged_filename = f"checklist_merged_{safe_serial}.pdf"
        merged_path = os.path.join(self.output_dir, merged_filename)

        writer = PdfWriter()
        for src in (production_checklist_path, audit_path):
            retained_audit = src == audit_path and audit_data is not None
            if retained_audit or os.path.isfile(src):
                reader = PdfReader(BytesIO(audit_data) if retained_audit else src)
                for page in reader.pages:
                    writer.add_page(page)

        with open(merged_path, "wb") as f:
            writer.write(f)

        logger.info(
            json.dumps(
                {
                    "event": "checklist_merged",
                    "production": production_checklist_path,
                    "audit": audit_path,
                    "merged": merged_path,
                }
            )
        )
        return merged_path
