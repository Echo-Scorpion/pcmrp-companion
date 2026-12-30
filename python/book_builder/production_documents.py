"""Own Production Core document generation using the existing adapters."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any
from uuid import uuid4

from book_builder.pcmrp_snapshot_service import PcmrpSnapshot
from book_builder.production_book import ProductionBook
from book_builder.production_catalog import ProductionCatalog
from book_builder.production_report import ReportDocuments
from book_builder.production_work_orders import (
    IndividualDocuments,
    capture_individual_inputs,
    individual_planning_metadata,
)
from pcmrp.db import DatabaseBackend
from pcmrp.models import BomNode


class ProductionDocuments(ProductionBook):
    """Adapt legacy desktop configuration to the shared document owners."""

    def __init__(
        self,
        *,
        snapshot: PcmrpSnapshot,
        db: DatabaseBackend,
        planning,
        resolve_output_dir: Callable[[dict[str, Any]], str],
        catalog: ProductionCatalog,
        make_run_dir: Callable[[str, str], str],
        resolve_templates_path: Callable[[], str | None],
        resolve_book_units: Callable[[dict[str, Any]], list[dict[str, Any]]],
        plan_book_unit_trees: Callable[..., tuple[dict[str, Any], list[list[BomNode]]]],
        plan_production_order_items: Callable[..., tuple[dict[str, Any], list[dict[str, Any]]]],
        report_inputs: Callable[..., dict],
    ) -> None:
        super().__init__(
            source_reader=lambda: snapshot.reader,
            source_offline=lambda: snapshot.offline,
            planning=planning,
            resolve_output_dir=resolve_output_dir,
            resolve_prints=catalog.resolve_prints,
            make_run_dir=make_run_dir,
            resolve_templates_path=resolve_templates_path,
            resolve_book_units=resolve_book_units,
            plan_book_unit_trees=plan_book_unit_trees,
            plan_production_order_items=plan_production_order_items,
            shared_output_path=lambda: db.get_config("shared_output_path"),
        )
        self._snapshot = snapshot
        self._catalog = catalog
        self._individuals = IndividualDocuments(
            capture_inputs=lambda items: capture_individual_inputs(self._snapshot.reader, self._planning, items),
            planning_metadata=lambda: individual_planning_metadata(
                self._planning.capture(), self._snapshot.reader, offline=self._snapshot.offline
            ),
            resolve_prints=lambda parts, params: self._catalog.resolve_prints(parts, params),
            resolve_output_dir=lambda params: self._resolve_output_dir(params),
            make_run_dir=lambda base, label: self._make_run_dir(base, label),
        )
        self._reports = ReportDocuments(
            report_inputs=report_inputs,
            planning_metadata=lambda plan: self._book_planning_metadata(
                plan, self._snapshot.reader, self._snapshot.offline
            ),
            resolve_output_dir=resolve_output_dir,
            make_run_dir=make_run_dir,
        )

    def generate_individual_work_orders(self, params: dict[str, Any]) -> dict[str, Any]:
        """Prepare direct callers too; warnings require the explicit review flow."""
        prepared = self.prepare_individual_work_orders(params, uuid4().hex)
        if prepared["view"]["warning_ids"]:
            raise ValueError("Prepare and confirm the Work Order warnings before generating a packet.")
        return self.render_prepared_work_orders(
            prepared["resource"],
            {**params, "preparation_id": prepared["view"]["preparation_id"], "accepted_warning_ids": []},
        )

    def prepare_individual_work_orders(self, params: dict, preparation_id: str) -> dict:
        """Retain the actual inputs and resources before showing their warning."""
        with self._planning.operation():
            return self._individuals.prepare(params, preparation_id)

    def render_prepared_work_orders(self, resource: dict, params: dict) -> dict:
        """Render retained inputs without entering a fresh Planning operation."""
        return self._individuals.render(resource, params)

    def generate_make_report(self, params: dict[str, Any]) -> dict[str, Any]:
        """Direct callers also retain inputs and cannot bypass source warnings."""
        if not params.get("aerials") and not params.get("sales_order"):
            return {"error": "No aerials or sales_order provided"}
        prepared = self.prepare_make_report(params, uuid4().hex)
        if prepared["view"]["warning_ids"]:
            raise ValueError("Prepare and confirm the Production Orders Report warnings before generating.")
        return self.render_prepared_report(
            prepared["resource"],
            {**params, "preparation_id": prepared["view"]["preparation_id"], "accepted_warning_ids": []},
        )

    def prepare_make_report(self, params: dict, preparation_id: str) -> dict:
        with self._planning.operation(context="Production Orders"):
            return self._reports.prepare(params, preparation_id)

    def render_prepared_report(self, resource: dict, params: dict) -> dict:
        return self._reports.render(resource, params)
