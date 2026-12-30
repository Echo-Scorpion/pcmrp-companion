"""Sales Order urgency and whole-Book counts use the displayed capture."""

import json
from datetime import date
from pathlib import Path

from book_builder.contract_json import read_object
from book_builder.production_planning_service import ProductionPlanning
from book_builder.production_selections import ProductionSelections
from book_builder.service.api import SalesOrderPage
from book_builder.service.book_components import BookComponentQuery, component_page
from tests.test_production_planning_baseline import planning_handler as planning_handler


def test_order_urgency_uses_earliest_open_date_and_filters_complete_orders_before_paging(planning_handler):
    handler = planning_handler
    source = handler.reader._tables
    template = source["SALES"][0]
    dates = ["2026-11-26", "2026-11-19", "", "invalid", "2026-11-20", "2026-11-27", "2026-11-28"]
    parts = ["UTLN1000", "UTLN2000", "UTLN3000", "UTLN1000", "UTLN1000", "UTLN2000", "UTLN3000"]
    source["SALES"] = [
        {**template, "SONO": order, "PARTNO": number, "DATEREQ": due}
        for order, number, due in zip(["S1", "S1", "S2", "S2", "S3", "S4", "S5"], parts, dates, strict=True)
    ]
    handler.handle_request("refresh_data", {})
    planning = ProductionPlanning(snapshot_reader=handler.snap_reader, db=handler.db, as_of=date(2026, 11, 20))
    selections = ProductionSelections(handler.snap_reader, planning)
    with planning.operation():
        lookup = selections.search_open_order_lines
        all_orders = SalesOrderPage.model_validate_json(json.dumps(lookup("", 0, 10, "all")))
        assert [(row.sales_order, row.ship_status, str(row.due_date)) for row in all_orders.items] == [
            ("S1", "OVERDUE", "2026-11-19"),
            ("S1", "OVERDUE", "2026-11-19"),
            ("S2", "NO DATE", "None"),
            ("S2", "NO DATE", "None"),
            ("S3", "AT RISK", "2026-11-20"),
            ("S4", "AT RISK", "2026-11-27"),
            ("S5", "ON TRACK", "2026-11-28"),
        ]
        matched = lookup("UTLN1000", 1, 1, "OVERDUE")
        assert matched["total"] == 2 and matched["items"][0]["part_number"] == "UTLN2000"
        assert lookup("", 0, 10, "AT RISK")["total"] == 2
        assert lookup("", 0, 10, "NO DATE")["total"] == 2
        assert lookup("S3", 0, 10, "OVERDUE") == {"total": 0, "items": []}
        assert "ship_status" not in lookup("S1", 0, 2)["items"][0]


def test_entire_book_counts_repeated_components_across_packets_before_and_after_capture_upgrade(planning_handler):
    handler = planning_handler
    for part in handler.reader._tables["PARTMAST"]:
        if part["PARTNO"] in ("ASSY-FRAME", "BUY-BOLT"):
            part["COMMENT"] = "  Inspect during assembly  "
    handler.handle_request("refresh_data", {})
    documents = handler._get_production_documents()
    prepared = documents.prepare_production_book(
        {
            "aerials": ["UTLN1000", "UTLN2000"],
            "forced_work_order_part_numbers": ["ASSY-FRAME"],
            "sections": {"checklist": False, "shipout": False},
        },
        "b" * 32,
    )
    captured = read_object(Path(prepared["resource"]["path"]).read_bytes())
    assert len(captured["packets"]) == 2
    for layout in ("current", "interim", "original"):
        if layout == "interim":
            captured["version"] = 2
            captured["work_order_count"] = sum(packet.pop("work_order_count") for _, packet in captured["packets"])
        elif layout == "original":
            captured["version"] = 1
            del captured["work_order_count"]
            for _, packet in captured["packets"]:
                del packet["comment_count"]
        for packet in range(2):
            for path in ((), (0,)):
                page = component_page(captured, BookComponentQuery(packet=packet, path=path))
                assert page["component_count"] == 5 and page["work_order_count"] == 2
                assert page["comment_count"] == 4
