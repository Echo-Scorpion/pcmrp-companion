"""Immutable Companion inputs captured in one backend read transaction."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from types import MappingProxyType
from typing import Any


def _scalar(value):
    if value is None or type(value) in (str, int, float):
        return value
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    raise ValueError("Planning inputs require scalar rows")


def _freeze_row(row):
    return MappingProxyType({key: _scalar(value) for key, value in row.items()})


def _freeze_rows(rows):
    return tuple(map(_freeze_row, rows))


@dataclass(frozen=True)
class PlanningConfiguration:
    """Read adapter for existing classification/Book consumers, without a live DB."""

    overrides: Mapping[str, Mapping[str, Any]]
    part_types: tuple[Mapping[str, Any], ...]
    lead_overrides: tuple[Mapping[str, Any], ...]

    def list_overrides(self) -> list[dict]:
        return [dict(row) for row in self.overrides.values()]

    def list_part_types(self) -> list[dict]:
        return [dict(row) for row in self.part_types]


@dataclass(frozen=True)
class CompanionPlanningInputs:
    configuration: PlanningConfiguration
    schedule_orders: tuple[Mapping[str, Any], ...]
    purchase_orders: tuple[Mapping[str, Any], ...]
    accepted_arrivals: tuple[Mapping[str, Any], ...] = ()

    def frozen_copy(self) -> "CompanionPlanningInputs":
        """Detach scalar rows before an owner retains them across operations."""
        # The marker belongs only to a completed deep copy. dataclasses.replace
        # constructs a fresh instance and cannot carry it onto new, mutable rows.
        if getattr(self, "_detached", False):
            return self

        detached = CompanionPlanningInputs(
            PlanningConfiguration(
                MappingProxyType({key: _freeze_row(row) for key, row in self.configuration.overrides.items()}),
                _freeze_rows(self.configuration.part_types),
                _freeze_rows(self.configuration.lead_overrides),
            ),
            _freeze_rows(self.schedule_orders),
            _freeze_rows(self.purchase_orders),
            _freeze_rows(self.accepted_arrivals),
        )
        object.__setattr__(detached, "_detached", True)
        return detached


def read_planning_inputs(query: Callable[[str], list[dict]]) -> CompanionPlanningInputs:
    """Read only the fields used by the current planning/document consumers.

    The concrete backend owns the read transaction; no connection escapes it.
    Actor/history timestamps are not calculation inputs and cannot invalidate a
    capture merely because unrelated document history was written.
    """
    overrides = _freeze_rows(
        query(
            """SELECT part_number, ticket_type, has_print, print_file, locate, notes,
                      is_raw_material
               FROM overrides ORDER BY part_number"""
        )
    )
    types = _freeze_rows(
        query(
            """SELECT name, color, description, sort_order, is_work_order, is_builtin,
                      show_in_production_orders, show_in_shipout, default_lead_time_days
               FROM part_types ORDER BY sort_order"""
        )
    )
    leads = _freeze_rows(query("SELECT part_number, lead_days FROM part_lead_overrides ORDER BY part_number"))
    schedules = _freeze_rows(query("SELECT id, sales_order, aerial_id FROM schedule_orders ORDER BY id"))
    purchases = _freeze_rows(
        query(
            """SELECT id, po_number, source_line_id, part_number, qty_ordered, qty_received,
                      expected_date, status, blanket_po_id, order_id
               FROM purchase_orders ORDER BY id"""
        )
    )
    return CompanionPlanningInputs(
        configuration=PlanningConfiguration(
            MappingProxyType({str(row["part_number"]).strip().upper(): row for row in overrides}), types, leads
        ),
        schedule_orders=schedules,
        purchase_orders=purchases,
    )
