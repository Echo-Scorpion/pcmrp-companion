"""Report composition shared by desktop Documents and owned service work.

Only canonical input capture, provenance and output ownership are borrowed.
No Book adapters, database, Drawing lookup or printer is needed.
"""

from pathlib import Path

from book_builder.document_preparation import (
    confirmed_preparation,
    preparation_view,
    report_content_request,
    retain_preparation,
    select_report_items,
)
from book_builder.path_utils import compress_serials


class ReportDocuments:
    def __init__(self, *, report_inputs, planning_metadata, resolve_output_dir, make_run_dir):
        self._report_inputs = report_inputs
        self._planning_metadata = planning_metadata
        self._resolve_output_dir = resolve_output_dir
        self._make_run_dir = make_run_dir

    def prepare(self, params: dict, preparation_id: str) -> dict:
        request = report_content_request(params)
        inputs = self._report_inputs(params)
        items = select_report_items(inputs, request)
        planning = self._planning_metadata(inputs["plan"])
        view = preparation_view(preparation_id, (), planning["freshness"])
        base_dir = self._resolve_output_dir(params)
        run_dir = self._make_run_dir(base_dir, "prepared_report")
        payload = {
            "version": 1,
            "kind": "production_orders_report",
            "request": request,
            "view": view,
            "output_dir": base_dir,
            "aerial_parts": inputs["aerial_parts"],
            "items": items,
            "planning": planning,
            "source_selections": [
                {key: value for key, value in selection.items() if key != "nodes"}
                for selection in inputs["plan"]["selections"]
            ],
        }
        return {"view": view, "resource": retain_preparation(payload, Path(run_dir))}

    def render(self, resource: dict, params: dict) -> dict:
        return render_report(resource, params, make_run_dir=self._make_run_dir)


def render_report(resource: dict, params: dict, *, make_run_dir) -> dict:
    """Render retained inputs without borrowing fresh calculation capabilities."""
    from book_builder.make_report import generate_make_report

    payload = confirmed_preparation(resource, params, "production_orders_report", report_content_request(params))
    label = compress_serials(payload["aerial_parts"], separator="_", empty="")
    run_dir = make_run_dir(payload["output_dir"], label)
    path = generate_make_report(
        [],
        payload["aerial_parts"],
        run_dir,
        production_order_items=payload["items"],
        planning_metadata=payload["planning"],
    )
    return {
        "output_path": path,
        "preparation_id": payload["view"]["preparation_id"],
        "source": payload["view"]["source"],
    }
