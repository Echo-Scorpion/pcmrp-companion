"""Fixed read-only worker. Receives neither SQL credentials nor Windows actors."""

import hashlib
import json
import re
from datetime import date
from pathlib import Path

from book_builder.document_preparation import ReportSelectionError
from book_builder.pilot.enrollment_files import read_bytes, unique_object
from book_builder.production_catalog import PartNotFound
from pcmrp.source_generation import PreparedSourceGeneration

from .bom_analysis_values import MaterialScenario
from .book_queries import BookPreparationQuery
from .directory_changes import directory_changes
from .inventory import (
    AssemblySearchQuery,
    FilterValuesQuery,
    InventoryQuery,
    PartQuery,
    SalesOrderSearchQuery,
    StockUnitsQuery,
    WhereUsedQuery,
)
from .inventory_view import LocalInventoryViews
from .plan_review import PlanEvidenceQuery
from .policy_preview import PreviewWork
from .policy_values import PolicyValues
from .purchase_catalog import CatalogQuery
from .purchase_read import BuyerReportQuery, SupplierCheck
from .purchase_review_values import PurchaseScenario
from .report_components import ReportComponentQuery
from .report_queries import ProductionOrdersQuery, ReportPreparationQuery, ReportScopeQuery
from .schedule_values import ScheduleRequest
from .supply_preview import SupplyPreviewQuery
from .view_protocol import (
    MAX_CONFIGURATION,
    MAX_REQUEST,
    MAX_RESPONSE,
    ViewMessages,
)
from .work_order_components import WorkOrderComponentQuery

_QUERIES = {
    "schedule": ScheduleRequest,
    "material_impact": MaterialScenario,
    "book_plan": BookPreparationQuery,
    "assemblies": AssemblySearchQuery,
    "report_components": ReportComponentQuery,
    "work_order_components": WorkOrderComponentQuery,
    "supply_preview": SupplyPreviewQuery,
    "plan_review": PlanEvidenceQuery,
    "sales_orders": SalesOrderSearchQuery,
    "query": InventoryQuery,
    "detail": PartQuery,
    "count_position": PartQuery,
    "policy_preview": PreviewWork,
    "stock_units": StockUnitsQuery,
    "filter_values": FilterValuesQuery,
    "where_used": WhereUsedQuery,
    "buyer_report": BuyerReportQuery,
    "purchase_projection": PurchaseScenario,
    "supplier_terms": PartQuery,
    "verify_purchase_supplier": SupplierCheck,
    "purchase_catalog": CatalogQuery,
    "production_orders": ProductionOrdersQuery,
    "report_inputs": ReportScopeQuery,
    "prepare_report": ReportPreparationQuery,
}


def run(root: Path):
    encoded = read_bytes(root / "view.json", MAX_CONFIGURATION)
    value = json.loads(encoded, object_pairs_hook=unique_object)
    if set(value) != {"schema", "attempt", "generation", "policy", "policy_sha256", "business_date"} or (
        value["schema"] != "inventory-view-2"
        or value["attempt"] != root.name
        or re.fullmatch(r"[0-9a-f]{32}", root.name) is None
    ):
        raise ValueError("View enrollment differs")
    # Strict JSON validation preserves policy tuple/UUID contracts without
    # trusting mutable in-process dictionaries received from a caller.
    policy = PolicyValues.model_validate_json(json.dumps(value["policy"]))
    if policy.digest != value["policy_sha256"]:
        raise ValueError("View policy differs")
    generation = PreparedSourceGeneration(
        **(value["generation"] | {"directory": Path(value["generation"]["directory"])})
    )
    identity = {"attempt": root.name, "configuration_sha256": hashlib.sha256(encoded).hexdigest()}
    policy_sha256 = value["policy_sha256"]
    messages = ViewMessages(root)
    with (
        LocalInventoryViews().open(generation, policy, date.fromisoformat(value["business_date"])) as view,
        messages.exchange("response.json"),
        directory_changes(root) as changed,
    ):
        messages.write("ready.json", identity | {"ready": True}, 4096)
        while not (root / "stop.request").exists():
            path = root / "request.json"
            if not path.exists():
                changed(1000)
                continue
            request = messages.read("request.json", MAX_REQUEST)
            if set(request) != {"id", "operation", "params"} or (
                not isinstance(request["id"], str)
                or re.fullmatch(r"[0-9a-f]{32}", request["id"]) is None
                or (request["operation"] not in _QUERIES and request["operation"] != "reconfigure")
            ):
                raise ValueError("Invalid view request")
            if request["operation"] == "reconfigure":
                params = request["params"]
                if set(params) != {"previous", "next"} or params["previous"] != policy_sha256:
                    raise ValueError("Wrong prior Inventory policy")
                updated = messages.read_policy(params["next"], previous=policy)
                (root / "policy.json").unlink()
                view.reconfigure(updated)
                policy = updated
                policy_sha256 = params["next"]
                response = {"value": True, "error": None}
            else:
                query = _QUERIES[request["operation"]].model_validate_json(json.dumps(request["params"]))
                try:
                    response = {"value": view.read(request["operation"], query.model_dump(mode="json")), "error": None}
                except PartNotFound:
                    response = {"value": None, "error": "not_found"}
                except ReportSelectionError as error:
                    response = {"value": None, "error": "report_selection:" + error.code}
            # Removing the consumed request precedes response publication; the
            # serial coordinator cannot enqueue the next one before this reply.
            path.unlink()
            receipt = identity | {"id": request["id"], "policy_sha256": policy_sha256}
            messages.write("response.json", receipt | response, MAX_RESPONSE)


def main() -> int:
    try:
        run(Path.cwd())
        return 0
    except Exception:
        # The process owner retains a bounded exit receipt, never business data
        # or a Python traceback in an OS/service log.
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
