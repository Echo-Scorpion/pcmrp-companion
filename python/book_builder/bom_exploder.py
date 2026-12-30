"""Build descriptive BOM trees and classifications for canonical planning.

Demand and allocation belong to pcmrp.production_planning.
"""

import json
import logging
import time

from pcmrp.classifier import classify_bom_node
from pcmrp.models import BomNode, TicketType, bom_path_segments
from pcmrp.planning_inputs import PlanningConfiguration
from pcmrp.production_planning import stores_and_paint_on_hand

logger = logging.getLogger("sidecar")


class BomExploder:
    def __init__(self, reader, override_db=None, *, ref_date=None, sourcing=None, include_reference_boms=False):
        """reader: any object with get_part(partno) and get_bom_components(bomno) methods."""
        self.reader = reader
        self.ref_date = ref_date
        self.override_db = override_db
        self.sourcing = sourcing or {}
        self.include_reference_boms = include_reference_boms

    def _expand_component(self, part_number, part):
        method = self.sourcing.get(part_number.upper())
        native_assembly = str(part.get("PART_ASSY") or "").strip().upper() == "A"
        return method == "make" or (native_assembly and (self.include_reference_boms or method is None))

    def _prefetch_bom_tree(self, root_bomno: str):
        """Batch-load the entire BOM tree level by level (1 query per level).

        Populates self._bom_cache: dict mapping bomno -> list of components.
        Also populates self._part_cache: dict mapping partno -> part dict.
        Falls back to per-node queries if reader doesn't support batch loading.
        """
        self._bom_cache: dict[str, list[dict]] = {}
        self._part_cache: dict[str, dict | None] = {}
        if not hasattr(self.reader, "get_bom_components_batch"):
            return  # Reader doesn't support batch; fall through to per-node queries

        has_batch_parts = hasattr(self.reader, "get_parts_batch")

        # Level-by-level breadth-first prefetch
        current_level = [root_bomno]
        while current_level:
            # Filter out already-cached BOMs
            to_fetch = list(dict.fromkeys(bn for bn in current_level if bn not in self._bom_cache))
            if not to_fetch:
                break

            batch = (
                self.reader.get_bom_components_batch(to_fetch, self.ref_date)
                if self.ref_date
                else self.reader.get_bom_components_batch(to_fetch)
            )
            # Some readers only return matches. An omitted key must fall back
            # to the individual lookup. An explicit empty list is authoritative.
            for bn in to_fetch:
                key = bn if bn in batch else bn.strip().upper()
                if key in batch:
                    self._bom_cache[bn] = batch[key]

            # Collect all child part numbers at this level for batch lookup
            all_child_pns = set()
            for bomno in to_fetch:
                for comp in self._bom_cache.get(bomno, ()):
                    child_pn = str(comp.get("PARTNO", "")).strip()
                    if child_pn and child_pn not in self._part_cache:
                        all_child_pns.add(child_pn)

            # Batch-load all child parts at once
            if all_child_pns and has_batch_parts:
                parts = self.reader.get_parts_batch(list(all_child_pns))
                for pn in all_child_pns:
                    key = pn if pn in parts else pn.upper()
                    if key in parts:
                        self._part_cache[pn] = parts[key]
            elif all_child_pns:
                for pn in all_child_pns:
                    self._part_cache[pn] = self.reader.get_part(pn)

            # Find assemblies at the next level that need their children loaded
            next_level = []
            for bomno in to_fetch:
                for comp in self._bom_cache.get(bomno, ()):
                    child_pn = str(comp.get("PARTNO", "")).strip()
                    if not child_pn or child_pn in self._bom_cache:
                        continue
                    part = self._part_cache.get(child_pn)
                    if part and self._expand_component(child_pn, part):
                        next_level.append(child_pn)
            current_level = next_level

    def explode_descriptive(
        self,
        bom_number: str,
        qty_multiplier: float = 1.0,
        level: int = 0,
    ) -> list[BomNode]:
        """Build a descriptive BOM tree without applying planning policy."""
        return self._explode(bom_number, qty_multiplier, level)

    def _explode(
        self,
        bom_number: str,
        qty_multiplier: float,
        level: int,
        ancestors: frozenset[str] = frozenset(),
    ) -> list[BomNode]:
        identity = bom_number.strip().upper()
        if identity in ancestors:
            raise ValueError(f"BOM cycle detected at {bom_number}")
        t0 = time.perf_counter() if level == 0 else 0

        # Prefetch all overrides at top level to avoid per-node DB queries
        if level == 0 and self.override_db:
            self._override_cache = (
                self.override_db.overrides
                if isinstance(self.override_db, PlanningConfiguration)
                else {o["part_number"].upper(): o for o in self.override_db.list_overrides()}
            )
            self._valid_types = {pt["name"].upper() for pt in self.override_db.list_part_types()}

        # E2-S5: Batch-prefetch entire BOM tree at top level (1 query per level)
        if level == 0:
            self._prefetch_bom_tree(bom_number)

        # Use cached BOM data if available, otherwise fall back to per-node query
        if hasattr(self, "_bom_cache") and bom_number in self._bom_cache:
            components = self._bom_cache[bom_number]
        else:
            components = (
                self.reader.get_bom_components(bom_number, self.ref_date)
                if self.ref_date
                else self.reader.get_bom_components(bom_number)
            )
        results = []

        segments = bom_path_segments(
            (component.get("ITEMNO", ""), component.get("PARTNO", "")) for component in components
        )
        for component, segment in zip(components, segments, strict=True):
            partno = str(component.get("PARTNO", "")).strip()
            # Use pre-cached part data if available, otherwise query
            if hasattr(self, "_part_cache") and partno in self._part_cache:
                part = self._part_cache[partno]
            else:
                part = self.reader.get_part(partno)
            if not part:
                continue

            qty_per = float(component.get("QTYPER", 0) or component.get("QTY", 0) or 0)
            qty_required = qty_per * qty_multiplier

            avail = float(part.get("AVAIL", 0) or 0)
            onhand = stores_and_paint_on_hand(part)
            onorder = float(part.get("ONORDER", 0) or 0)
            part_assy = str(part.get("PART_ASSY", "")).strip().upper()

            node = BomNode(
                part_number=partno,
                description=str(part.get("DESCRIPT", "")).strip(),
                model_no=str(part.get("MODEL_NO", "") or part.get("MODELNO", "")).strip(),
                rev_level=str(part.get("REV_LEVEL", "") or part.get("REVLEVEL", "")).strip(),
                level=level,
                qty_per=qty_per,
                qty_required=qty_required,
                on_hand=onhand,
                effective_available=0.0,
                part_assy=part_assy,
                locate=str(part.get("LOCATE", "")).strip(),
                uom=str(part.get("UOM", "") or part.get("UNIT", "")).strip(),
                item_number=str(component.get("ITEMNO", "")).strip(),
                refdesmemo=str(component.get("REFDESMEMO", "")).strip(),
                net_needed=0.0,
                ticket_type=TicketType.PURCHASED,  # Placeholder
                children=[],
                avail=avail,
                on_order=onorder,
                system_demand=0.0,
                comment=str(part.get("COMMENT", "")).strip(),
                planning_path_segment=segment,
            )

            # Recurse into assemblies
            children = []
            node.retain_sourcing(self.sourcing.get(partno.upper()))
            if self._expand_component(partno, part):
                children = self._explode(
                    partno,
                    qty_required,
                    level + 1,
                    ancestors | {identity},
                )
                node.children = children

            classify_bom_node(node, part, getattr(self, "_override_cache", {}), getattr(self, "_valid_types", None))

            results.append(node)

        if level == 0 and logger.isEnabledFor(logging.INFO):
            from book_builder.logging_context import get_request_id

            def _count_nodes(nodes):
                c = len(nodes)
                for n in nodes:
                    c += _count_nodes(n.children)
                return c

            def _max_depth(nodes, d=0):
                if not nodes:
                    return d
                return max(_max_depth(n.children, d + 1) for n in nodes)

            overrides_applied = sum(1 for n in results if getattr(n, "is_override", False))
            logger.info(
                json.dumps(
                    {
                        "event": "bom_explode",
                        "request_id": get_request_id(),
                        "aerial": bom_number,
                        "node_count": _count_nodes(results),
                        "max_depth": _max_depth(results),
                        "overrides_applied": overrides_applied,
                        "duration_ms": round((time.perf_counter() - t0) * 1000, 1),
                    }
                )
            )

        return results
