"""Bounded Inventory reads over a coherent service selection and canonical owners.

Every request authorizes against current PostgreSQL state, even on a cache hit.
Each cache entry owns one verified, read-only source lease and serializes use of
its SQLite connection. Building a new selection never locks an existing entry.
The host must retain published files and call close while draining requests.
"""

import json
from collections import OrderedDict
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field, replace
from datetime import date
from pathlib import Path
from threading import BoundedSemaphore, Condition, Lock
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, model_validator

from pcmrp.production_planning import planning_as_of_date
from pcmrp.source_dates import ShipStatus

from .bom_analysis_values import MaterialScenario
from .book_readiness import BookSelectionCheck
from .inventory_view import LocalInventoryViews, ViewUnavailable
from .plan_review import PlanEvidenceQuery
from .policy import PolicyService
from .policy_preview import PreviewWork
from .policy_values import Identity, Model, PartNumber
from .purchase_catalog import CatalogQuery
from .purchase_read import BuyerReportQuery, StockIdentity, SupplierCheck
from .report_components import ReportComponentQuery
from .schedule_values import ScheduleRequest
from .source_publication import SourcePublications
from .store import Actor, ServiceDatabase, StoreConflict
from .supply_preview import SupplyPreviewQuery
from .view_protocol import MAX_REQUEST
from .work_order_components import WorkOrderComponentQuery

Column = Literal[
    "partno",
    "descript",
    "parttype",
    "onhand",
    "onorder",
    "avail",
    "area2qty",
    "locate",
    "ltime",
    "lead_days",
    "system_demand",
    "allocated_supply",
    "open_purchase_supply",
    "to_make",
]
TEXT_COLUMNS = {"partno", "descript", "parttype", "locate"}


class SetFilter(Model):
    type: Literal["set"]
    values: Annotated[tuple[Annotated[str, Field(max_length=256)] | float, ...], Field(max_length=500)]


class NumericFilter(Model):
    type: Literal["numeric"]
    min: float | None = None
    max: float | None = None
    nonZero: bool = False

    @model_validator(mode="after")
    def range_order(self):
        if self.min is not None and self.max is not None and self.min > self.max:
            raise ValueError("Filter minimum exceeds maximum")
        return self


class InventoryQuery(Model):
    require_purchasing: bool = False
    include_purchase_sizing: bool = False
    include_demand_breakdown: bool = False
    shortages_and_delivery_risks: bool = Field(
        default=False, description="Select positive shortages and parts with at-risk purchase allocations."
    )
    search: Annotated[str, Field(max_length=256)] | None = None
    type_filter: Identity | None = None
    quick_filter: Literal["in_stock", "out_of_stock", "obsolete"] | None = None
    column_filters: dict[Column, Annotated[SetFilter | NumericFilter, Field(discriminator="type")]] = Field(
        default_factory=dict, max_length=14
    )
    sort_field: Column = "partno"
    sort_dir: Literal["asc", "desc"] = "asc"
    limit: Annotated[int, Field(ge=1, le=500)] = 200
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0

    @model_validator(mode="after")
    def filter_types(self):
        for column, value in self.column_filters.items():
            if column in TEXT_COLUMNS and isinstance(value, NumericFilter):
                raise ValueError("Text columns require a set filter")
            if isinstance(value, SetFilter) and any(
                isinstance(item, str) != (column in TEXT_COLUMNS) for item in value.values
            ):
                raise ValueError("Filter values must match the column type")
        return self


class FilterValuesQuery(InventoryQuery):
    column: Column


class PartQuery(Model):
    part_number: PartNumber


class StockUnitsQuery(Model):
    """Internal only. One assembly and up to ten returned components."""

    part_numbers: Annotated[tuple[PartNumber, ...], Field(min_length=1, max_length=11)]


class CatalogSearchQuery(Model):
    query: Annotated[str, Field(max_length=256)] = ""
    limit: Annotated[int, Field(ge=1, le=500)] = 200
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0


class AssemblySearchQuery(CatalogSearchQuery):
    """Search selectable assemblies."""

    type_filter: Identity | None = None
    include_stock_targets: bool = False
    book_selection: BookSelectionCheck | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def selection_only(self):
        if self.book_selection is not None and (self.query or self.type_filter or self.include_stock_targets):
            raise ValueError("Book readiness uses the full selection without catalog filters")
        return self


class SalesOrderSearchQuery(CatalogSearchQuery):
    """Page through open lines of matching Sales Orders."""

    urgency: ShipStatus | Literal["all"] | None = None


class WhereUsedQuery(PartQuery):
    limit: Annotated[int, Field(ge=1, le=500)] = 200
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0


class InventoryCapacity(RuntimeError):
    """Host may return a bounded busy response; never queue unlimited reads."""


@dataclass
class _Entry:
    resources: ExitStack = field(default_factory=ExitStack)
    lock: Lock = field(default_factory=Lock)
    leases: int = 0
    retired: bool = False
    failed: bool = False
    view: object | None = None
    prior_view: object | None = None


class InventoryService:
    def __init__(self, database: ServiceDatabase, *, generations: Path, source_instance: UUID, views=None):
        self._sources = SourcePublications(database, generations=generations, source_instance=source_instance)
        self.policy = PolicyService(database, source_instance=source_instance, sources=self._sources)
        self._views = views if views is not None else LocalInventoryViews()
        self._entries = OrderedDict()
        self._lock = Lock()
        self._idle = Condition(self._lock)
        self._requests = BoundedSemaphore(4)
        self._refreshing = BoundedSemaphore(1)
        self._publication_gate = Lock()
        self.plan_observer = None
        self._warming_key = None
        self._closed = False

    def close(self):
        """Reject new reads; active leases close their own readers after finishing."""
        with self._publication_gate, self._lock:
            self._closed = True
            self._idle.notify_all()
            entries, self._entries = self._entries, OrderedDict()
            for entry in entries.values():
                entry.retired = True
                if entry.leases == 0:
                    entry.resources.close()

    def _trim_entries(self):
        # One refresh may prepare a third selection without evicting either
        # normal read entry. The caller holds _lock; borrowed evictions drain.
        limit = 2 + int(self._warming_key in self._entries)
        while len(self._entries) > limit:
            key = next(key for key in self._entries if key != self._warming_key)
            old = self._entries.pop(key)
            old.retired = True
            if old.leases == 0:
                old.resources.close()

    @contextmanager
    def _cached_view(self, selected, business_date, *, prepared=None):
        if selected.generation_id is None:
            raise StoreConflict("No published source generation")
        key = selected.generation_id, selected.revision, business_date
        with self._entry(key, selected=selected, prepared=prepared) as view:
            yield view, selected

    def _prior_entry(self, key):
        busy = None
        for old_key, old in reversed(self._entries.items()):
            if (
                key[0] == old_key[0]
                and key[2] == old_key[2]
                and key[1] > old_key[1]
                and old_key != self._warming_key
                and (old.prior_view is not None or hasattr(old.view, "reconfigure"))
            ):
                if not old.leases:
                    return old_key, old
                if busy is None:
                    busy = old_key, old
        return busy

    def _new_entry(self, key):
        # Give a last in-flight read a bounded chance to finish. Waiting
        # releases _lock, so the previous reader and unrelated keys proceed.
        # A rapid second edit may be following a reconfiguration already in flight.
        prior = self._prior_entry(key)
        if prior and prior[1].leases:
            _, old = prior
            self._idle.wait_for(
                lambda: self._closed or not old.leases or key in self._entries,
                timeout=1.0 if old.prior_view is not None else 0.15,
            )
            if self._closed:
                raise InventoryCapacity("Inventory is draining")
            if key in self._entries:
                return self._entries[key]
            prior = self._prior_entry(key)
        # Only transfer an idle view still owned by its original key. A
        # delayed old read may open its own view, never downgrade a newer one.
        if prior and not prior[1].leases:
            old_key, old = prior
            del self._entries[old_key]
            return _Entry(resources=old.resources, prior_view=old.view)
        return _Entry()

    @contextmanager
    def _entry(self, key, *, selected=None, prepared=None):
        entry = None
        try:
            with self._lock:
                if self._closed:
                    raise InventoryCapacity("Inventory is draining")
                if selected is None and (key not in self._entries or self._entries[key].view is None):
                    raise InventoryCapacity("No ready Inventory selection")
                entry = self._entries.get(key)
                if entry is None:
                    entry = self._entries[key] = self._new_entry(key)
                self._entries.move_to_end(key)
                entry.leases += 1
                self._trim_entries()
            if not entry.lock.acquire(timeout=5 if selected is not None else 0):
                raise InventoryCapacity("Inventory selection is busy")
            try:
                if entry.failed:
                    raise StoreConflict("Inventory selection could not be opened")
                if entry.view is None:
                    try:
                        if entry.prior_view is not None:
                            entry.prior_view.reconfigure(selected.values)
                            entry.view, entry.prior_view = entry.prior_view, None
                        else:
                            generation = prepared or self._sources.retained(selected.generation_id).generation
                            entry.view = entry.resources.enter_context(
                                self._views.open(generation, selected.values, key[2])
                            )
                    except BaseException as error:
                        entry.failed = True
                        with self._lock:
                            if self._entries.get(key) is entry:
                                del self._entries[key]
                            entry.retired = True
                        # Artifact opening is server I/O, distinct from a socket
                        # disconnect. Authorization runs before this build and
                        # retains its separate Forbidden result.
                        if isinstance(error, OSError):
                            raise StoreConflict("Inventory source could not be opened") from error
                        raise
                try:
                    yield entry.view
                except ViewUnavailable:
                    entry.failed = True
                    with self._lock:
                        if self._entries.get(key) is entry:
                            del self._entries[key]
                        entry.retired = True
                    raise
            finally:
                entry.lock.release()
        finally:
            if entry is not None:
                self._release(entry)

    def _release(self, entry):
        with self._lock:
            entry.leases -= 1
            if entry.leases == 0:
                self._idle.notify_all()
                if entry.retired:
                    entry.resources.close()

    def _concurrent_page(self, key, operation, params):
        """While a worker calculates, copy only a complete page from the same immutable selection."""
        with self._lock:
            entry = self._entries.get(key)
            if self._closed or not entry or entry.failed or not entry.lock.locked():
                return None
            cached = getattr(entry.view, "cached_page", None)
            if cached is None:
                return None
            # Pin the owner against retirement or transfer. The shortcut
            # never touches IPC, SQLite or an in-progress computation.
            entry.leases += 1
        try:
            return cached(operation, params)
        finally:
            self._release(entry)

    def book_plan(self, query):
        """Host-only optimization after durable admission; a busy or missing view falls back."""
        key = query.generation_id, query.policy_revision, query.business_date
        return self._ready_projection(key, "book_plan", query.model_dump(mode="json"))

    def material_impact(self, generation_id, revision, business_date, lines):
        """Engineering already authorized the reader and verified the draft against this exact selection."""
        if len(lines) + sum(map(len, lines.values())) > 4096:
            return None
        params = MaterialScenario(
            lines={
                parent: tuple((line.component_part_number, line.quantity_per, line.item_number) for line in rows)
                for parent, rows in lines.items()
            }
        ).model_dump(mode="json")
        # Reserve room for the message ID and operation. Larger comparisons
        # continue in Engineering without disturbing a ready Inventory worker.
        if len(json.dumps(params, separators=(",", ":"), allow_nan=False)) + 128 > MAX_REQUEST:
            return None
        return self._ready_projection((generation_id, revision, business_date), "material_impact", params)

    def _ready_projection(self, key, operation, params):
        if not self._requests.acquire(blocking=False):
            return None
        try:
            with self._entry(key) as view:
                return view.read(operation, params)["result"]
        except (InventoryCapacity, StoreConflict):
            return None
        finally:
            self._requests.release()

    @contextmanager
    def _selection(self, actor, *, include_registry=False):
        if not self._requests.acquire(blocking=False):
            raise InventoryCapacity("Inventory request capacity reached")
        try:
            with self._lock:
                if self._closed:
                    raise InventoryCapacity("Inventory is draining")
            selected = self.policy.read(actor, include_registry=True) if include_registry else self.policy.read(actor)
            yield selected, date.fromisoformat(planning_as_of_date())
        finally:
            self._requests.release()

    def publish_refresh(self, generation, *, expected_generation):
        """Host-only preparation and publication; no source read or scheduling.

        Reuse canonical calculation before moving the active pointer. Existing
        reads retain their old selection; the first read after commit borrows
        this warmed entry. Competing policy/source changes require an explicit
        new attempt. Exact publication replay never rewinds the active source.
        Shutdown can interrupt preparation and fences the short commit phase.
        """
        if not self._refreshing.acquire(blocking=False):
            raise InventoryCapacity("Inventory refresh is already running")
        published = False
        try:
            with self._lock:
                if self._closed:
                    raise InventoryCapacity("Inventory is draining")
            generation = self._sources.validate_prepared(generation)
            selected = replace(self.policy.for_refresh(), generation_id=generation.generation_id)
            business_date = date.fromisoformat(planning_as_of_date())
            with self._lock:
                if self._closed:
                    raise InventoryCapacity("Inventory is draining")
                self._warming_key = generation.generation_id, selected.revision, business_date
            with self._cached_view(selected, business_date, prepared=generation):
                with self._publication_gate:
                    with self._lock:
                        if self._closed:
                            raise InventoryCapacity("Inventory is draining")
                    if date.fromisoformat(planning_as_of_date()) != business_date:
                        raise StoreConflict("Planning date changed during refresh preparation")
                    receipt = self._sources.publish(
                        generation,
                        expected_generation=expected_generation,
                        expected_policy_revision=selected.revision,
                    )
                    published = True
            if self.plan_observer:
                self.plan_observer(replace(selected, cursor=receipt.cursor), business_date)
            return receipt
        finally:
            with self._lock:
                if published and self._warming_key in self._entries:
                    # Delayed reads of two predecessors may have made the
                    # pinned candidate oldest while it was being calculated.
                    self._entries.move_to_end(self._warming_key)
                self._warming_key = None
                self._trim_entries()
            self._refreshing.release()

    def prepare_current(self):
        """Host startup only: warm existing state without publishing or an actor.

        Readiness is refused if its source, policy or planning day moved while
        calculating. This entry never initializes a missing active generation.
        """
        selected = self.policy.for_refresh()
        business_date = date.fromisoformat(planning_as_of_date())
        with self._cached_view(selected, business_date):
            prepared = {
                "generation_id": selected.generation_id,
                "policy_revision": str(selected.revision),
                "cursor": str(selected.cursor),
                "planning_as_of": business_date.isoformat(),
            }
            self.confirm_prepared(prepared)
            if self.plan_observer:
                self.plan_observer(selected, business_date)
            return prepared

    def confirm_prepared(self, prepared):
        """Host readiness fence, including after asynchronous listener startup."""
        current = self.policy.for_refresh()
        if prepared != {
            "generation_id": current.generation_id,
            "policy_revision": str(current.revision),
            "cursor": str(current.cursor),
            "planning_as_of": planning_as_of_date(),
        }:
            raise StoreConflict("Startup selection changed during preparation")
        with self._lock:
            if self._closed:
                raise InventoryCapacity("Inventory is draining")

    def _read(self, actor, query, expected, operation, *, include_registry=False):
        if not isinstance(query, expected):
            raise ValueError("Expected a typed Inventory query")
        # Revalidate mutable filter mappings and detach them before borrowing a
        # cache entry. Frozen models alone do not freeze nested dictionaries.
        params = expected.model_validate_json(query.model_dump_json()).model_dump(mode="json")
        with self._selection(actor, include_registry=include_registry) as (selected, day):
            result = self._concurrent_page((selected.generation_id, selected.revision, day), operation, params)
            if result is None:
                with self._cached_view(selected, day) as (view, _):
                    result = view.read(operation, params)
            page = {
                "generation_id": selected.generation_id,
                "policy_revision": str(selected.revision),
                "cursor": str(selected.cursor),
                "role": selected.role,
                **result,
            }
        if include_registry and selected.type_registry is not None:
            page["type_registry"] = selected.type_registry.model_dump(mode="json")
        return page

    def query(self, actor: Actor, query: InventoryQuery, *, include_registry=False):
        return self._read(actor, query, InventoryQuery, "query", include_registry=include_registry)

    def schedule(self, actor: Actor, query: ScheduleRequest):
        """Called only by the guarded opt-in planning service."""
        return self._read(actor, query, ScheduleRequest, "schedule")

    def purchase_catalog(self, actor, query):
        try:
            return self._read(actor, query, CatalogQuery, "purchase_catalog")
        except (StoreConflict, InventoryCapacity):
            # An optional display reference must not block saving a draft.
            return None

    def verify_purchase_supplier(self, actor, intent):
        """All order lines must resolve to the same active supplier in one verified generation."""
        query = SupplierCheck(
            supplier_id=intent["supplier_id"],
            supplier_name=intent["supplier_name"],
            lines=tuple(
                StockIdentity(
                    part_number=line["part_number"],
                    stock_unit=line["stock_unit"],
                    purchase_unit=line["purchase_unit"],
                    units_per_purchase=line["units_per_purchase"],
                )
                for line in intent["lines"]
            ),
        )
        try:
            page = self._read(actor, query, SupplierCheck, "verify_purchase_supplier")
        except (StoreConflict, InventoryCapacity):
            return None
        return page["generation_id"] if page["result"] is True else None

    def buyer_report(self, actor: Actor, query: BuyerReportQuery):
        return self._read(actor, query, BuyerReportQuery, "buyer_report")

    def purchase_projection(self, actor, query):
        from .purchase_review_values import PurchaseScenario

        return self._read(actor, query, PurchaseScenario, "purchase_projection")

    def supply_preview(self, actor: Actor, query: SupplyPreviewQuery):
        return self._read(actor, query, SupplyPreviewQuery, "supply_preview")

    def review_evidence(self, actor: Actor, query: PlanEvidenceQuery):
        return self._read(actor, query, PlanEvidenceQuery, "plan_review")

    def assemblies(self, actor: Actor, query: AssemblySearchQuery):
        return self._read(actor, query, AssemblySearchQuery, "assemblies")

    def report_components(self, actor: Actor, query: ReportComponentQuery):
        return self._read(actor, query, ReportComponentQuery, "report_components")

    def work_order_components(self, actor: Actor, query: WorkOrderComponentQuery):
        return self._read(actor, query, WorkOrderComponentQuery, "work_order_components")

    def sales_orders(self, actor: Actor, query: SalesOrderSearchQuery):
        return self._read(actor, query, SalesOrderSearchQuery, "sales_orders")

    def detail(self, actor: Actor, query: PartQuery):
        return self._read(actor, query, PartQuery, "detail")

    def count_position(self, actor: Actor, query: PartQuery):
        return self._read(actor, query, PartQuery, "count_position")

    def preview_policy(self, actor, query):
        types = self.policy.preview_settings(actor, query)
        if types is None:
            return None
        work = PreviewWork(
            change=query.change,
            hidden_mrp=tuple(t.name for t in types if not t.show_in_mrp),
            hidden_shortages=tuple(t.name for t in types if not t.show_in_shortages),
        )
        if len(json.dumps(work.model_dump(mode="json"), separators=(",", ":"))) + 128 > MAX_REQUEST:
            raise InventoryCapacity("Policy comparison exceeds the Inventory request limit")
        page = self._read(actor, work, PreviewWork, "policy_preview")
        if (
            page["generation_id"] != query.generation_id
            or page["policy_revision"] != query.policy_revision
            or self.policy.preview_settings(actor, query, check_only=True) is None
            or not page["result"]
            or page["result"]["snapshot_id"] != query.snapshot_id
        ):
            return None
        return page["result"]

    def stock_units(self, actor: Actor, query: StockUnitsQuery):
        return self._read(actor, query, StockUnitsQuery, "stock_units")

    def filter_values(self, actor: Actor, query: FilterValuesQuery):
        return self._read(actor, query, FilterValuesQuery, "filter_values")

    def where_used(self, actor: Actor, query: WhereUsedQuery):
        return self._read(actor, query, WhereUsedQuery, "where_used")
