"""One canonical Inventory view; no database, actor, publication or source access.

The service supplies an admitted immutable generation and policy. This owner
also runs in the isolated worker, so process separation never duplicates math.
"""

import json
from collections import OrderedDict
from contextlib import contextmanager

from book_builder.delivery_risk import date_lock_conflict, explain_delivery, replenishment_basis
from book_builder.document_preparation import select_report_items
from book_builder.production_catalog import CatalogSnapshot, ProductionCatalog
from book_builder.production_planning_service import ProductionPlanning
from book_builder.production_selections import ProductionSelections
from pcmrp.db import normalize_part_number
from pcmrp.purchase_reporting import DeliveryIndex, buyer_report, purchase_date_locks, supplier_terms
from pcmrp.purchase_sizing import PartOrderTerms, purchase_sizing
from pcmrp.purchase_units import unit

from .book_readiness import BookReadiness
from .count_position import count_position
from .inventory_timeline import explain_timeline
from .plan_review import review_evidence
from .policy_preview import preview_policy
from .purchase_catalog import match_supplier, matches_ratio, selected_options
from .report_components import ReportComponents
from .store import StoreConflict
from .supply_preview import SupplyPreviewQuery, attach_planned_arrivals, preview_supply
from .work_order_components import WorkOrderComponents


class ViewUnavailable(StoreConflict):
    """An owned calculation process or its bounded protocol failed."""


def _verified_supplier(connection, query):
    supplier_id = query["supplier_id"]
    if not supplier_id or supplier_id.lower().startswith("manual:") or not query["lines"]:
        return False
    for line in query["lines"]:
        terms = supplier_terms(connection, line["part_number"])
        if (
            not match_supplier(terms, supplier_id, query["supplier_name"], line["stock_unit"])
            or not line.get("purchase_unit")
            or terms.get("purchase_unit") != line.get("purchase_unit")
            or not matches_ratio(terms.get("stock_per_purchase_unit"), line.get("units_per_purchase"))
        ):
            return False
    return True


class InventoryView:
    COMPONENT_CACHE_PAGES = 128
    COMPONENT_CACHE_BYTES = 4 * 1024 * 1024

    def __init__(self, reader, purchases, values, business_date):
        self._source = reader
        self._original_supply = purchases
        self._date_locks = purchase_date_locks(reader.snapshot.conn)
        self._business_date = business_date
        self._catalog = None
        planning = ProductionPlanning(
            snapshot_reader=reader,
            inputs=values.inputs(),
            as_of=business_date,
            source_purchase_supply=purchases,
            retain_book_lines=True,
        )
        self._prepare(planning)
        self._values = values

    def reconfigure(self, values):
        """Exclusive handoff to a new policy. No query projections survive the change."""
        self._prepare(self._planning.with_policy(values.inputs()))
        self._values = values

    def _prepare(self, planning):
        reader = self._source
        self._planning = planning
        self._material_preview = None
        self._schedule_catalog = None
        self._planning.inventory()
        self._planning.resolved_parts()
        self._components = ReportComponents(reader, self._planning)
        self._manual_components = WorkOrderComponents(reader, self._planning)
        self._component_pages = OrderedDict()
        self._component_page_bytes = 0
        self._delivery_index = DeliveryIndex()
        self._selections = ProductionSelections(reader, self._planning)
        catalog = ProductionCatalog(
            snapshot=CatalogSnapshot(reader), planning=self._planning, retain_inventory_rows=True
        )
        catalog.prepare_inventory(previous=self._catalog)
        self._catalog = catalog
        self._assemblies = None
        self._book_readiness = None

    def _component_page(self, operation, params):
        # The host owns one view per generation, policy revision and business date.
        # Cache only requested pages, never a full tree for every employee's root.
        key = (operation, params["part_number"], tuple(params.get("path", ())), params["offset"])
        cached = self._component_pages.get(key)
        if cached is not None:
            self._component_pages.move_to_end(key)
            return json.loads(cached)
        owner = self._components if operation == "report_components" else self._manual_components
        result = owner.page(params)
        encoded = json.dumps(result, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        if len(encoded) <= self.COMPONENT_CACHE_BYTES:
            while self._component_pages and (
                len(self._component_pages) >= self.COMPONENT_CACHE_PAGES
                or self._component_page_bytes + len(encoded) > self.COMPONENT_CACHE_BYTES
            ):
                _, evicted = self._component_pages.popitem(last=False)
                self._component_page_bytes -= len(evicted)
            self._component_pages[key] = encoded
            self._component_page_bytes += len(encoded)
        return result

    def _impact(self, params):
        from pcmrp.production_planning import BomLineSnapshot

        from .bom_analysis import MaterialPreview
        from .view_protocol import MAX_RESPONSE

        if self._material_preview is None:
            self._material_preview = MaterialPreview(self._planning.capture, inventory=self._planning.inventory())
        lines = {
            parent: tuple(BomLineSnapshot(parent, *row) for row in rows) for parent, rows in params["lines"].items()
        }
        try:
            result = self._material_preview.compare_lines(lines, self._source.snapshot.conn)
            encoded = json.dumps(result, separators=(",", ":"), allow_nan=False)
        except (ValueError, ArithmeticError):
            # A recursive or invalid proposal must not evict the current
            # Inventory view. Let Engineering report its normal validation error.
            return None
        if len(encoded) + 4096 > MAX_RESPONSE:
            return None
        return json.loads(encoded)

    def read(self, operation, params):
        with self._planning.operation():
            if operation == "query":
                result = self._catalog.query_inventory(params)
                if self._date_locks and params.get("shortages_and_delivery_risks"):
                    parts = self._planning.inventory().view["parts"]
                    for row in result["items"]:
                        if "delivery_risk" in row and date_lock_conflict(
                            parts[normalize_part_number(row["partno"])]["evidence"], self._date_locks
                        ):
                            row["delivery_risk"]["mrp_date_locked"] = True
                if params.get("include_demand_breakdown"):
                    parts = self._planning.inventory().view["parts"]
                    for row in result["items"]:
                        planning = parts[normalize_part_number(row["partno"])]
                        row["order_demand"] = planning["order_demand"]
                        row["shelf_demand"] = planning["shelf_demand"]
                if params.get("include_purchase_sizing"):
                    rows = result["items"]
                    parts = self._planning.inventory().view["parts"]
                    capture = self._planning.capture()
                    numbers = [normalize_part_number(row["partno"]) for row in rows]
                    terms = PartOrderTerms.read_page(self._source.snapshot.conn, numbers)
                    for row, number in zip(rows, numbers, strict=True):
                        planning = parts[number]
                        row["planning_eligible_on_hand"] = planning["planning_eligible_on_hand"]
                        row["purchase_sizing"] = purchase_sizing(
                            planning, terms.get(number), sourcing=capture.sourcing[number]
                        )
                        if params.get("include_demand_breakdown"):
                            row["replenishment_basis"] = replenishment_basis(planning, capture, number)
                        if "stock_targets" in planning:
                            row["stock_targets"] = dict(planning["stock_targets"])
            elif operation in ("report_components", "work_order_components"):
                result = self._component_page(operation, params)
            elif operation == "material_impact":
                result = self._impact(params)
            elif operation == "policy_preview":
                result = preview_policy(self._planning, self._values, params)
            elif operation == "schedule":
                from .schedule_materials import schedule_page
                from .schedule_sources import ScheduleCatalog

                if self._schedule_catalog is None:
                    self._schedule_catalog = ScheduleCatalog(self._planning, date_locks=self._date_locks)
                result = schedule_page(self._planning, self._source.snapshot.conn, self._schedule_catalog, params)
            elif operation == "book_plan":
                from .book_documents import plan_book_content
                from .book_plan import pack_book_plan
                from .book_queries import BookPreparationQuery

                query = BookPreparationQuery.model_validate_json(json.dumps(params))
                try:
                    result = pack_book_plan(plan_book_content(query, self._source, self._planning), query)
                except ValueError:
                    # The durable attempt reports its normal selection error using the dedicated worker.
                    result = None
            elif operation == "sales_orders":
                result = self._selections.search_open_order_lines(**params)
            elif operation == "assemblies" and params.get("book_selection"):
                if self._book_readiness is None:
                    self._book_readiness = BookReadiness(self._planning)
                result = self._book_readiness.page(params)
            elif operation == "assemblies":
                # All pages on this view share one immutable source, classification and planning date.
                if params["query"]:
                    rows = self._catalog.search_assemblies({"query": params["query"], "limit": 0})
                else:
                    if self._assemblies is None:
                        self._assemblies = self._catalog.search_assemblies({"query": "", "limit": 0})
                    rows = self._assemblies
                if part_type := params.get("type_filter"):
                    key = part_type.upper()
                    rows = [row for row in rows if row["parttype"].upper() == key]
                start = params["offset"]
                page = [row.copy() for row in rows[start : start + params["limit"]]]
                if params.get("include_stock_targets"):
                    parts = self._planning.inventory().view["parts"]
                    for row in page:
                        targets = parts[row["partno"]].get("stock_targets")
                        if targets:
                            row["stock_targets"] = dict(targets)
                result = {
                    "items": page,
                    "total": len(rows),
                    "business_date": self._planning.capture().as_of_date,
                }
            elif operation == "plan_review":
                result = review_evidence(
                    self._planning.capture(),
                    self._planning.inventory(),
                    self._source.snapshot.conn,
                    params.get("part_number"),
                    self._date_locks,
                    params.get("tracked", ()),
                ).model_dump(mode="json")
            elif operation == "supply_preview":
                query = SupplyPreviewQuery.model_validate_json(json.dumps(params))
                terms = PartOrderTerms.read_page(self._source.snapshot.conn, [query.part_number]).get(query.part_number)
                result = preview_supply(
                    self._planning.capture(),
                    self._planning.inventory(),
                    self._date_locks,
                    query,
                    stock_unit=terms.stock_unit if terms else None,
                ).model_dump(mode="json")
            elif operation == "detail":
                result = self._catalog.part_planning(params)
                explain_delivery(result["evidence"], self._date_locks)
                explain_timeline(result["evidence"])
            elif operation == "count_position":
                result = count_position(self._source.snapshot.conn, self._planning.capture(), params["part_number"])
            elif operation == "stock_units":
                # Only the part master's stock label may leave this projection. Older
                # generations can retain UOM alone. Never substitute the purchase unit.
                numbers = params["part_numbers"]
                terms = PartOrderTerms.read_page(self._source.snapshot.conn, numbers)
                result = {number: terms[number].stock_unit for number in numbers if number in terms}
                missing = [number for number in numbers if not result.get(number)]
                if missing:
                    legacy = self._source.get_parts_batch(missing)
                    result.update({number: unit(legacy.get(number, {}).get("UOM")) for number in missing})
            elif operation == "production_orders":
                plan, items = self._planning.production_orders(
                    params["aerials"],
                    sales_orders=params["sales_order"],
                )
                result = {"plan": plan, "items": items}
            elif operation == "report_inputs":
                result = self._selections.report_inputs(
                    params,
                    calculate=self._planning.production_orders,
                )
            elif operation == "prepare_report":
                inputs = self._selections.report_inputs(
                    params,
                    calculate=self._planning.production_orders,
                )
                result = {**inputs, "items": select_report_items(inputs, params)}
            elif operation == "purchase_projection":
                from .purchase_projection import compare_purchases

                result = compare_purchases(self._planning, self._original_supply, self._source.snapshot.conn, params)
            elif operation == "buyer_report":
                result = buyer_report(
                    self._source.snapshot.conn, params, self._business_date, delivery_index=self._delivery_index
                )
                if result["items"]:
                    # Read the bounded page in one batch, from the same snapshot as the PO.
                    # Never infer historical line text from today's inventory description.
                    parts = self._source.get_parts_batch(
                        [line["part_number"] for line in result["items"] if line["part_number"]]
                    )
                    for line in result["items"]:
                        key = normalize_part_number(line["part_number"] or "")
                        description = (parts.get(key, {}).get("DESCRIPT") or "").strip()
                        if description:
                            line["inventory_description"] = description
                if result["captured"] and params["scope"] != "performance":
                    capture = self._planning.capture()
                    result.update(planning_snapshot=capture.snapshot_id, planning_day=capture.as_of_date)
                    attach_planned_arrivals(capture, result["items"])
            elif operation == "purchase_catalog":
                result = {
                    p: selected_options(supplier_terms(self._source.snapshot.conn, p), params["supplier_id"])
                    for p in params["parts"]
                }
            elif operation == "verify_purchase_supplier":
                result = _verified_supplier(self._source.snapshot.conn, params)
            elif operation == "supplier_terms":
                result = supplier_terms(self._source.snapshot.conn, params["part_number"])
            elif operation in ("filter_values", "where_used"):
                rows = (
                    self._catalog.filter_values(params)
                    if operation == "filter_values"
                    else self._catalog.where_used(params)
                )
                start = params["offset"]
                result = {"items": rows[start : start + params["limit"]], "total": len(rows)}
            else:
                raise ValueError("Unknown Inventory view operation")
            response = {"freshness": self._catalog.freshness(), "result": result}
            if (
                operation == "query"
                and params.get("require_purchasing")
                and result["total"] == 1
                and len(result["items"]) == 1
            ):
                number = normalize_part_number(result["items"][0]["partno"])
                response["supplier_terms"] = supplier_terms(self._source.snapshot.conn, number)
            return response


class LocalInventoryViews:
    """Direct owner for local contract/fixture use; installed hosts isolate CPU work."""

    @contextmanager
    def open(self, generation, values, business_date):
        with generation.open_reader() as (reader, purchases):
            yield InventoryView(reader, purchases, values, business_date)
