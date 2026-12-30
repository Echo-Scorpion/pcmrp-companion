"""Capture reviewed Book content through canonical production adapters."""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import asdict
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import uuid4

from book_builder.book_templates import BookTemplateCapture
from book_builder.document_drawing import print_part
from book_builder.document_preparation import (
    book_content_request,
    planning_document_metadata,
    preparation_view,
    prepared_node,
    retain_preparation,
)
from book_builder.drawing_capture import DrawingCapture
from book_builder.production_book_rendering import ProductionBookRenderer
from book_builder.production_catalog import PrintPart
from book_builder.production_planning_service import ProductionPlanning
from book_builder.work_order_requirements import capture_book_component_totals
from pcmrp.models import (
    DEFAULT_WORK_ORDER_TYPES,
    AerialInfo,
    BomNode,
    book_work_order_groups,
    flatten_bom_nodes,
    is_book_work_order_assembly,
    resolve_work_order_types,
)
from pcmrp.production_planning import stores_and_paint_on_hand
from pcmrp.snapshot_reader import SnapshotReader


class ProductionBookPlan:
    """Calculate Book packets, quantities and print selections inside one canonical Planning operation."""

    def __init__(
        self,
        *,
        source_reader: Callable[[], SnapshotReader],
        source_offline: Callable[[], bool],
        planning: ProductionPlanning,
        resolve_book_units: Callable[[dict], list[dict]],
        plan_book_unit_trees: Callable[..., tuple[dict, list[list[BomNode]]]],
        plan_production_order_items: Callable[..., tuple[dict, list[dict]]],
    ):
        self._source_reader = source_reader
        self._source_offline = source_offline
        self._planning = planning
        self._resolve_book_units = resolve_book_units
        self._plan_book_unit_trees = plan_book_unit_trees
        self._plan_production_order_items = plan_production_order_items

    @staticmethod
    def _book_print_parts(packets, work_order_types, forced_parts):
        parts = []
        for _, packet in packets:
            start = len(parts)
            signed = any(node.qty_per < 0 for node in flatten_bom_nodes(packet["tree"]))
            for _, nodes in book_work_order_groups(packet["tree"], work_order_types, forced_parts):
                if signed:
                    for node in nodes:
                        capture_book_component_totals(node)
                parts.extend(print_part(node) for node in nodes)
            packet["work_order_count"] = len(parts) - start
        return tuple(parts)

    def plan_content(self, params: dict, *, require_all_units: bool = False) -> dict:
        """Select and calculate the complete Book before capturing its original files."""
        with self._planning.operation(context="Book Builder"):
            units = self._resolve_book_units(params)
            if not units:
                raise ValueError("No units resolved from request")
            part_types = self._planning.capture().configuration.list_part_types()
            sections = params.get("sections")
            requested, shipout = self._extract_section_type_filters(
                sections, params.get("work_order_types"), params.get("shipout_types")
            )
            types = resolve_work_order_types(requested, part_types)
            plan, packets = self._prepare_book_packets(units, {name.upper() for name in types}, part_types)
            if require_all_units:
                packet_units = {id(unit) for _, packet in packets for unit in packet["units"]}
                if any(id(unit) not in packet_units for unit in units):
                    raise ValueError("A selected Book unit has no buildable BOM")
            parts = self._book_print_parts(packets, types, params.get("forced_work_order_part_numbers"))
            models = self._scope_book_sections(packets, sections)
            planning = self._book_planning_metadata(plan, self._source_reader(), self._source_offline())
            packet_parts = []
            for _, packet in packets:
                occurrences = flatten_bom_nodes(packet["tree"])
                packet["component_count"] = len(occurrences)
                packet["shortage_count"] = sum(node.net_needed > 0 for node in occurrences)
                packet["comment_count"] = sum(bool(node.comment.strip()) for node in occurrences)
                numbers = {node.part_number.strip().upper() for node in occurrences}
                packet_parts.append((packet, numbers))
            resolved = self._planning.resolved_parts({number for _, numbers in packet_parts for number in numbers})
            for packet, numbers in packet_parts:
                packet["lead_days"] = {
                    number: resolved[number]["lead_days"] for number in numbers if number in resolved
                }
            return {
                "print_parts": [asdict(part) for part in parts],
                "checklist_models": models,
                "include_shortage": self._is_section_enabled(sections, "shortage", True),
                "request": book_content_request(params),
                "root_parts": [str(unit["part_number"]).strip() for unit in units],
                "planning": planning,
                "part_types": part_types,
                "work_order_types": types,
                "shipout_types": shipout,
                "packets": [
                    [
                        index,
                        {
                            **packet,
                            "tree": [prepared_node(node) for node in packet["tree"]],
                            "infos": [asdict(info) for info in packet["infos"]],
                        },
                    ]
                    for index, packet in packets
                ],
                "report": self._prepare_book_report(units, sections),
            }

    @staticmethod
    def _book_planning_metadata(plan: dict[str, Any], snapshot: Any, offline: bool) -> dict[str, Any]:
        return planning_document_metadata(
            plan,
            {
                "last_load": snapshot.get_snapshot_time(),
                "is_stale": snapshot.is_stale(),
                "offline": offline,
            },
        )

    @staticmethod
    def _unit_cover_subtitle(unit_type: str) -> str:
        """Human-readable cover subtitle by unit type."""
        mapping = {
            "aerial": "PRODUCTION BOOK",
            "kit": "KIT MINI-BOOK",
            "part_order": "PART ORDER",
            "decal": "DECAL ORDER",
        }
        return mapping.get((unit_type or "").lower(), "PRODUCTION BOOK")

    @staticmethod
    def _unit_cover_reference(unit: dict[str, Any]) -> str | None:
        """Optional cover reference line for non-aerial units."""
        unit_type = str(unit.get("unit_type", "")).lower()
        parent = str(unit.get("parent_aerial_id", "")).strip()
        if unit_type == "kit" and parent:
            return f"Parent Aerial: {parent}"
        if unit_type == "part_order" and not parent:
            return "Aerial Reference: N/A"
        return None

    @staticmethod
    def _sections_for_unit(
        unit_type: str,
        sections: dict[str, Any] | None,
        *,
        top_level_bom_mode: str = "master",
    ) -> dict[str, Any] | None:
        """Apply unit-specific section defaults while respecting user toggles."""
        normalized = (unit_type or "").lower()
        if normalized == "aerial":
            return sections
        if sections is None:
            # Non-aerial units skip aerial-only checklist by default.
            scoped: dict[str, Any] = {"checklist": False}
            if normalized in ("kit", "part_order") and top_level_bom_mode == "root_expanded":
                # Prevent duplicate kit/part explosions:
                # top_level_bom already emits root exploded BOM pages.
                scoped["expanded_boms"] = False
            return scoped
        scoped = dict(sections)
        scoped["checklist"] = False
        if normalized in ("kit", "part_order") and top_level_bom_mode == "root_expanded":
            # Prevent duplicate kit/part explosions:
            # top_level_bom already emits root exploded BOM pages.
            scoped["expanded_boms"] = False
        return scoped

    def _build_info_from_unit(self, unit: dict[str, Any]) -> AerialInfo:
        """Build AerialInfo-like payload from normalized unit data."""
        part_number = str(unit.get("part_number", "")).strip()
        description = str(unit.get("description", "")).strip()
        model_prefix = str(unit.get("model_prefix", "")).strip()
        if not model_prefix and description:
            model_prefix = description.split()[0]
        return AerialInfo(
            part_number=part_number,
            description=description,
            sales_order=str(unit.get("sales_order", "")).strip(),
            account_no=str(unit.get("account_no", "")).strip(),
            customer_po=str(unit.get("customer_po", "")).strip(),
            customer_name=str(unit.get("customer_name", "")).strip(),
            model_prefix=model_prefix,
        )

    @staticmethod
    def _extract_section_type_filters(
        sections: dict[str, Any] | None,
        work_order_types: list[str] | None,
        shipout_types: list[str] | None,
    ) -> tuple[list[str] | None, list[str] | None]:
        """Resolve work-order and shipout type filters from explicit params or section toggles."""
        resolved_work_orders = work_order_types
        resolved_shipout = shipout_types

        if resolved_work_orders is None and sections and "work_orders" in sections:
            wo_dict = sections["work_orders"]
            if isinstance(wo_dict, dict):
                resolved_work_orders = [k for k, v in wo_dict.items() if v]
        if resolved_shipout is None and sections and "shipout_types" in sections:
            st_dict = sections["shipout_types"]
            if isinstance(st_dict, dict):
                resolved_shipout = [k for k, v in st_dict.items() if v]

        return resolved_work_orders, resolved_shipout

    def _group_units_for_book_packets(self, units: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Group units into print packets.

        Rules:
            - Aerials and decals remain one packet per unit.
            - Kits are combined per sales order.
            - Part orders are combined per sales order.
        """
        packets: list[dict[str, Any]] = []
        combined: dict[tuple[str, str], dict[str, Any]] = {}
        for unit in units:
            unit_type = str(unit.get("unit_type", "")).lower()
            sales_order = str(unit.get("sales_order", "")).strip()
            if unit_type in ("kit", "part_order"):
                key = (unit_type, sales_order)
                packet = combined.get(key)
                if packet is None:
                    packet = {
                        "packet_type": unit_type,
                        "sales_order": sales_order,
                        "combined": True,
                        "units": [],
                    }
                    combined[key] = packet
                    packets.append(packet)
                packet["units"].append(unit)
                continue

            packets.append(
                {
                    "packet_type": unit_type or "aerial",
                    "sales_order": sales_order,
                    "combined": False,
                    "units": [unit],
                }
            )
        return packets

    def _packet_cover_options(
        self,
        packet: dict[str, Any],
    ) -> tuple[str, str | None, list[str] | None, str]:
        """Return cover + BOM mode options for a packet."""
        packet_type = str(packet.get("packet_type", "")).lower()
        units = [u for u in packet.get("units", []) if isinstance(u, dict)]
        combined = bool(packet.get("combined"))
        sales_order = str(packet.get("sales_order", "")).strip()

        if packet_type == "kit" and combined and units:
            count = len(units)
            so_prefix = (
                (sales_order if sales_order.upper().startswith("SO") else f"SO {sales_order}") if sales_order else ""
            )
            hero = f"{so_prefix} - {count} Kit{'s' if count != 1 else ''}" if so_prefix else f"{count} Kits"
            parents = sorted(
                {
                    str(u.get("parent_aerial_id", "")).strip()
                    for u in units
                    if str(u.get("parent_aerial_id", "")).strip()
                }
            )
            if parents:
                ref_label = "Parent Aerial" if len(parents) == 1 else "Parent Aerials"
                cover_reference = f"{ref_label}: {', '.join(parents)}"
            else:
                cover_reference = None
            return ("KIT MINI-BOOK", cover_reference, [hero], "root_expanded")

        if packet_type == "part_order" and combined and units:
            count = len(units)
            so_prefix = (
                (sales_order if sales_order.upper().startswith("SO") else f"SO {sales_order}") if sales_order else ""
            )
            hero = f"{so_prefix} - {count} Part{'s' if count != 1 else ''}" if so_prefix else f"{count} Parts"
            return ("PART ORDER", "Aerial Reference: N/A", [hero], "root_expanded")

        first = units[0] if units else {}
        subtitle = self._unit_cover_subtitle(packet_type)
        reference = self._unit_cover_reference(first)
        top_level_bom_mode = "root_expanded" if packet_type in ("kit", "part_order") else "master"
        return (subtitle, reference, None, top_level_bom_mode)

    def _build_packet_root_node(
        self,
        unit: dict[str, Any],
        children: list[BomNode],
        *,
        root_planning: dict[str, Any],
        valid_types: set[str],
        overrides: dict[str, str] | None = None,
        print_override: dict[str, Any] | None = None,
        sourcing: str | None = None,
    ) -> BomNode:
        """Create a synthetic root BomNode so a unit can be rendered as a top-level exploded BOM."""
        from pcmrp.classifier import classify

        part_number = str(unit.get("part_number", "")).strip()
        part = self._source_reader().get_part(part_number) or {}
        description = str(unit.get("description", "")).strip() or str(part.get("DESCRIPT", "")).strip()
        model_no = str(part.get("MODEL_NO", "") or part.get("MODELNO", "")).strip()
        rev_level = str(part.get("REV_LEVEL", "") or part.get("REVLEVEL", "")).strip()
        on_hand = stores_and_paint_on_hand(part)
        on_order = float(part.get("ONORDER", 0) or 0)
        locate = str(part.get("LOCATE", "")).strip()
        uom = str(part.get("UOM", "")).strip()

        print_override = print_override or {}
        override = overrides.get(part_number.upper()) if overrides is not None else print_override.get("ticket_type")
        ticket_type = classify(part, children, valid_types=valid_types, type_override=override)

        node = BomNode(
            part_number=part_number,
            description=description,
            model_no=model_no,
            rev_level=rev_level,
            level=0,
            qty_per=1.0,
            qty_required=root_planning["qty_required"],
            on_hand=on_hand,
            effective_available=root_planning["planning_available"],
            part_assy=str(part.get("PART_ASSY", "")).strip() or "A",
            locate=locate,
            uom=uom,
            item_number="ROOT",
            refdesmemo="",
            net_needed=root_planning["to_make"],
            ticket_type=ticket_type,
            children=children,
            is_override=bool(override),
            override_notes=print_override.get("notes", ""),
            override_has_print=(None if print_override.get("has_print") is None else bool(print_override["has_print"])),
            override_print_file=print_override.get("print_file", ""),
            avail=on_hand,
            on_order=on_order,
            system_demand=root_planning["competing_demand"],
            comment=str(part.get("COMMENT", "")).strip(),
        )
        node.retain_sourcing(sourcing)
        return node

    def _collect_make_requirements(
        self,
        nodes: list[BomNode],
        *,
        work_order_types: set[str] | None = None,
    ) -> dict[str, int]:
        """Aggregate make-part queue demand for one unit tree.

        Returns a map of ``part_number -> qty`` using the same make-node rules as
        Production Orders / Book Builder work-order generation.
        """
        quantities: dict[str, list[float | Decimal]] = {}
        enabled_types = DEFAULT_WORK_ORDER_TYPES if work_order_types is None else work_order_types
        for node in flatten_bom_nodes(nodes):
            if not is_book_work_order_assembly(
                node.part_assy,
                node.ticket_type,
                enabled_types,
                made_bom=bool(getattr(node, "make_in_house", False) and node.children),
            ):
                continue
            part_number = node.part_number.strip().upper()
            if part_number:
                exact = getattr(node, "exact_net_needed", None)
                quantities.setdefault(part_number, []).append(exact if exact is not None else node.net_needed)
        requirements = {}
        for part_number, values in quantities.items():
            # The canonical walker preserves decimal source quantities. Sum
            # their decimal representations before the sole whole-unit ceiling.
            qty = math.ceil(sum((Decimal(str(value)) for value in values), Decimal(0)))
            if qty > 0:
                requirements[part_number] = qty
        return requirements

    def _prepare_book_packets(self, units, work_order_types, part_types):
        """Select and classify packet trees once, without producing output files."""
        plan, planned_trees = self._plan_book_unit_trees(units)
        plans_by_unit = {
            id(unit): (tree, selection["root_planning"])
            for unit, tree, selection in zip(units, planned_trees, plan["selections"], strict=True)
        }
        valid_types = {pt["name"].upper() for pt in part_types}
        print_overrides = self._planning.capture().configuration.overrides
        prepared = []
        packets = self._group_units_for_book_packets(units)
        for idx, packet in enumerate(packets, start=1):
            packet_units = [u for u in packet.get("units", []) if isinstance(u, dict)]
            if not packet_units:
                continue

            cover_subtitle, cover_reference, cover_serial_numbers, top_level_bom_mode = self._packet_cover_options(
                packet
            )

            packet_tree: list[BomNode] = []
            packet_infos: list[AerialInfo] = []
            packet_part_numbers: list[str] = []
            # WO part -> {unit part -> queued qty}
            packet_wo_unit_qty: dict[str, dict[str, int]] = {}
            for unit in packet_units:
                partno = str(unit.get("part_number", "")).strip()
                if not partno:
                    continue
                unit_tree, root_planning = plans_by_unit[id(unit)]
                if top_level_bom_mode == "root_expanded":
                    unit_tree = [
                        self._build_packet_root_node(
                            unit,
                            unit_tree,
                            root_planning=root_planning,
                            valid_types=valid_types,
                            print_override=print_overrides.get(partno.upper()),
                            sourcing=self._planning.capture().sourcing.get(partno.upper()),
                        )
                    ]
                packet_tree.extend(unit_tree)
                unit_part_key = partno.strip().upper()
                for wo_part, qty in self._collect_make_requirements(
                    unit_tree, work_order_types=work_order_types
                ).items():
                    unit_qty = packet_wo_unit_qty.setdefault(wo_part, {})
                    unit_qty[unit_part_key] = unit_qty.get(unit_part_key, 0) + qty
                packet_infos.append(self._build_info_from_unit(unit))
                packet_part_numbers.append(partno)
            if not packet_tree or not packet_infos:
                continue

            prepared.append(
                (
                    idx,
                    {
                        **packet,
                        "tree": packet_tree,
                        "infos": packet_infos,
                        "part_numbers": packet_part_numbers,
                        "wo_unit_qty": packet_wo_unit_qty,
                        "cover_options": (cover_subtitle, cover_reference, cover_serial_numbers, top_level_bom_mode),
                    },
                )
            )
        return plan, prepared

    def _scope_book_sections(self, packets, sections) -> list[str]:
        """Apply packet section choices and collect the requested checklist models."""
        models = []
        for _, packet in packets:
            packet["scoped_sections"] = self._sections_for_unit(
                str(packet.get("packet_type", "")).lower() or "aerial",
                sections,
                top_level_bom_mode=packet["cover_options"][3],
            )
            if self._is_section_enabled(packet["scoped_sections"], "checklist", True):
                models.extend(info.model_prefix for info in packet["infos"])
        return models

    @staticmethod
    def _is_section_enabled(sections: dict[str, Any] | None, key: str, default: bool) -> bool:
        """Return whether a section toggle is enabled."""
        if sections is None:
            return default
        return bool(sections.get(key, default))

    def _prepare_book_report(self, units: list[dict], sections: dict | None) -> dict | None:
        if not self._is_section_enabled(sections, "production_orders_report", default=False):
            return None

        root_parts = [str(u.get("part_number", "")).strip() for u in units if str(u.get("part_number", "")).strip()]
        if not root_parts:
            return

        unit_sales_orders = [str(unit.get("sales_order", "")).strip() for unit in units]
        sales_orders = list(dict.fromkeys(unit_sales_orders)) if unit_sales_orders and all(unit_sales_orders) else None
        plan, production_order_items = self._plan_production_order_items(
            root_parts,
            sales_orders=sales_orders,
        )
        return {
            "root_parts": root_parts,
            "items": production_order_items,
            "planning": {key: plan[key] for key in ("snapshot_id", "as_of_date", "policy_version")},
        }


def capture_book_resources(
    content,
    preparation_id,
    *,
    base_dir,
    run_dir,
    capture_templates,
    capture_drawings,
    shared_output_path,
    overlap_resources=False,
):
    """Capture original files for exactly the previously calculated selection."""
    material = dict(content)
    parts = tuple(PrintPart(**row) for row in material.pop("print_parts"))
    template_options = {
        "include_shortage": material.pop("include_shortage"),
        "checklist_models": material.pop("checklist_models"),
    }
    if overlap_resources:
        # The service captures independent, pinned inputs into separate private folders.
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(capture_templates, run_dir, **template_options)
            drawings = capture_drawings(parts, run_dir)
            templates = pending.result()
    else:
        templates = capture_templates(run_dir, **template_options)
        drawings = capture_drawings(parts, run_dir)
    view = preparation_view(preparation_id, drawings.resolve_many(parts), material["planning"]["freshness"])
    payload = {
        "version": 1,
        "kind": "production_book",
        **material,
        "view": view,
        "output_dir": base_dir,
        "shared_output_path": shared_output_path,
        "drawings": drawings.prepared_state(),
        "templates": templates.prepared_state(),
    }
    return {"view": view, "resource": retain_preparation(payload, Path(run_dir))}


class ProductionBook(ProductionBookPlan, ProductionBookRenderer):
    """Capture one Book's Planning, drawing and template inputs and replay them."""

    def __init__(
        self,
        *,
        source_reader: Callable[[], SnapshotReader],
        source_offline: Callable[[], bool],
        planning: ProductionPlanning,
        resolve_output_dir: Callable[[dict], str],
        resolve_prints: Callable,
        make_run_dir: Callable[[str, str], str],
        resolve_templates_path: Callable[[], str | None],
        resolve_book_units: Callable[[dict], list[dict]],
        plan_book_unit_trees: Callable[..., tuple[dict, list[list[BomNode]]]],
        plan_production_order_items: Callable[..., tuple[dict, list[dict]]],
        shared_output_path: Callable[[], str | None],
    ):
        ProductionBookPlan.__init__(
            self,
            source_reader=source_reader,
            source_offline=source_offline,
            planning=planning,
            resolve_book_units=resolve_book_units,
            plan_book_unit_trees=plan_book_unit_trees,
            plan_production_order_items=plan_production_order_items,
        )
        ProductionBookRenderer.__init__(self, make_run_dir)
        self._resolve_output_dir = resolve_output_dir
        self._resolve_prints = resolve_prints
        self._resolve_templates_path = resolve_templates_path
        self._shared_output_path = shared_output_path

    def generate_production_book(self, params: dict[str, Any]) -> dict[str, Any]:
        """Direct callers also prepare once and cannot bypass warning review."""
        prepared = self.prepare_production_book(params, uuid4().hex)
        if prepared["view"]["warning_ids"]:
            raise ValueError("Prepare and confirm the Production Book warnings before generating a packet.")
        return self.render_prepared_book(
            prepared["resource"],
            {**params, "preparation_id": prepared["view"]["preparation_id"], "accepted_warning_ids": []},
        )

    def prepare_production_book(self, params: dict, preparation_id: str, *, require_all_units: bool = False) -> dict:
        with self._planning.operation(context="Book Builder"):
            content = self.plan_content(params, require_all_units=require_all_units)
            base_dir = self._resolve_output_dir(params)
            return capture_book_resources(
                content,
                preparation_id,
                base_dir=base_dir,
                run_dir=self._make_run_dir(base_dir, "prepared_book"),
                capture_templates=lambda run, **options: BookTemplateCapture(
                    self._resolve_templates_path(), run, **options
                ),
                capture_drawings=lambda parts, run: DrawingCapture(
                    parts, lambda rows: self._resolve_prints(rows, params), run
                ),
                shared_output_path=self._shared_output_path(),
            )

    def render_prepared_book(self, resource: dict, params: dict) -> dict:
        return {**super().render_prepared_book(resource, params), "preparation_resource": resource}
