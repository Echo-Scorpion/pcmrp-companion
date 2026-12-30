"""Own reusable canonical captures and Inventory plans in the current runtime."""

import sqlite3
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date
from types import MappingProxyType
from typing import Any

from pcmrp import production_planning as engine
from pcmrp.db import DatabaseBackend
from pcmrp.planning_inputs import CompanionPlanningInputs
from pcmrp.production_planning import InventoryPlan, PlanningSnapshot, PurchaseSupplySnapshot
from pcmrp.snapshot_reader import SnapshotReader


class ProductionPlanning:
    """Read-only planning over one backend and a generation-pinned source reader.

    Recreate this owner when replacing its backend. Source changes and business
    day rollover invalidate captures; SQLite writes recheck Companion planning
    inputs. Backends without a change counter are recaptured each time.
    An explicit retained input revision is detached at construction and cached
    until its source or business date changes; it cannot also use a live backend.
    Inventory filters never alter canonical allocation.
    Returned captures are immutable; plan exports are independently mutable.
    Exceptions propagate, and a failed calculation never replaces a good cache.
    """

    def __init__(
        self,
        *,
        snapshot_reader: SnapshotReader,
        db: DatabaseBackend | None = None,
        inputs: CompanionPlanningInputs | None = None,
        as_of: date | None = None,
        source_purchase_supply: tuple[PurchaseSupplySnapshot, ...] | None = None,
        retain_book_lines: bool = False,
    ):
        if (db is None) == (inputs is None):
            raise ValueError("Choose one live backend or retained planning input revision")
        self._reader = snapshot_reader
        self._db = db
        self._inputs = inputs.frozen_copy() if inputs is not None else None
        self._as_of = as_of
        self._source_purchase_supply = source_purchase_supply
        self._capture_cache: tuple[tuple[Any, ...], tuple[Any, ...], PlanningSnapshot] | None = None
        self._retain_book_lines = retain_book_lines
        self._inventory_cache: tuple[str, InventoryPlan] | None = None
        self._operation_capture = ContextVar("planning_operation", default=None)
        self._resolved_cache = None

    def resolved_parts(self, numbers: set[str] | None = None):
        """Resolve display policy across Inventory, or just the occurrences in a document."""
        from pcmrp.classifier import resolve_classifications
        from pcmrp.lead_time import resolve_lead_time

        snapshot = self.capture()
        if self._resolved_cache is not None and self._resolved_cache[0] == snapshot.snapshot_id:
            cached = self._resolved_cache[1]
            if numbers is None:
                return cached
            return MappingProxyType({number: cached[number] for number in numbers if number in cached})
        configuration = snapshot.configuration
        types = resolve_classifications(snapshot.part_records, snapshot.bom_lines, configuration, numbers=numbers)
        leads = {row["part_number"].upper(): row["lead_days"] for row in configuration.lead_overrides}
        defaults = {row["name"].upper(): row["default_lead_time_days"] for row in configuration.part_types}
        resolved = {}
        for number, part_type in types.items():
            days, source = resolve_lead_time(
                part_override=leads.get(number),
                pcmrp_lead=snapshot.part_records[number].get("LTIME"),
                type_default=defaults.get(part_type.upper()),
            )
            resolved[number] = MappingProxyType({"parttype": part_type, "lead_days": days, "lead_source": source})
        result = MappingProxyType(resolved)
        if numbers is None:
            self._resolved_cache = (snapshot.snapshot_id, result)
        return result

    @contextmanager
    def operation(self, capture=None, *, context: str | None = None):
        """Retain one immutable capture across nested Book/Report consumers."""
        if self._operation_capture.get() is not None:
            yield self._operation_capture.get()
            return
        try:
            value = (capture or self.capture)()
        except Exception as exc:
            if context:
                raise RuntimeError(f"Canonical Production Planning unavailable for {context}: {exc}") from exc
            raise
        token = self._operation_capture.set(value)
        try:
            with self._reader.use_capture(value):
                yield value
        finally:
            self._operation_capture.reset(token)

    def capture(self) -> PlanningSnapshot:
        """Capture all inputs consistently, reusing an unchanged SQLite capture."""
        retained = self._operation_capture.get()
        if retained is not None:
            return retained
        with self._reader.planning_read():
            db_connection = getattr(self._db, "conn", None)
            db_changes = getattr(db_connection, "total_changes", None)
            # SQLite total_changes does not advance on rollback. Never reuse
            # or publish a cached capture from an open backend transaction.
            cacheable = (
                self._inputs is not None
                or db_changes is not None
                and not (isinstance(db_connection, sqlite3.Connection) and db_connection.in_transaction)
            )
            source_key = (
                id(self._db),
                *self._reader.cache_token(),
                self._as_of.isoformat() if self._as_of is not None else engine.planning_as_of_date(),
            )
            backend_key = (
                db_changes,
                db_connection.execute("PRAGMA data_version").fetchone()[0]
                if isinstance(db_connection, sqlite3.Connection)
                else None,
            )
            inputs = self._inputs
            if cacheable and self._capture_cache:
                cached_source, cached_backend, cached_snapshot = self._capture_cache
                if cached_source == source_key:
                    if cached_backend == backend_key:
                        return cached_snapshot
                    # Jobs and history share this database. Reuse the full
                    # source capture when its actual Companion inputs agree.
                    inputs = self._db.capture_planning_inputs()
                    if self._source_purchase_supply is not None and inputs.purchase_orders:
                        raise ValueError("Source purchases cannot be mixed with retained Companion purchases")
                    purchases = (
                        engine.capture_purchase_supply(inputs, cached_snapshot.demands)
                        if self._source_purchase_supply is None
                        else self._source_purchase_supply
                    )
                    if (
                        purchases == cached_snapshot.purchase_supply
                        and inputs.configuration == cached_snapshot.configuration
                    ):
                        self._capture_cache = (source_key, backend_key, cached_snapshot)
                        return cached_snapshot

            captured = engine.capture_planning_snapshot(
                self._reader,
                self._db,
                inputs=inputs,
                as_of=self._as_of,
                source_purchase_supply=self._source_purchase_supply,
            )
            if cacheable:
                self._capture_cache = (source_key, backend_key, captured)
            return captured

    def with_policy(self, inputs: CompanionPlanningInputs) -> "ProductionPlanning":
        """Build a successor over the same verified reader, source purchases and business day."""
        if (
            self._db is not None
            or self._source_purchase_supply is None
            or self._as_of is None
            or self._capture_cache is None
            or self._inventory_cache is None
            or inputs.purchase_orders
            or inputs.schedule_orders
        ):
            raise ValueError("Policy replacement requires a prepared, pinned service view")
        successor = ProductionPlanning(
            snapshot_reader=self._reader,
            inputs=inputs,
            as_of=self._as_of,
            source_purchase_supply=self._source_purchase_supply,
            retain_book_lines=self._retain_book_lines,
        )
        if self._inputs.accepted_arrivals != inputs.accepted_arrivals:
            # Source identities and quantities remain native. Revisit allocation once
            # when an accepted schedule changes the dated portions of that supply.
            successor.inventory()
            return successor
        source_key, backend_key, previous = self._capture_cache
        snapshot, plan, changed = engine.reconfigure_inventory(
            previous, self._inventory_cache[1], successor._inputs.configuration
        )
        successor._capture_cache = (source_key, backend_key, snapshot)
        successor._inventory_cache = (snapshot.snapshot_id, plan)
        if changed is not None and self._resolved_cache and self._resolved_cache[0] == previous.snapshot_id:
            resolved = dict(self._resolved_cache[1])
            resolved.update(successor.resolved_parts(changed))
            successor._resolved_cache = (snapshot.snapshot_id, MappingProxyType(resolved))
        return successor

    def inventory(self) -> InventoryPlan:
        """Reuse the current full-population plan, independent of lookup filters."""
        snapshot = self.capture()
        if self._inventory_cache is None or self._inventory_cache[0] != snapshot.snapshot_id:
            plan = engine.plan_inventory(snapshot, retain_book_lines=self._retain_book_lines)
            self._inventory_cache = (snapshot.snapshot_id, plan)
        return self._inventory_cache[1]

    def current_book_lines(self, snapshot):
        """Borrow only previously completed Inventory allocation for this exact capture."""
        if self._inventory_cache is not None and self._inventory_cache[0] == snapshot.snapshot_id:
            return self._inventory_cache[1].book_selections
        return None

    def production_orders(
        self,
        aerial_parts: list[str],
        *,
        sales_orders: list[str] | None = None,
    ) -> tuple[dict, list[dict]]:
        """Export canonical scope and classified Report rows from one capture.

        Selected Sales Orders retain all their remaining demand quantities.
        Classification and lead policy use the same full-population capture as
        allocation; visible-row filtering belongs to the later preparation.
        Every returned plan and row is independently mutable by its consumer.
        """
        with self.operation() as snapshot:
            roots = {str(part).strip().upper() for part in aerial_parts}
            orders = tuple(str(order).strip() for order in sales_orders or [] if str(order).strip())
            selected = [
                demand.demand_id
                for order in orders
                for demand in snapshot.demands
                if demand.sales_order == order and demand.root_part_number in roots
            ]
            if orders and not selected:
                raise ValueError("No canonical planning demand matched the selected Sales Orders")
            plan = engine.plan_production_orders(snapshot, aerial_parts, selected or None).to_dict()
            # Decide visibility only after allocating all demand. Classification
            # still sees every child of each planned part in the same capture.
            resolved = self.resolved_parts({item["part_number"] for item in plan["items"]})
            visible_types = {
                row["name"].strip().upper()
                for row in snapshot.configuration.part_types
                if row.get("show_in_production_orders")
            }
            rows = [
                {
                    **item,
                    "ticket_type": resolved[item["part_number"]]["parttype"],
                    "lead_days": resolved[item["part_number"]]["lead_days"],
                    "lead_source": resolved[item["part_number"]]["lead_source"],
                }
                for item in plan["items"]
                if item["part_number"] in resolved
                and resolved[item["part_number"]]["parttype"].strip().upper() in visible_types
            ]
            return plan, rows
