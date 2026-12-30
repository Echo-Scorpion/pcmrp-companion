"""Own Production Core lookup composition, borrowing Snapshot and Planning."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from book_builder.pcmrp_snapshot_service import PcmrpSnapshot
from book_builder.production_planning_service import ProductionPlanning
from pcmrp.db import DatabaseBackend, normalize_part_number
from pcmrp.search import SearchQuery
from pcmrp.snapshot_reader import SnapshotReader

logger = logging.getLogger("sidecar")


@dataclass(frozen=True)
class CatalogSnapshot:
    """Borrow an already owned reader without starting desktop source lifecycle."""

    reader: SnapshotReader
    offline: bool = False

    @property
    def snapshot(self):
        return self.reader.snapshot


@dataclass(frozen=True)
class PrintPart:
    """Captured facts needed for inclusion, independent of document BOM objects."""

    part_number: str
    ticket_type: str
    raw_material: bool
    has_print: bool | None = None
    print_file: str = ""


@dataclass(frozen=True)
class DrawingProblem:
    part_number: str
    reason: str
    filename: str = ""


@dataclass(frozen=True)
class PrintResolution:
    part_number: str
    files: tuple[str, ...] = ()
    exclusion: str | None = None
    problems: tuple[DrawingProblem, ...] = ()


def print_exclusion(part: PrintPart) -> str | None:
    """Apply Print Inclusion before consulting any drawing resource."""
    if part.has_print is False:
        return "explicit_exclusion"
    if not part.print_file and part.ticket_type.upper() == "PURCHASED" and part.raw_material:
        return "purchased_raw_material"
    return None


class PrintResolver:
    """One operation's Drawing Match and Print Inclusion decisions.

    Files are ordered, currently readable references, not captured asset bytes.
    Documents must still fail explicitly if a selected asset changes or vanishes.
    """

    def __init__(self, drawings_path: str | None):
        from book_builder.drawing_manager import DrawingManager

        self._drawings = DrawingManager(drawings_path)

    def resolve_many(self, parts: Iterable[PrintPart]) -> tuple[PrintResolution, ...]:
        return tuple(self.resolve(part) for part in parts)

    def resolve(self, part: PrintPart) -> PrintResolution:
        number = part.part_number.upper()
        exclusion = print_exclusion(part)
        if exclusion is not None:
            return PrintResolution(number, exclusion=exclusion)

        def problem(reason, filename=""):
            return PrintResolution(number, problems=(DrawingProblem(number, reason, filename),))

        try:
            if not self._drawings.available:
                return problem("root_unavailable")
            matched = (
                self._drawings.find_file(part.print_file) if part.print_file else self._drawings.find_drawing(number)
            )
        except OSError:
            return problem("root_unavailable")
        if matched is None:
            return problem("custom_file_missing", part.print_file) if part.print_file else problem("no_association")
        paths = matched if isinstance(matched, list) else [matched]
        files = []
        problems = []
        for path in paths:
            reason = self._drawings.file_problem(path)
            if reason:
                if part.print_file and reason == "file_missing":
                    reason = "custom_file_missing"
                problems.append(DrawingProblem(number, reason, path.name))
            else:
                files.append(str(path))
        return PrintResolution(number, tuple(files), problems=tuple(problems))


class PartNotFound(ValueError):
    """The requested Part Number is absent from the selected source view."""


class ProductionCatalog:
    """Query retained source and canonical plans through the desktop contract.

    Recreate this owner on backend replacement. Snapshot and Planning retain
    source/capture ownership; Catalog owns projection and drawing membership.
    Drawing refresh invalidates membership, and a changed root cannot reuse the
    previous root's index. Print Inclusion shares the approved file order across
    preflight and packet generation; these references do not capture resource bytes.
    """

    def __init__(
        self,
        *,
        snapshot: PcmrpSnapshot | CatalogSnapshot,
        planning: ProductionPlanning,
        db: DatabaseBackend | None = None,
        resolve_data_subdir: Callable[[str], str | None] | None = None,
        retain_inventory_rows: bool = False,
    ):
        self._source = snapshot
        self._planning = planning
        self._db = db
        self._resolve_data_subdir = resolve_data_subdir
        self._drawing_parts_cache: tuple[str, set[str]] | None = None
        self._retain_inventory_rows = retain_inventory_rows
        self._inventory_rows = None

    def invalidate_drawings(self) -> None:
        """Observe drawing membership again after the existing refresh event."""
        self._drawing_parts_cache = None

    def freshness(self) -> dict[str, Any]:
        """Freshness of the current operation's retained source view."""
        return {
            "last_load": self._source.reader.get_snapshot_time(),
            "is_stale": self._source.reader.is_stale(),
            "offline": self._source.offline,
        }

    def resolve_prints(
        self, parts: Iterable[PrintPart], params: dict[str, Any] | None = None
    ) -> tuple[PrintResolution, ...]:
        """Resolve a batch using the currently selected Catalog drawing root."""
        return PrintResolver(self.resolve_drawings_path(params)).resolve_many(parts)

    def _get_drawing_parts_set(self) -> set[str] | None:
        from book_builder.drawing_manager import DrawingManager

        drawings_path = self.resolve_drawings_path()
        if not drawings_path:
            return None
        if self._drawing_parts_cache is None or self._drawing_parts_cache[0] != drawings_path:
            manager = DrawingManager(drawings_path)
            self._drawing_parts_cache = (drawings_path, set(manager._ensure_index()))
        return self._drawing_parts_cache[1]

    def part_planning(self, params: dict[str, Any]) -> Any:
        """Return canonical system-wide planning for one Part Number."""
        with self._planning.operation():
            part_number = str(params["part_number"]).strip().upper()
            part = self._source.reader.get_part(part_number)
            if not part:
                raise PartNotFound(f"Part not found: {part_number}")
            try:
                inventory = self._planning.inventory()
            except Exception as exc:
                raise RuntimeError(f"Canonical Production Planning unavailable for {part_number}: {exc}") from exc
            plan = inventory.view
            result = inventory.part(part_number)
            logger.info(
                json.dumps(
                    {
                        "event": "inventory_planning",
                        "part_number": part_number,
                        "snapshot_id": plan["snapshot_id"],
                        "policy_version": plan["policy_version"],
                        "authoritative_path": "canonical",
                    }
                )
            )
            return {
                "mode": plan["mode"],
                "authoritative_path": plan["authoritative_path"],
                "writes_permitted": plan["writes_permitted"],
                "snapshot_id": plan["snapshot_id"],
                "as_of_date": plan["as_of_date"],
                "policy_version": plan["policy_version"],
                "system_demand": result["system_demand"],
                "effective_available": result["planning_available"],
                "net_needed": result["to_make"],
                "on_hand": result["planning_eligible_on_hand"],
                "on_order": result["aggregate_on_order"],
                "open_purchase_supply": result["open_purchase_supply"],
                "allocated_supply": result["allocated_supply"],
                "allocated_purchase_supply": result["allocated_purchase_supply"],
                "inventory_deficit": result["inventory_deficit"],
                **({"stock_targets": result["stock_targets"]} if "stock_targets" in result else {}),
                "evidence": result["evidence"],
                "freshness": self.freshness(),
            }

    def resolve_drawings_path(self, params: dict[str, Any] | None = None) -> str | None:
        """Resolve the drawings directory from params, db config, or auto-discovery.

        Checks in order:
          1. params["drawings_path"] if provided
          2. db config "drawings_path"
          3. Auto-discover next to db or in data/drawings/
        """
        if params:
            drawings_path = params.get("drawings_path", "")
            if drawings_path:
                return drawings_path
        drawings_path = self._db.get_config("drawings_path", "") if self._db is not None else None
        if drawings_path:
            return drawings_path
        return self._resolve_data_subdir("drawings") if self._resolve_data_subdir is not None else None

    def list_drawings(self, params: dict[str, Any]) -> Any:
        """List drawing PDFs with match indicators.

        Params:
            query: optional search string to filter filenames.
            limit: max rows to return (0 = all, default: 0).
            offset: row offset for pagination (default: 0).

        When limit > 0, returns {"items": [...], "total": N}.
        When limit == 0 (default), returns a flat list for backward compat.
        """
        from pathlib import Path

        from book_builder.drawing_manager import extract_part_number

        drawings_path = self.resolve_drawings_path(params)
        if not drawings_path:
            raise RuntimeError("Drawings path not configured. Use Settings to set the drawings path.")
        directory = Path(drawings_path)
        if not directory.is_dir():
            raise RuntimeError(f"Drawings path is not a directory: {drawings_path}")

        matcher = SearchQuery(params.get("query") or "")
        limit = int(params.get("limit", 0))
        offset = int(params.get("offset", 0))

        # Phase 1: Scan directory and collect candidate PDFs
        pdfs = []
        for entry in sorted(directory.iterdir(), key=lambda p: p.name.lower()):
            if not entry.is_file() or entry.suffix.lower() != ".pdf":
                continue
            stem = entry.stem.upper()
            if not matcher.matches(stem):
                continue
            pdfs.append(entry)

        total = len(pdfs)

        # Apply pagination
        if limit > 0:
            pdfs = pdfs[offset : offset + limit]

        # Phase 2: Batch-lookup all candidate part numbers in one query
        pn_candidates = set()
        pn_map: dict[str, tuple[str, str]] = {}  # filename -> (extracted_pn, stem)
        for pdf in pdfs:
            stem = pdf.stem.upper()
            clean_pn = extract_part_number(stem).upper()
            pn_candidates.add(stem)
            if clean_pn != stem:
                pn_candidates.add(clean_pn)
            pn_map[pdf.name] = (clean_pn, stem)

        parts_batch = self._source.snapshot.get_parts_batch(list(pn_candidates))

        # Phase 3: Assemble results using batch lookup
        results = []
        for pdf in pdfs:
            clean_pn, stem = pn_map[pdf.name]
            matched_part = ""
            part_description = ""

            part = parts_batch.get(stem)
            if not part and clean_pn != stem:
                part = parts_batch.get(clean_pn)
            if part:
                matched_part = part["partno"]
                part_description = part.get("descript", "")

            stat = pdf.stat()
            results.append(
                {
                    "filename": pdf.name,
                    "matched": bool(matched_part),
                    "matched_part": matched_part,
                    "part_description": part_description,
                    "file_size": stat.st_size,
                    "modified_date": datetime.fromtimestamp(stat.st_mtime).isoformat(),
                }
            )

        if limit > 0:
            return {"items": results, "total": total}
        return results

    def prepare_inventory(self, previous=None):
        """Warm a pinned catalog. Reuse only rows backed by identical immutable inputs."""
        from book_builder.inventory_query import prepare_inventory_rows

        with self._planning.operation() as capture:
            plan = self._planning.inventory().view
            prior_rows = previous._inventory_rows if previous else None
            self._inventory_rows = (
                plan["snapshot_id"],
                prepare_inventory_rows(
                    capture.part_records,
                    plan["parts"],
                    self._planning.resolved_parts(),
                    previous=prior_rows[1] if prior_rows else None,
                ),
            )

    def _query_inventory(
        self,
        params: dict[str, Any],
        *,
        limit: int,
        offset: int,
    ) -> tuple[dict[str, Any], Mapping[str, Any]]:
        with self._planning.operation():
            from book_builder.inventory_query import query_inventory

            plan = self._planning.inventory().view
            resolved = self._planning.resolved_parts()
            source = self._planning.capture().part_records
            prepared = None
            if self._retain_inventory_rows:
                if self._inventory_rows is None or self._inventory_rows[0] != plan["snapshot_id"]:
                    self.prepare_inventory()
                prepared = self._inventory_rows[1]
            result = query_inventory(
                self._source.reader.snapshot,
                search=params.get("search"),
                type_filter=params.get("type_filter"),
                quick_filter=params.get("quick_filter"),
                shortages_and_delivery_risks=params.get("shortages_and_delivery_risks", False),
                column_filters=params.get("column_filters"),
                sort_field=params.get("sort_field", "partno"),
                sort_dir=params.get("sort_dir", "asc"),
                limit=limit,
                offset=offset,
                planning_by_part=plan["parts"],
                resolved_by_part=resolved,
                source_parts=source,
                prepared_rows=prepared,
            )
            return result, plan

    def query_inventory(self, params: dict[str, Any]) -> Any:
        """Server-side filtered/sorted/paginated inventory query."""
        result, plan = self._query_inventory(
            params,
            limit=int(params.get("limit", 200)),
            offset=int(params.get("offset", 0)),
        )

        # Enrich items with has_drawing flag
        drawing_parts = self._get_drawing_parts_set()
        if drawing_parts is not None:
            for item in result["items"]:
                item["has_drawing"] = item["partno"].upper() in drawing_parts

        result["planning"] = {
            "mode": plan["mode"],
            "authoritative_path": plan["authoritative_path"],
            "writes_permitted": plan["writes_permitted"],
            "snapshot_id": plan["snapshot_id"],
            "as_of_date": plan["as_of_date"],
            "policy_version": plan["policy_version"],
        }
        logger.info(
            json.dumps(
                {
                    "event": "inventory_planning_query",
                    "snapshot_id": plan["snapshot_id"],
                    "policy_version": plan["policy_version"],
                    "authoritative_path": "canonical",
                }
            )
        )

        return result

    def filter_values(self, params: dict[str, Any]) -> Any:
        """Return distinct values for a column with cross-filter behavior."""
        from book_builder.inventory_query import PLANNING_FIELDS

        column = params["column"]
        if column not in self._source.snapshot.ALLOWED_FIELDS | PLANNING_FIELDS:
            return []

        query_params = dict(params)
        query_params["column_filters"] = {
            field: value for field, value in (params.get("column_filters") or {}).items() if field != column
        }
        result, _plan = self._query_inventory(
            query_params,
            limit=1_000_000,
            offset=0,
        )
        values = {item[column] for item in result["items"] if item.get(column) is not None and item.get(column) != ""}
        return sorted(values, key=lambda value: str(value))

    def search_assemblies(self, params: dict[str, Any]) -> Any:
        """Search for assembly parts only (part_assy = 'A')."""
        with self._planning.operation():
            query = params.get("query", "")
            limit = params.get("limit", 50)
            parts = self._source.reader.search_assemblies(query, limit)
            resolved = self._planning.resolved_parts()
            for part in parts:
                part["partno"] = normalize_part_number(part["partno"])
                part["parttype"] = resolved[part["partno"]]["parttype"]
            return parts

    def where_used(self, params: dict[str, Any]) -> Any:
        """Find parent assemblies containing a given part.

        Params:
            part_number: the part to look up.

        Returns list of dicts with part_number and description.
        """
        part_number = params["part_number"]
        return self._source.snapshot.get_where_used(part_number)

    def aerials_using_part(self, params: dict[str, Any]) -> Any:
        """Find which aerials use a given part number (reverse BOM lookup).

        Params:
            part_number: the part to look up.

        Returns list of { aerial_id, model, qty_required }.
        """
        from book_builder.reverse_lookup import get_aerials_using_part

        part_number = params.get("part_number", "")
        return get_aerials_using_part(self._source.reader, part_number)
