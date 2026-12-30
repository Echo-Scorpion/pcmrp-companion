"""Canonical Production Planning calculations and evidence.

The public interface accepts one immutable input snapshot and returns evidence;
it never writes business or PCMRP data. Migrated Production Core callers use
this module as their only executable planning policy.
"""

from __future__ import annotations

import copy
import hashlib
import json
import re
from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping
from dataclasses import InitVar, dataclass, field, replace
from datetime import date
from decimal import Decimal
from functools import cached_property
from itertools import chain
from types import MappingProxyType
from typing import Any, Literal

from pcmrp.bom_requirements import BuildRequirements, RequirementLine
from pcmrp.models import AERIAL_PREFIXES
from pcmrp.planning_inputs import CompanionPlanningInputs, PlanningConfiguration
from pcmrp.source_dates import bom_line_effective, parse_source_date
from pcmrp.sourcing import SupplyMethod, resolve_supply_methods

AVAILABLE = "AVAILABLE"
_AERIAL_SERIAL = re.compile(rf"(?:{'|'.join(AERIAL_PREFIXES)})[0-9]+")
_OPEN_PURCHASE_STATUSES = {"ISSUED", "OPEN", "PARTIAL", "RELEASED", "SUBMITTED"}


@dataclass(frozen=True)
class InventoryAreaRule:
    area_slot: str
    classification: str


@dataclass(frozen=True)
class InventoryAreaPolicy:
    version: str
    rules: tuple[InventoryAreaRule, ...]


@dataclass(frozen=True)
class PartSnapshot:
    part_number: str
    part_assy: str
    description: str
    aggregate_on_order: float
    minimum_stock: float = 0.0
    maximum_stock: float = 0.0


@dataclass(frozen=True)
class BomLineSnapshot:
    parent_part_number: str
    component_part_number: str
    quantity_per: float
    item_number: str


@dataclass(frozen=True)
class InventoryAreaQuantity:
    part_number: str
    area_slot: str
    quantity: float


@dataclass(frozen=True)
class PurchaseSupplySnapshot:
    supply_id: str
    part_number: str
    quantity_ordered: float
    quantity_received: float
    available_date: str | None
    status: str
    held: bool = False
    blanket_released: bool = True
    peg_demand_id: str | None = None

    @property
    def outstanding_quantity(self) -> Decimal:
        return max(Decimal(0), Decimal(str(self.quantity_ordered)) - Decimal(str(self.quantity_received)))


@dataclass(frozen=True)
class DemandSnapshot:
    demand_id: str
    sales_order: str
    root_part_number: str
    quantity: float
    need_by_date: str | None
    stock_target: Literal[False, "minimum_stock", "inventory_deficit"] = False


def _canonical_bytes(value) -> bytes:
    return json.dumps(
        value,
        default=lambda item: dict(item) if isinstance(item, MappingProxyType) else vars(item),
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")


@dataclass(frozen=True)
class _SourceEncoding:
    """Resume the format-12 hash after the unchanged BOM. Only the suffix needs to stay in memory."""

    resume: Callable[[], Any]
    suffix: bytes

    def identity(self, configuration: PlanningConfiguration) -> str:
        digest = self.resume()
        digest.update(_canonical_bytes(configuration))
        digest.update(self.suffix)
        return f"planning:{digest.hexdigest()[:20]}"


@dataclass(frozen=True)
class PlanningSnapshot:
    snapshot_id: str
    as_of_date: str
    policy: InventoryAreaPolicy
    parts: tuple[PartSnapshot, ...]
    bom_lines: tuple[BomLineSnapshot, ...]
    inventory: tuple[InventoryAreaQuantity, ...]
    purchase_supply: tuple[PurchaseSupplySnapshot, ...]
    demands: tuple[DemandSnapshot, ...]
    configuration: PlanningConfiguration | None = None
    part_records: Mapping[str, Mapping[str, Any]] = field(default_factory=lambda: MappingProxyType({}))
    # Source BOM tuples retain the reader's column order, including annotations.
    bom_records: tuple[tuple[Any, ...], ...] = ()
    sales_records: tuple[Mapping[str, Any], ...] = ()
    source_time: str | None = None
    _encoding: _SourceEncoding | None = field(default=None, repr=False, compare=False)

    @cached_property
    def sourcing(self) -> Mapping[str, SupplyMethod]:
        records = self.part_records or {part.part_number: {"PART_ASSY": part.part_assy} for part in self.parts}
        return MappingProxyType(resolve_supply_methods(records, self.bom_lines, self.configuration))

    @cached_property
    def material_assemblies(self) -> frozenset[str]:
        """Native Parts can require a finished unit without releasing a reference BOM."""
        sourcing = self.sourcing
        return frozenset(
            part.part_number
            for part in self.parts
            if part.part_assy != "P" and sourcing.get(part.part_number) == "make"
        )

    @cached_property
    def backlog_aerials(self) -> frozenset[str]:
        """The shop releases a serial's materials by switching it to Assembly in pc/MRP."""
        return frozenset(
            part.part_number
            for part in self.parts
            if part.part_assy != "A" and _AERIAL_SERIAL.fullmatch(part.part_number)
        )


def _copy_plan_payload(value):
    """Copy a JSON result tree without deepcopy's object-graph bookkeeping."""
    if isinstance(value, (dict, MappingProxyType)):
        return {key: _copy_plan_payload(child) for key, child in value.items()}
    if isinstance(value, (list, tuple)):
        return [_copy_plan_payload(child) for child in value]
    if isinstance(value, Decimal):
        return float(value)
    # Canonical result leaves are immutable JSON scalars. Preserve other types
    # defensively if a future caller adds one to the internal result schema.
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    return copy.deepcopy(value)


_PLAN_SCALARS = (str, int, float, bool, Decimal)


def _freeze_inventory_payload(value):
    """Keep immutable shortage quantities exact until _copy_plan_payload exports JSON."""
    if value is None or isinstance(value, _PLAN_SCALARS):
        return value
    if isinstance(value, (list, tuple)):
        return tuple(map(_freeze_inventory_payload, value))
    if isinstance(value, (dict, Mapping)):
        return MappingProxyType({key: _freeze_inventory_payload(child) for key, child in value.items()})
    raise TypeError(f"Unsupported Inventory plan value: {type(value).__name__}")


@dataclass(frozen=True)
class InventoryPlan:
    _payload: Mapping[str, Any]
    # Internal, single-unit order lines retained at the point of allocation for Book review.
    # Never exported through the Inventory, Purchasing or Report schemas.
    _book_lines: Mapping[str, tuple] = field(default_factory=lambda: MappingProxyType({}), repr=False)
    _booked: _BookedAllocation | None = field(default=None, repr=False, compare=False)
    # Internal links from the allocator. The source demand identity itself can
    # contain slashes, so consumers must not infer a parent from a display ID.
    _occurrence_parents: Mapping[str, str | None] = field(
        default_factory=lambda: MappingProxyType({}), repr=False, compare=False
    )

    # Used only while publishing a complete reallocation over the same pinned inputs.
    _previous: InitVar[InventoryPlan | None] = None

    def __post_init__(self, _previous):
        payload = _freeze_inventory_payload(self._payload)
        if _previous is not None:
            # Unvisited rows are already frozen. Retain neither the earlier plan
            # nor its Book lines, ledger or query caches.
            parts = MappingProxyType({**_previous.view["parts"], **payload["parts"]})
            payload = MappingProxyType({**payload, "parts": parts})
        object.__setattr__(self, "_payload", payload)

    @property
    def view(self) -> Mapping[str, Any]:
        """Read the complete immutable plan without copying every part's evidence."""
        return self._payload

    def occurrence_parent(self, demand_id: str) -> str | None:
        """Return the parent in the exact allocation, or None for a demand root."""
        return self._occurrence_parents[demand_id]

    def book_selections(self, demands):
        """Reuse complete one-unit line allocations; partial or additional units need a fresh ledger."""
        if not demands or any(demand.demand_id not in self._book_lines for demand in demands):
            return None
        selections = []
        exact = {}
        for demand in demands:
            root, *children = self._book_lines[demand.demand_id]
            selections.append(
                {
                    "demand_id": demand.demand_id,
                    "sales_order": demand.sales_order,
                    "root_part_number": demand.root_part_number,
                    "quantity": demand.quantity,
                    "need_by_date": demand.need_by_date,
                    "root_planning": _copy_plan_payload(root),
                    "nodes": _copy_plan_payload(children),
                }
            )
            exact.update((node["demand_id"], node["to_make"]) for node in children)
        metadata = {key: value for key, value in self._payload.items() if key != "parts"}
        return {**metadata, "selections": selections}, exact

    def additional_unit_nodes(self, root: str):
        """Use the same allocator for one additional unit after open orders and shelf minima."""
        if self._booked is None:
            return None
        nodes, _ = _plan_canonical_selected(
            _additional_unit(root, 1),
            self._booked.requirements.fresh_walks(),
            self._booked.ledger.fork(),
            self._booked.prior_gross,
        )
        return nodes[1:]

    def part(self, part_number: str) -> dict[str, Any]:
        """Export independently mutable quantities and evidence for one part."""
        return _copy_plan_payload(self._payload["parts"][part_number])

    def to_dict(self) -> dict[str, Any]:
        return _copy_plan_payload(self._payload)


@dataclass(frozen=True)
class ProductionOrdersPlan:
    _payload: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return _copy_plan_payload(self._payload)


@dataclass(frozen=True)
class BookPlan:
    _payload: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return _copy_plan_payload(self._payload)

    def exact_shortages(self) -> dict[str, Decimal]:
        """Return immutable internal quantities for the final queue ceiling."""
        return {
            node["demand_id"]: node["to_make"]
            for selection in self._payload["selections"]
            for node in selection["nodes"]
        }


def planning_as_of_date() -> str:
    """Return the local business date used by captures and their cache keys."""
    return date.today().isoformat()


def capture_purchase_supply(
    inputs: CompanionPlanningInputs, demands: Iterable[DemandSnapshot]
) -> tuple[PurchaseSupplySnapshot, ...]:
    """Read retained Companion purchases and their historical demand pegs."""
    schedule_rows = inputs.schedule_orders
    # Only map historical purchase pegs. Retired schedule status cannot suppress
    # an open Sales Order line in the source snapshot.
    schedule_order_to_demand: dict[int, str] = {}
    unique_demands: dict[tuple[str, str], str | None] = {}
    for demand in demands:
        key = demand.sales_order, demand.root_part_number
        unique_demands[key] = None if key in unique_demands else demand.demand_id
    for row in schedule_rows:
        key = str(row.get("sales_order", "")).strip(), str(row.get("aerial_id", "")).strip().upper()
        demand_id = unique_demands.get(key)
        if demand_id is not None:
            schedule_order_to_demand[int(row["id"])] = demand_id

    return tuple(
        PurchaseSupplySnapshot(
            supply_id=(
                f"pcmrp-po-line:{row['po_number']}:{row['source_line_id']}"
                if row.get("source_line_id")
                else f"po-line:{row['id']}"
            ),
            part_number=str(row["part_number"]).strip().upper(),
            quantity_ordered=float(row.get("qty_ordered", 0) or 0),
            quantity_received=float(row.get("qty_received", 0) or 0),
            available_date=_iso_date(row.get("expected_date")),
            status=str(row.get("status", "")).strip(),
            held=str(row.get("status", "")).strip().upper() == "HELD",
            blanket_released=(
                row.get("blanket_po_id") is None
                or str(row.get("status", "")).strip().upper() in _OPEN_PURCHASE_STATUSES | {"HELD"}
            ),
            peg_demand_id=(
                schedule_order_to_demand.get(int(row["order_id"])) if row.get("order_id") is not None else None
            ),
        )
        for row in inputs.purchase_orders
    )


def capture_planning_snapshot(
    snapshot_reader: Any,
    db: Any,
    *,
    inputs: CompanionPlanningInputs | None = None,
    as_of: date | None = None,
    source_purchase_supply: tuple[PurchaseSupplySnapshot, ...] | None = None,
) -> PlanningSnapshot:
    """Capture every planning input once for deterministic canonical planning.

    The service may explicitly supply purchases from its admitted source cut.
    That replaces the legacy purchase input; mixing both authorities is rejected.
    Existing desktop callers continue to use retained Companion purchases.
    """
    with snapshot_reader.planning_read():
        if as_of is not None and type(as_of) is not date:
            raise ValueError("Planning date must be a date without a time")
        return _capture_planning_snapshot(
            snapshot_reader,
            inputs or db.capture_planning_inputs(),
            as_of=as_of,
            source_purchase_supply=source_purchase_supply,
        )


def _capture_planning_snapshot(
    snapshot_reader: Any,
    inputs: CompanionPlanningInputs,
    *,
    as_of: date | None = None,
    source_purchase_supply: tuple[PurchaseSupplySnapshot, ...] | None = None,
) -> PlanningSnapshot:
    if source_purchase_supply is not None:
        if inputs.purchase_orders:
            raise ValueError("Source purchases cannot be mixed with retained Companion purchases")
        if (
            not isinstance(source_purchase_supply, tuple)
            or any(not isinstance(line, PurchaseSupplySnapshot) for line in source_purchase_supply)
            or len({line.supply_id for line in source_purchase_supply}) != len(source_purchase_supply)
        ):
            raise ValueError("Source purchase supply must have unique immutable line identities")
    as_of_date = as_of.isoformat() if as_of is not None else planning_as_of_date()
    policy = InventoryAreaPolicy(
        version="stores-paint-v1",
        rules=(InventoryAreaRule("STORES", AVAILABLE), InventoryAreaRule("AREA2", AVAILABLE)),
    )
    parts: list[PartSnapshot] = []
    inventory: list[InventoryAreaQuantity] = []
    part_records = {}
    for row in snapshot_reader.get_all_parts():
        part_number = str(row.get("PARTNO", "")).strip().upper()
        if not part_number:
            continue
        part_records[part_number] = MappingProxyType(dict(row))
        stores_qty = float(row.get("ONHAND", 0) or 0)
        paint_qty = float(row.get("AREA2QTY", 0) or 0)
        aggregate_on_order = float(row.get("ONORDER", 0) or 0)
        parts.append(
            PartSnapshot(
                part_number=part_number,
                part_assy=str(row.get("PART_ASSY", "")).strip().upper(),
                description=str(row.get("DESCRIPT", "")).strip(),
                aggregate_on_order=aggregate_on_order,
                minimum_stock=max(0.0, float(row.get("MINQTY") or 0)),
                maximum_stock=max(0.0, float(row.get("MAXQTY") or 0)),
            )
        )
        if stores_qty != 0:
            inventory.append(InventoryAreaQuantity(part_number, "STORES", stores_qty))
        for slot in range(2, 21):
            quantity = paint_qty if slot == 2 else float(row.get(f"AREA{slot}QTY", 0) or 0)
            if quantity != 0:
                inventory.append(InventoryAreaQuantity(part_number, f"AREA{slot}", quantity))

    bom_records = snapshot_reader.get_all_bom_rows()
    bom_date = date.fromisoformat(as_of_date)
    bom_lines = tuple(
        BomLineSnapshot(
            parent_part_number=str(parent).strip().upper(),
            component_part_number=str(component).strip().upper(),
            quantity_per=float(quantity or 0),
            item_number=str(item or "").strip(),
        )
        for parent, component, quantity, item, _memo, start, end in bom_records
        if bom_line_effective(start, end, bom_date)
    )

    demands: list[DemandSnapshot] = []
    occurrences: dict[tuple[str, str], int] = defaultdict(int)
    sales_records = tuple(MappingProxyType(dict(row)) for row in snapshot_reader.get_open_sales_orders())
    for row in sales_records:
        sales_order = str(row.get("SONO", "")).strip()
        part_number = str(row.get("PARTNO", "")).strip().upper()
        remaining = float(
            max(Decimal(0), Decimal(str(row.get("QTYORD", 0) or 0)) - Decimal(str(row.get("QTYFILL", 0) or 0)))
        )
        if not sales_order or part_number not in part_records or remaining <= 0:
            continue
        key = sales_order, part_number
        occurrences[key] += 1
        demands.append(
            DemandSnapshot(
                demand_id=f"demand:{sales_order}:{part_number}:{occurrences[key]}",
                sales_order=sales_order,
                root_part_number=part_number,
                quantity=remaining,
                need_by_date=_iso_date(row.get("DATEREQ")),
            )
        )

    purchase_supply = (
        capture_purchase_supply(inputs, demands) if source_purchase_supply is None else source_purchase_supply
    )
    if inputs.accepted_arrivals and source_purchase_supply is not None:
        from .purchase_timing import scheduled_supply

        purchase_supply = scheduled_supply(snapshot_reader.snapshot.conn, purchase_supply, inputs.accepted_arrivals)

    unsigned = PlanningSnapshot(
        snapshot_id="",
        as_of_date=as_of_date,
        policy=policy,
        parts=tuple(parts),
        bom_lines=bom_lines,
        inventory=tuple(inventory),
        purchase_supply=purchase_supply,
        demands=tuple(demands),
        configuration=inputs.configuration,
        part_records=MappingProxyType(part_records),
        bom_records=bom_records,
        sales_records=sales_records,
        source_time=snapshot_reader.get_snapshot_time(),
    )
    # Keep the exact format-12 content identity used by Books and audit history.
    # Each identity gets a private copy of the same SHA-256 state.
    prefix = hashlib.sha256(
        _canonical_bytes({"as_of_date": as_of_date, "bom": bom_records, "capture_format": 12})[:-1]
        + b',"configuration":'
    )
    encoding = _SourceEncoding(
        prefix.copy,
        b","
        + _canonical_bytes(
            {
                "demands": unsigned.demands,
                "parts": part_records,
                "policy": policy,
                "purchase_supply": purchase_supply,
                "sales": sales_records,
            }
        )[1:],
    )
    return replace(
        unsigned,
        snapshot_id=encoding.identity(inputs.configuration),
        _encoding=encoding if source_purchase_supply is not None else None,
    )


def _local_type_edits(before, after):
    """Only type assignments are local. Raw material and location can affect parents."""
    if before is None or before.part_types != after.part_types or before.lead_overrides != after.lead_overrides:
        return None
    changed = set()
    for number in before.overrides.keys() | after.overrides.keys():
        old = before.overrides.get(number, {})
        new = after.overrides.get(number, {})
        if old != new:
            # A first assignment creates a row with its own primary key and
            # null values for the remaining fields. Keep that change local too.
            if any(
                old.get(key) != new.get(key)
                for key in old.keys() | new.keys()
                if key not in ("part_number", "ticket_type")
            ):
                return None
            changed.add(number)
    return changed


def reconfigure_inventory(
    snapshot: PlanningSnapshot, inventory: InventoryPlan, configuration: PlanningConfiguration
) -> tuple[PlanningSnapshot, InventoryPlan, set[str] | None]:
    """Change just the configuration of a pinned source, never its demand or supply.

    The only configuration input to _inventory_rows is which BOMs may explode.
    When that set changes, require the normal allocator, including Book lines and
    negative stock. Display classification and purchase sizing always use the new
    configuration, even when the underlying allocation can be shared.
    """
    if snapshot._encoding is None or inventory.view["snapshot_id"] != snapshot.snapshot_id:
        raise ValueError("A matching pinned Inventory calculation is required")
    updated = replace(snapshot, configuration=configuration, snapshot_id=snapshot._encoding.identity(configuration))
    changed = _local_type_edits(snapshot.configuration, configuration) if snapshot.part_records else None
    if changed is not None:
        # Seed the new capture's cached property, never the published predecessor.
        methods = dict(snapshot.sourcing)
        if changed:
            methods.update(
                resolve_supply_methods(snapshot.part_records, snapshot.bom_lines, configuration, numbers=changed)
            )
        object.__setattr__(updated, "sourcing", MappingProxyType(methods))
    if updated.material_assemblies != snapshot.material_assemblies:
        plan = _complete_inventory(updated, retain_book_lines=inventory._booked is not None, previous=inventory)
        return updated, plan, changed
    # All evidence in an InventoryPlan is frozen. Share it and its fork-only
    # ledger, giving the new view its own metadata without changing old readers.
    retained = copy.copy(inventory)
    payload = MappingProxyType({**inventory.view, "snapshot_id": updated.snapshot_id})
    object.__setattr__(retained, "_payload", payload)
    return updated, retained, changed


def quantity_total(values: Iterable[float | Decimal]) -> float:
    """Add source quantities as decimals, converting only the published total to JSON's number type."""
    return float(sum((Decimal(str(value)) for value in values if value), Decimal(0)))


def net_shortage_quantity(shortages: Iterable[Mapping[str, Any]]) -> Decimal:
    """Sum the ledger's uncovered requirements before converting to display or purchase units."""
    return sum((Decimal(str(row["quantity"])) for row in shortages), Decimal(0))


def stores_and_paint_on_hand(part: Mapping[str, Any]) -> float:
    """Physical Stores + Paint stock shown on the descriptive BOM, before allocation."""
    return quantity_total((part.get("ONHAND") or 0, part.get("AREA2QTY") or part.get("area2qty") or 0))


def _planning_demands(snapshot: PlanningSnapshot, parts: dict[str, PartSnapshot]) -> list[DemandSnapshot]:
    # Reserve each part's minimum once for the whole business day. It is independent
    # of the number of sales lines and cannot claim a purchase pegged to a customer.
    floors = [
        DemandSnapshot(
            f"minimum-stock:{part.part_number}",
            "",
            part.part_number,
            part.minimum_stock,
            snapshot.as_of_date,
            stock_target="minimum_stock",
        )
        for part in sorted(parts.values(), key=lambda part: part.part_number)
        if part.minimum_stock > 0 or part.maximum_stock > 0
    ]
    sales = (demand for demand in snapshot.demands if demand.root_part_number in parts)
    return floors + sorted(sales, key=_demand_order_key)


def inventory_demand_roots(snapshot: PlanningSnapshot) -> set[str]:
    """Every possible starting part of this capture, including deficits before any are claimed."""
    parts = {part.part_number: part for part in snapshot.parts}
    ledger = _SupplyLedger(snapshot)
    return {
        d.root_part_number
        for d in chain(_planning_demands(snapshot, parts), ledger.remaining_deficit_demands(snapshot.as_of_date))
    }


def _build_requirements(snapshot: PlanningSnapshot) -> BuildRequirements:
    bom_by_parent: dict[str, list[BomLineSnapshot]] = defaultdict(list)
    for line in snapshot.bom_lines:
        bom_by_parent[line.parent_part_number].append(line)

    def children(part_number: str):
        return (
            RequirementLine(line.component_part_number, line.item_number, line.quantity_per)
            for line in bom_by_parent.get(part_number, ())
        )

    return BuildRequirements(children, snapshot.material_assemblies.__contains__)


def _inventory_rows(
    snapshot: PlanningSnapshot,
    *,
    retain_book_lines: bool,
    material_preview: bool,
    occurrence_parents: dict[str, str | None] | None = None,
    previous: InventoryPlan | None = None,
    demand_parts: frozenset[str] = frozenset(),
):
    """Net all identifiable open sales lines against a single supply ledger."""

    part_by_number = {part.part_number: part for part in snapshot.parts}
    # Only a configuration handoff over the same sealed source supplies a
    # previous plan. Retain its index and immutable lines, never a decision
    # to build an assembly, a signed traversal, or any claims on stock.
    if previous is not None and previous._booked is not None:
        requirements = previous._booked.requirements.fresh_walks(is_assembly=snapshot.material_assemblies.__contains__)
    else:
        requirements = _build_requirements(snapshot)
    ledger = _SupplyLedger(snapshot)
    prior_gross: dict[str, Decimal] = defaultdict(Decimal)
    nodes: list[dict[str, Any]] = []
    calculation_evidence: dict[str, list[dict[str, Any]]] = {
        "demands": [],
        "allocations": [],
        "shortages": [],
        "inventory_deficits": [],
    }
    book_lines = {}
    inventory_demands = []

    def allocate(demand):
        inventory_demands.append(demand)
        demand_nodes, demand_evidence = _plan_canonical_selected(
            demand, requirements, ledger, prior_gross, material_preview=material_preview
        )
        if retain_book_lines and not demand.stock_target and demand.quantity == 1:
            # Prior competing demand, minimum-stock replenishment and pegged receipts have
            # already affected this same ledger. A full one-unit Book consumes this exact line.
            book_lines[demand.demand_id] = tuple(
                MappingProxyType({**node, "path": tuple(node["path"])}) for node in demand_nodes
            )
        if not material_preview:
            nodes.extend(demand_nodes)
        for evidence_type in calculation_evidence:
            calculation_evidence[evidence_type].extend(demand_evidence[evidence_type])
        occurrence_ids = {}
        for node in demand_nodes:
            if occurrence_parents is not None:
                path = tuple(node["path"])
                occurrence_ids[path] = node["demand_id"]
                occurrence_parents[node["demand_id"]] = occurrence_ids[path[:-1]] if path else None
            prior_gross[node["part_number"]] += Decimal(str(node["qty_required"]))

    for demand in _planning_demands(snapshot, part_by_number):
        allocate(demand)
    booked = None
    if retain_book_lines:
        # Component review inserts one extra unit at exactly this boundary.
        # Inventory's separate negative-shelf pass must never consume its supply.
        booked = _BookedAllocation(requirements.fresh_walks(), ledger, prior_gross.copy())
        ledger = ledger.fork()
    for demand in ledger.remaining_deficit_demands(snapshot.as_of_date):
        allocate(demand)

    relevant_demands: dict[str, set[str]] = defaultdict(set)
    for row in calculation_evidence["demands"]:
        relevant_demands[row["part_number"]].add(row["planning_demand_id"])
    refresh_parts = None
    if previous is not None:
        # Every claim, including a minimum or deficit, records demand. Rebuild
        # supply for previous claimants too, so lost demand releases receipts.
        # Only rows untouched by both full walks can retain their frozen proof.
        refresh_parts = set(relevant_demands)
        refresh_parts.update(number for number, row in previous.view["parts"].items() if row["evidence"]["demands"])
    supply_evidence = _inventory_supply_evidence(
        snapshot, ledger, relevant_demands, inventory_demands, include_parts=refresh_parts
    )
    supply_kind = {} if material_preview else {row["supply_id"]: row["kind"] for row in supply_evidence}
    nodes_by_part: dict[str, list[dict[str, Any]]] = defaultdict(list)
    if not material_preview:
        for node in nodes:
            nodes_by_part[node["part_number"]].append(node)
    evidence_by_type_and_part: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for evidence_type, rows in calculation_evidence.items():
        if material_preview and evidence_type in ("allocations", "inventory_deficits"):
            continue
        by_part: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for row in rows:
            by_part[row["part_number"]].append(row)
        evidence_by_type_and_part[evidence_type] = by_part
    supply_by_part: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in supply_evidence:
        supply_by_part[row["part_number"]].append(row)
    results: dict[str, dict[str, Any]] = {}
    for part_number, part in part_by_number.items():
        if refresh_parts is not None and part_number not in refresh_parts:
            continue
        part_nodes = nodes_by_part.get(part_number, [])
        shortages = evidence_by_type_and_part["shortages"].get(part_number, [])
        demands = evidence_by_type_and_part["demands"].get(part_number, [])
        part_supply = supply_by_part.get(part_number, [])
        open_purchase_supply = quantity_total(
            row["quantity"] for row in part_supply if row["kind"] == "purchase_line" and row["open_commitment"]
        )
        canonical = {
            "order_demand": quantity_total(row["quantity"] for row in demands if not row.get("kind")),
            "shelf_demand": quantity_total(row["quantity"] for row in demands if row.get("kind")),
            "planning_eligible_on_hand": ledger.initial_eligible_on_hand(part_number),
            "open_purchase_supply": open_purchase_supply,
            "to_make": float(net_shortage_quantity(shortages)),
        }
        evidence = {"supply": part_supply, "shortages": shortages}
        if material_preview and part_number in demand_parts:
            evidence["demands"] = demands
        if not material_preview:
            allocations = evidence_by_type_and_part["allocations"].get(part_number, [])
            canonical.update(
                system_demand=float(prior_gross.get(part_number, 0)),
                inventory_deficit=quantity_total(node["inventory_deficit"] for node in part_nodes),
                allocated_supply=quantity_total(row["quantity"] for row in allocations),
                allocated_purchase_supply=quantity_total(
                    row["quantity"] for row in allocations if supply_kind.get(row["supply_id"]) == "purchase_line"
                ),
                planning_available=ledger.unreserved_available(part_number),
                aggregate_on_order=part.aggregate_on_order,
            )
            evidence.update(
                demands=demands,
                allocations=allocations,
                inventory_deficits=evidence_by_type_and_part["inventory_deficits"].get(part_number, []),
            )
        results[part_number] = {**canonical, "evidence": evidence}
        if part.minimum_stock > 0 or part.maximum_stock > 0:
            results[part_number]["stock_targets"] = {
                "minimum": part.minimum_stock,
                "maximum": part.maximum_stock or None,
                "shortage_to_minimum": canonical["to_make"],
                "replenishment_quantity": canonical["to_make"],
            }

    return results, book_lines, booked


def inventory_material_positions(
    snapshot: PlanningSnapshot, *, demand_parts: frozenset[str] = frozenset()
) -> dict[str, dict[str, Any]]:
    """Use the same allocation. Retain demand details only for specifically reviewed parts."""
    positions, _, _ = _inventory_rows(
        snapshot, retain_book_lines=False, material_preview=True, demand_parts=demand_parts
    )
    return positions


def plan_inventory(snapshot: PlanningSnapshot, *, retain_book_lines: bool = False) -> InventoryPlan:
    """Net all identifiable open sales lines against a single supply ledger."""
    return _complete_inventory(snapshot, retain_book_lines=retain_book_lines, previous=None)


def _complete_inventory(snapshot, *, retain_book_lines, previous):
    occurrence_parents = {}
    results, book_lines, booked = _inventory_rows(
        snapshot,
        retain_book_lines=retain_book_lines,
        material_preview=False,
        occurrence_parents=occurrence_parents,
        previous=previous,
    )
    return InventoryPlan(
        {
            "mode": "canonical",
            "authoritative_path": "canonical",
            "writes_permitted": False,
            "snapshot_id": snapshot.snapshot_id,
            "as_of_date": snapshot.as_of_date,
            "policy_version": snapshot.policy.version,
            "parts": results,
        },
        MappingProxyType(book_lines),
        booked,
        _occurrence_parents=MappingProxyType(occurrence_parents),
        _previous=previous,
    )


def plan_production_orders(
    snapshot: PlanningSnapshot,
    root_part_numbers: list[str],
    selected_demand_ids: list[str] | None = None,
    selected_quantities: list[float] | None = None,
    *,
    additional_unit: bool = False,
) -> ProductionOrdersPlan:
    """Plan the selected Production Orders scope through canonical allocation."""
    roots = [str(part).strip().upper() for part in root_part_numbers if str(part).strip()]
    part_by_number = {part.part_number: part for part in snapshot.parts}
    requirements = _build_requirements(snapshot)

    ledger = _SupplyLedger(snapshot)
    prior_gross: dict[str, Decimal] = defaultdict(Decimal)
    calculation_evidence: dict[str, list[dict[str, Any]]] = {
        "demands": [],
        "allocations": [],
        "shortages": [],
        "inventory_deficits": [],
    }
    canonical_nodes: list[dict[str, Any]] = []
    selections: list[dict[str, Any]] = []
    selected_demands: list[DemandSnapshot] = []

    def plan_selected(selected: DemandSnapshot) -> None:
        selected_demands.append(selected)
        nodes, evidence = _plan_canonical_selected(
            selected,
            requirements,
            ledger,
            prior_gross,
        )
        # Keep component rows in their established BOM order, then include the ordered assembly.
        canonical_nodes.extend(nodes[1:])
        canonical_nodes.append(nodes[0])
        for evidence_type in calculation_evidence:
            calculation_evidence[evidence_type].extend(evidence[evidence_type])
        for node in nodes:
            prior_gross[node["part_number"]] += Decimal(str(node["qty_required"]))
        selections.append(
            {
                "demand_id": selected.demand_id,
                "sales_order": selected.sales_order,
                "root_part_number": selected.root_part_number,
                "quantity": selected.quantity,
                "need_by_date": selected.need_by_date,
                "root_planning": nodes[0],
                "nodes": nodes[1:],
            }
        )

    selected_ids = [str(value).strip() for value in selected_demand_ids or [] if str(value).strip()]
    if selected_quantities is not None and len(selected_quantities) != len(selected_ids):
        raise ValueError("Selected planning quantities must match selected demand identities")
    selected_quantity_by_id = (
        {demand_id: float(quantity) for demand_id, quantity in zip(selected_ids, selected_quantities, strict=True)}
        if selected_quantities is not None
        else {}
    )
    if additional_unit and selected_ids:
        raise ValueError("An additional unit cannot be bound to a Sales Order")
    ad_hoc_roots = list(roots) if additional_unit else []
    if not selected_ids and not additional_unit:
        # An aerial selection is one unit from the earliest open line. Repeated
        # roots consume that line's remaining units before moving to the next.
        for root in roots:
            candidates = sorted(
                (d for d in snapshot.demands if d.root_part_number == root),
                key=_demand_order_key,
            )
            matched = next(
                (d for d in candidates if d.quantity - selected_quantity_by_id.get(d.demand_id, 0) >= 1), None
            )
            if matched is None:
                if candidates:
                    raise ValueError(
                        f"No complete open unit remains for {root}; select its Sales Order for the exact remaining quantity"
                    )
                ad_hoc_roots.append(root)
                continue
            if matched.demand_id not in selected_quantity_by_id:
                selected_ids.append(matched.demand_id)
            selected_quantity_by_id[matched.demand_id] = selected_quantity_by_id.get(matched.demand_id, 0) + 1.0
    if selected_ids or ad_hoc_roots:
        demand_by_id = {demand.demand_id: demand for demand in snapshot.demands}
        missing = [demand_id for demand_id in selected_ids if demand_id not in demand_by_id]
        if missing:
            raise ValueError(f"Selected planning demand not found: {missing[0]}")
        selected_id_set = set(selected_ids)
        for demand in _planning_demands(snapshot, part_by_number):
            if demand.demand_id in selected_id_set:
                selected_quantity = selected_quantity_by_id.get(demand.demand_id)
                if selected_quantity is None:
                    plan_selected(demand)
                else:
                    if selected_quantity <= 0 or selected_quantity > demand.quantity:
                        raise ValueError(
                            f"Selected quantity for {demand.demand_id} must be greater than zero "
                            f"and no more than the open quantity ({demand.quantity:g})"
                        )
                    plan_selected(
                        DemandSnapshot(
                            demand_id=demand.demand_id,
                            sales_order=demand.sales_order,
                            root_part_number=demand.root_part_number,
                            quantity=selected_quantity,
                            need_by_date=demand.need_by_date,
                        )
                    )
                residual = float(
                    Decimal(str(demand.quantity))
                    - Decimal(str(selected_quantity if selected_quantity is not None else demand.quantity))
                )
            else:
                residual = demand.quantity
            if residual > 0 or demand.stock_target:
                competing_nodes, competing_evidence = _plan_canonical_selected(
                    replace(demand, quantity=residual),
                    requirements,
                    ledger,
                    prior_gross,
                    kind="competing_demand",
                )
                for node in competing_nodes:
                    prior_gross[node["part_number"]] += Decimal(str(node["qty_required"]))
                for evidence_type in ("allocations", "inventory_deficits"):
                    calculation_evidence[evidence_type].extend(competing_evidence[evidence_type])
        # Preserve the existing ad hoc one-unit fallback after ordered demand.
        # Its identity is explicit and never borrows another order's date.
        for ordinal, root in enumerate(ad_hoc_roots, start=1):
            plan_selected(_additional_unit(root, ordinal))
        selection_order = {demand_id: index for index, demand_id in enumerate(selected_ids)}
        selections.sort(key=lambda selection: selection_order.get(selection["demand_id"], len(selection_order)))

    items = _aggregate_production_order_nodes(part_by_number, canonical_nodes, ledger, snapshot.sourcing)
    relevant_demands: dict[str, set[str]] = defaultdict(set)
    for row in calculation_evidence["demands"]:
        relevant_demands[row["part_number"]].add(row["planning_demand_id"])
    calculation_evidence["supply"] = _inventory_supply_evidence(snapshot, ledger, relevant_demands, selected_demands)
    return ProductionOrdersPlan(
        {
            "mode": "canonical",
            "authoritative_path": "canonical",
            "writes_permitted": False,
            "snapshot_id": snapshot.snapshot_id,
            "as_of_date": snapshot.as_of_date,
            "policy_version": snapshot.policy.version,
            "items": items,
            "selections": selections,
            "evidence": calculation_evidence,
        }
    )


def plan_book(
    snapshot: PlanningSnapshot,
    root_part_numbers: list[str],
    selected_demand_ids: list[str] | None = None,
    *,
    additional_unit: bool = False,
) -> BookPlan:
    """Plan Book Builder through canonical allocation."""
    payload = plan_production_orders(
        snapshot,
        root_part_numbers,
        selected_demand_ids,
        [1.0] * len(selected_demand_ids or []),
        additional_unit=additional_unit,
    )
    return BookPlan(payload._payload)


def _aggregate_production_order_nodes(
    part_by_number: dict[str, PartSnapshot],
    nodes: list[dict[str, Any]],
    ledger: _SupplyLedger,
    sourcing: Mapping[str, SupplyMethod],
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    item_by_part: dict[str, dict[str, Any]] = {}
    for node in nodes:
        part_number = str(node["part_number"])
        part = part_by_number.get(part_number)
        made = sourcing.get(part_number) == "make"
        if part is None or (part.part_assy != "A" and not made):
            continue
        # Settings may show a purchased assembly's gross requirement on the
        # Production Report. Only an in-house shortage belongs in To Make.
        to_make = Decimal(str(node["to_make"])) if made else Decimal(0)
        if part_number in item_by_part:
            item = item_by_part[part_number]
            # Preserve BOM precision; presentation rounding must not alter demand.
            item["qty_required"] += Decimal(str(node["qty_required"]))
            item["net_needed"] += to_make
            continue
        item = {
            "part_number": part_number,
            "description": part.description,
            "qty_required": Decimal(str(node["qty_required"])),
            "on_hand": ledger.initial_eligible_on_hand(part_number),
            "net_needed": to_make,
        }
        item_by_part[part_number] = item
        items.append(item)
    for item in items:
        item["qty_required"] = float(item["qty_required"])
        item["net_needed"] = float(item["net_needed"])
    return items


def _iso_date(value: Any) -> str | None:
    parsed = parse_source_date(value)
    return parsed.isoformat() if parsed is not None else None


@dataclass
class _SupplySource:
    supply_id: str
    part_number: str
    kind: str
    remaining: Decimal
    classification: str | None = None
    available_date: str | None = None
    status: str | None = None
    held: bool = False
    blanket_released: bool = True
    peg_demand_id: str | None = None


@dataclass(frozen=True)
class _RequirementAllocation:
    material_quantity: Decimal
    planning_available: Decimal
    inventory_deficit: Decimal
    allocations: list[tuple[str, Decimal]]
    to_make: Decimal


@dataclass(frozen=True)
class _BookedAllocation:
    requirements: BuildRequirements
    ledger: _SupplyLedger
    prior_gross: dict[str, Decimal]


def _additional_unit(root: str, ordinal: int) -> DemandSnapshot:
    return DemandSnapshot(f"demand:production-orders:{ordinal}:{root}", "PRODUCTION-ORDERS", root, 1.0, None)


class _SupplyLedger:
    def __init__(self, snapshot: PlanningSnapshot):
        self._backlog_aerials = snapshot.backlog_aerials
        classifications = {rule.area_slot.upper(): rule.classification.upper() for rule in snapshot.policy.rules}
        sources: list[_SupplySource] = [
            _SupplySource(
                f"supply:area:{quantity.part_number}:{quantity.area_slot.upper()}",
                quantity.part_number,
                "inventory_area",
                Decimal(str(quantity.quantity)),
                classification=classifications.get(quantity.area_slot.upper(), "UNREVIEWED"),
            )
            for quantity in snapshot.inventory
        ]
        sources.extend(
            _SupplySource(
                line.supply_id,
                line.part_number,
                "purchase_line",
                line.outstanding_quantity,
                available_date=line.available_date,
                status=line.status,
                held=line.held,
                blanket_released=line.blanket_released,
                peg_demand_id=line.peg_demand_id,
            )
            for line in snapshot.purchase_supply
        )
        self._sources_by_part: dict[str, list[_SupplySource]] = defaultdict(list)
        for source in sources:
            self._sources_by_part[source.part_number].append(source)
        self._owned_parts: set[str] | None = None
        self._initial_on_hand = {
            part: sum(
                (
                    source.remaining
                    for source in sources
                    if source.kind == "inventory_area" and source.classification == AVAILABLE
                ),
                Decimal(0),
            )
            for part, sources in self._sources_by_part.items()
        }
        self._unclaimed_deficits = {part: -amount for part, amount in self._initial_on_hand.items() if amount < 0}
        self._allocatable_on_hand = {part: max(Decimal(0), amount) for part, amount in self._initial_on_hand.items()}
        self._claimed_deficits: dict[str, Decimal] = defaultdict(Decimal)
        self._aggregate_on_order = {part.part_number: part.aggregate_on_order for part in snapshot.parts}

    def initial_eligible_on_hand(self, part_number: str) -> float:
        """Opening area stock under the allocation policy, excluding receipts and demand."""
        return float(self._initial_on_hand.get(part_number, 0))

    def _available(self, part_number: str, sources: Iterable[_SupplySource]) -> Decimal:
        # The signed area rows still contain the opening deficit. Once claimed
        # as demand, it must not also reduce the remaining receipts.
        return self._claimed_deficits.get(part_number, Decimal(0)) + sum(source.remaining for source in sources)

    def unreserved_available(self, part_number: str) -> float:
        """Balance after all claims, excluding supply reserved for a specific order."""
        sources = self._sources_by_part.get(part_number, ())
        return float(self._available(part_number, (source for source in sources if self.is_eligible(source, None))))

    def fork(self):
        """Branch from a completed allocation. Only a touched part's supply rows need copies."""
        result = copy.copy(self)
        result._sources_by_part = self._sources_by_part.copy()
        result._owned_parts = set()
        result._claimed_deficits = self._claimed_deficits.copy()
        result._unclaimed_deficits = self._unclaimed_deficits.copy()
        result._allocatable_on_hand = self._allocatable_on_hand.copy()
        return result

    def remaining_deficit_demands(self, as_of_date: str) -> Iterable[DemandSnapshot]:
        """Restore eligible stock to zero after orders and configured minimums have claimed their deficits."""
        for part_number in sorted(self._unclaimed_deficits):
            # Another negative assembly can reach this part as a component during this pass.
            if part_number in self._unclaimed_deficits and part_number not in self._backlog_aerials:
                yield DemandSnapshot(
                    f"inventory-deficit:{part_number}",
                    "",
                    part_number,
                    0,
                    as_of_date,
                    stock_target="inventory_deficit",
                )

    def consume(self, part_number: str, quantity: Decimal, demand: DemandSnapshot) -> _RequirementAllocation:
        if self._owned_parts is not None and part_number not in self._owned_parts:
            self._sources_by_part[part_number] = [
                replace(source) for source in self._sources_by_part.get(part_number, ())
            ]
            self._owned_parts.add(part_number)
        # A deficit claim changes the available balance, never the eligible
        # sources for this occurrence. A different demand can have different
        # pegged receipts, so keep this selection local to this one allocation.
        sources = self._ordered_sources(part_number, demand)
        planning_available = self._available(part_number, sources)
        if part_number in self._backlog_aerials:
            # Keep the sales selection and its ordered quantity. Material allocation
            # (including any finished-unit shortage) begins only upon release.
            return _RequirementAllocation(Decimal(0), planning_available, Decimal(0), [], Decimal(0))
        claims_deficit = quantity > 0 or (demand.stock_target and part_number == demand.root_part_number)
        deficit = self._unclaimed_deficits.pop(part_number, Decimal(0)) if claims_deficit else Decimal(0)
        self._claimed_deficits[part_number] += deficit
        required = quantity + deficit
        remaining = min(required, max(Decimal(0), planning_available + deficit))
        allocations: list[tuple[str, Decimal]] = []
        for source in sources:
            if remaining <= 0:
                break
            used = min(remaining, source.remaining)
            if source.kind == "inventory_area":
                # Positive bins first offset negative eligible bins. Only the net physical balance can cover demand.
                used = min(used, self._allocatable_on_hand[part_number])
            if used <= 0:
                continue
            source.remaining -= used
            if source.kind == "inventory_area":
                self._allocatable_on_hand[part_number] -= used
            remaining -= used
            allocations.append((source.supply_id, used))
        return _RequirementAllocation(
            quantity,
            planning_available,
            deficit,
            allocations,
            max(Decimal(0), required - sum(used for _, used in allocations)),
        )

    def _ordered_sources(self, part_number: str, demand: DemandSnapshot) -> list[_SupplySource]:
        sources = self._sources_by_part.get(part_number, [])

        def key(source: _SupplySource) -> tuple[int, str, str]:
            rank = 0 if source.peg_demand_id == demand.demand_id else 1 if source.kind == "inventory_area" else 2
            return rank, source.available_date or "", source.supply_id

        eligible = [source for source in sources if self.is_eligible(source, demand)]
        if len(eligible) > 1:
            eligible.sort(key=key)
        return eligible

    def is_eligible(self, source: _SupplySource, demand: DemandSnapshot | None) -> bool:
        if source.kind == "inventory_area":
            return source.classification == AVAILABLE
        if source.remaining <= 0:
            return False
        if source.peg_demand_id and (demand is None or source.peg_demand_id != demand.demand_id):
            return False
        return bool(
            source.status
            and source.status.upper() in _OPEN_PURCHASE_STATUSES
            and not source.held
            and source.blanket_released
        )

    def remaining_quantities(self, include_parts: set[str] | None = None) -> dict[str, float]:
        return {
            source.supply_id: float(source.remaining)
            for number, sources in self._sources_by_part.items()
            if include_parts is None or number in include_parts
            for source in sources
        }


def _inventory_supply_evidence(
    snapshot: PlanningSnapshot,
    ledger: _SupplyLedger,
    relevant_demands: dict[str, set[str]],
    planning_demands: Iterable[DemandSnapshot],
    *,
    include_parts: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Describe initial and remaining supply without mutating the ledger."""
    classifications = {rule.area_slot.upper(): rule.classification.upper() for rule in snapshot.policy.rules}
    remaining = ledger.remaining_quantities(include_parts)
    demand_by_id = {demand.demand_id: demand for demand in planning_demands}
    evidence: list[dict[str, Any]] = []

    for quantity in snapshot.inventory:
        if include_parts is not None and quantity.part_number not in include_parts:
            continue
        classification = classifications.get(quantity.area_slot.upper(), "UNREVIEWED")
        eligible = classification == AVAILABLE
        evidence.append(
            {
                "supply_id": f"supply:area:{quantity.part_number}:{quantity.area_slot.upper()}",
                "part_number": quantity.part_number,
                "kind": "inventory_area",
                "quantity": quantity.quantity,
                "remaining_quantity": remaining.get(
                    f"supply:area:{quantity.part_number}:{quantity.area_slot.upper()}", 0.0
                ),
                "eligible": eligible,
                "classification": classification,
                "reason_codes": [] if eligible or quantity.quantity == 0 else ["inventory_area_policy"],
            }
        )

    for line in snapshot.purchase_supply:
        if include_parts is not None and line.part_number not in include_parts:
            continue
        quantity = line.outstanding_quantity
        demands = [
            demand_by_id[demand_id]
            for demand_id in relevant_demands.get(line.part_number, set())
            if demand_id in demand_by_id
        ]
        source = _SupplySource(
            line.supply_id,
            line.part_number,
            "purchase_line",
            quantity,
            available_date=line.available_date,
            status=line.status,
            held=line.held,
            blanket_released=line.blanket_released,
            peg_demand_id=line.peg_demand_id,
        )
        eligible = ledger.is_eligible(source, None) or any(ledger.is_eligible(source, demand) for demand in demands)
        open_commitment = _is_open_purchase_commitment(line)
        reasons: list[str] = []
        if quantity > 0 and not eligible:
            if line.held:
                reasons.append("purchase_supply_hold")
            if not open_commitment:
                reasons.append("purchase_supply_status")
            if line.peg_demand_id and all(demand.demand_id != line.peg_demand_id for demand in demands):
                reasons.append("purchase_supply_peg")
        timing_warnings = _purchase_timing_warnings(line, demands, snapshot.as_of_date) if open_commitment else []
        evidence.append(
            {
                "supply_id": line.supply_id,
                "part_number": line.part_number,
                "kind": "purchase_line",
                "quantity": float(quantity),
                "remaining_quantity": remaining.get(line.supply_id, 0.0),
                "eligible": eligible,
                "open_commitment": open_commitment,
                "available_date": line.available_date,
                "status": line.status,
                "peg_demand_id": line.peg_demand_id,
                "reason_codes": sorted(set(reasons)),
                "timing_warnings": timing_warnings,
            }
        )

    open_supply_by_part: dict[str, Decimal] = defaultdict(Decimal)
    for row in evidence:
        if row["kind"] == "purchase_line" and row["open_commitment"]:
            open_supply_by_part[row["part_number"]] += Decimal(str(row["quantity"]))
    for part in snapshot.parts:
        if include_parts is not None and part.part_number not in include_parts:
            continue
        open_supply = open_supply_by_part.get(part.part_number, Decimal(0))
        if Decimal(str(part.aggregate_on_order)) == open_supply:
            continue
        evidence.append(
            {
                "supply_id": f"supply:aggregate-on-order:{part.part_number}",
                "part_number": part.part_number,
                "kind": "aggregate_on_order",
                "quantity": part.aggregate_on_order,
                "remaining_quantity": part.aggregate_on_order,
                "eligible": False,
                "open_commitment": False,
                "reason_codes": ["purchase_supply_reconciliation"],
            }
        )
    return evidence


def _purchase_timing_warnings(
    line: PurchaseSupplySnapshot, demands: list[DemandSnapshot], as_of_date: str
) -> list[dict[str, Any]]:
    """Keep delivery risk separate from the remaining quantity commitment."""
    relevant = [demand for demand in demands if not line.peg_demand_id or demand.demand_id == line.peg_demand_id]
    warnings = []
    for demand in sorted(relevant, key=_demand_order_key) or [None]:
        reasons = []
        if not line.available_date:
            reasons.append("purchase_delivery_date_missing")
        elif line.available_date < as_of_date:
            reasons.append("purchase_delivery_overdue")
        if demand is not None:
            if not demand.need_by_date:
                reasons.append("demand_need_date_missing")
            elif line.available_date and line.available_date > demand.need_by_date:
                reasons.append("purchase_delivery_after_need")
        if reasons:
            warnings.append(
                {
                    "planning_demand_id": demand.demand_id if demand else None,
                    "need_by_date": demand.need_by_date if demand else None,
                    "reason_codes": reasons,
                }
            )
    return warnings


def _is_open_purchase_commitment(line: PurchaseSupplySnapshot) -> bool:
    status = line.status.strip().upper()
    return bool(
        line.outstanding_quantity > 0 and line.blanket_released and (status in _OPEN_PURCHASE_STATUSES or line.held)
    )


def _demand_order_key(demand: DemandSnapshot) -> tuple[bool, str, str]:
    return demand.need_by_date is None, demand.need_by_date or "9999-12-31", demand.demand_id


def _plan_canonical_selected(
    selected: DemandSnapshot,
    requirements: BuildRequirements,
    ledger: _SupplyLedger,
    prior_gross: dict[str, Decimal],
    *,
    kind: str = "selected_demand",
    material_preview: bool = False,
) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    nodes: list[dict[str, Any]] = []
    evidence: dict[str, list[dict[str, Any]]] = {
        "demands": [],
        "allocations": [],
        "shortages": [],
        "inventory_deficits": [],
    }

    def occurrence_id(path):
        if not path:
            return selected.demand_id
        # Slashes are valid in both item and part numbers. Escape each segment
        # only for the ID. Books still match on the original source path.
        key = "/".join(segment.replace("%", "%25").replace("/", "%2F") for segment in path)
        return f"{selected.demand_id}/{key}"

    def allocate_part(
        part_number: str,
        quantity: Decimal,
        path: tuple[str, ...],
        item_number: str,
        quantity_per: float,
    ) -> Decimal:
        demand_id = occurrence_id(path)
        outcome = ledger.consume(part_number, quantity, selected)
        to_make = outcome.to_make
        shortage_id = f"shortage:{demand_id}"
        if not material_preview:
            nodes.append(
                {
                    "demand_id": demand_id,
                    "shortage_id": shortage_id,
                    "part_number": part_number,
                    "path": list(path),
                    "item_number": item_number,
                    "qty_per": quantity_per,
                    "level": len(path) - 1,
                    "qty_required": float(outcome.material_quantity),
                    "competing_demand": float(prior_gross.get(part_number, 0)),
                    "planning_available": float(outcome.planning_available),
                    "inventory_deficit": float(outcome.inventory_deficit),
                    "to_make": to_make,
                }
            )
        evidence["demands"].append(
            {
                "demand_id": demand_id,
                "planning_demand_id": selected.demand_id,
                "part_number": part_number,
                "quantity": float(outcome.material_quantity),
                "need_by_date": selected.need_by_date,
            }
        )
        if selected.stock_target:
            evidence["demands"][-1]["kind"] = selected.stock_target
        if not material_preview:
            if outcome.inventory_deficit > 0:
                evidence["inventory_deficits"].append(
                    {
                        "deficit_id": f"inventory-deficit:{part_number}",
                        "part_number": part_number,
                        "demand_id": demand_id,
                        "planning_demand_id": selected.demand_id,
                        "quantity": float(outcome.inventory_deficit),
                        "kind": kind,
                    }
                )
            for supply_id, value in outcome.allocations:
                evidence["allocations"].append(
                    {
                        "allocation_id": f"allocation:{'competing:' if kind == 'competing_demand' else ''}{demand_id}:{supply_id}",
                        "demand_id": demand_id,
                        "supply_id": supply_id,
                        "part_number": part_number,
                        "quantity": float(value),
                        "kind": kind,
                    }
                )
        if to_make > 0:
            evidence["shortages"].append(
                {
                    "shortage_id": shortage_id,
                    "demand_id": demand_id,
                    "part_number": part_number,
                    # Purchase sizing must see fractional usage even when it shares
                    # one occurrence with a much larger inventory deficit.
                    "quantity": to_make,
                }
            )
        return to_make

    root = selected.root_part_number
    paths = requirements.walk(
        root, Decimal(str(selected.quantity)), allocate_part, expand_root=requirements.can_build(root)
    )
    if len(paths) > 1 and requirements.has_adjustments(root):
        # Settle signed occurrences together. Both evidence projections retain BOM order.
        if nodes:
            positions = {path: index for index, path in enumerate(paths)}
            nodes.sort(key=lambda node: positions[tuple(node["path"])])
        row_order = {occurrence_id(path): index for index, path in enumerate(paths)}
        for rows in evidence.values():
            rows.sort(key=lambda row: row_order[row["demand_id"]])
    return nodes, evidence
