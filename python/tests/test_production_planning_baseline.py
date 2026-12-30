"""Executable preservation baseline for the current production-planning outcomes."""

from __future__ import annotations

import copy
import json
import math
import time
from pathlib import Path
from unittest.mock import patch

import pytest

from book_builder.main import IPCHandler, process_line

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "production_planning_baseline.json"


class SanitizedPlanningReader:
    """Minimal read-only reader backed by the checked-in sanitized fixture."""

    def __init__(self, tables: dict[str, list[dict]], pcmrp_path: Path):
        self._tables = copy.deepcopy(tables)
        self.pcmrp_path = str(pcmrp_path)

    def clear_cache(self) -> None:
        return None

    def _load_table(self, name: str) -> list[dict]:
        return copy.deepcopy(self._tables.get(name, []))


@pytest.fixture
def planning_handler(tmp_path: Path):
    fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    handler = IPCHandler(
        pcmrp_data_path=None,
        db_path=str(tmp_path / "overrides.db"),
        snapshot_db_path=str(tmp_path / "snapshot.db"),
    )
    handler.reader = SanitizedPlanningReader(fixture["tables"], tmp_path / "no-operational-data")
    handler.db.set_config("output_path", str(tmp_path / "output"))
    handler.handle_request("refresh_data", {})
    try:
        yield handler
    finally:
        handler.close()


def _rpc(handler: IPCHandler, method: str, params: dict | None = None) -> dict:
    params = dict(params or {})
    if method == "deliver_production_book":
        params.setdefault("idempotency_key", "test-book-pdf")
    request = json.dumps({"id": 16, "method": method, "params": params})
    response = json.loads(process_line(handler, request))
    assert "error" not in response, response.get("error")
    return response["result"]


def _node_by_part(nodes: list[dict], part_number: str) -> dict:
    for node in nodes:
        if node["part_number"] == part_number:
            return node
        child = _node_by_part(node["children"], part_number)
        if child:
            return child
    return {}


def _p95_ms(handler: IPCHandler, method: str, params: dict, iterations: int = 20) -> float:
    samples = []
    for _ in range(iterations):
        started = time.perf_counter()
        _rpc(handler, method, params)
        samples.append((time.perf_counter() - started) * 1000)
    samples.sort()
    return samples[math.ceil(len(samples) * 0.95) - 1]


def test_inventory_lookup_preserves_stores_paint_and_purchase_supply(planning_handler: IPCHandler):
    result = _rpc(planning_handler, "query_inventory", {"search": "BUY-", "sort_field": "partno"})
    items = {item["partno"]: item for item in result["items"]}

    assert result["total"] == 2
    assert {
        "stores": items["BUY-BOLT"]["onhand"],
        "paint": items["BUY-BOLT"]["area2qty"],
        "on_order": items["BUY-BOLT"]["onorder"],
        "total_on_hand": items["BUY-BOLT"]["onhand"] + items["BUY-BOLT"]["area2qty"],
    } == {"stores": 3.0, "paint": 1.0, "on_order": 2.0, "total_on_hand": 4.0}
    assert {
        "stores": items["BUY-PANEL"]["onhand"],
        "paint": items["BUY-PANEL"]["area2qty"],
        "on_order": items["BUY-PANEL"]["onorder"],
        "total_on_hand": items["BUY-PANEL"]["onhand"] + items["BUY-PANEL"]["area2qty"],
    } == {"stores": 0.0, "paint": 2.0, "on_order": 1.0, "total_on_hand": 2.0}

    assert result["planning"] == {
        "mode": "canonical",
        "authoritative_path": "canonical",
        "writes_permitted": False,
        "snapshot_id": result["planning"]["snapshot_id"],
        "as_of_date": result["planning"]["as_of_date"],
        "policy_version": "stores-paint-v1",
    }
    assert result["planning"]["snapshot_id"].startswith("planning:")
    assert {
        "planning_available": items["BUY-BOLT"]["avail"],
        "system_demand": items["BUY-BOLT"]["system_demand"],
        "allocated_supply": items["BUY-BOLT"]["allocated_supply"],
        "to_make": items["BUY-BOLT"]["to_make"],
    } == {
        "planning_available": 0.0,
        "system_demand": 14.0,  # Four for orders and ten for minimum stock.
        "allocated_supply": 4.0,
        "to_make": 10.0,
    }
    assert {
        "planning_available": items["BUY-PANEL"]["avail"],
        "system_demand": items["BUY-PANEL"]["system_demand"],
        "allocated_supply": items["BUY-PANEL"]["allocated_supply"],
        "to_make": items["BUY-PANEL"]["to_make"],
    } == {
        "planning_available": 0.0,
        "system_demand": 5.0,  # Four for orders and one for minimum stock.
        "allocated_supply": 2.0,
        "to_make": 3.0,
    }


def test_inventory_filter_values_apply_canonical_availability(planning_handler: IPCHandler):
    values = _rpc(
        planning_handler,
        "get_filter_values",
        {
            "column": "locate",
            "search": "BUY-",
            "column_filters": {"avail": {"type": "numeric", "max": 0}},
        },
    )

    assert values == ["BIN-BOLT", "PAINT"]


def test_inventory_capture_keeps_held_blanket_release_visible(planning_handler: IPCHandler):
    cursor = planning_handler.db.conn.execute(
        """INSERT INTO blanket_pos
           (po_number, supplier, part_number, total_qty, released_qty, status)
           VALUES (?, ?, ?, ?, ?, ?)""",
        ("BPO-PANEL", "SANITIZED", "BUY-PANEL", 10.0, 2.0, "active"),
    )
    planning_handler.db.conn.execute(
        """INSERT INTO purchase_orders
           (po_number, source_line_id, supplier, part_number, qty_ordered, qty_received,
            expected_date, status, synced_from_pcmrp, blanket_po_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            "BPO-PANEL-R1",
            "0001",
            "SANITIZED",
            "BUY-PANEL",
            2.0,
            0.0,
            "2026-09-15",
            "held",
            0,
            cursor.lastrowid,
        ),
    )
    planning_handler.db.conn.commit()

    result = _rpc(
        planning_handler,
        "get_inventory_part_planning",
        {"part_number": "BUY-PANEL"},
    )
    held_release = next(
        row for row in result["evidence"]["supply"] if row["supply_id"] == "pcmrp-po-line:BPO-PANEL-R1:0001"
    )

    assert result["open_purchase_supply"] == 2.0
    assert held_release["open_commitment"] is True
    assert held_release["eligible"] is False
    assert "purchase_supply_hold" in held_release["reason_codes"]


def test_inventory_ipc_counts_undated_purchase_and_retains_delivery_warning(planning_handler: IPCHandler):
    planning_handler.db.conn.execute(
        """INSERT INTO purchase_orders
           (po_number, source_line_id, supplier, part_number, qty_ordered, qty_received, status, synced_from_pcmrp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        ("PO-UNDATED", "0001", "SANITIZED", "BUY-PANEL", 3, 1, "submitted", 1),
    )
    planning_handler.db.conn.commit()
    result = _rpc(planning_handler, "get_inventory_part_planning", {"part_number": "BUY-PANEL"})
    assert result["net_needed"] == 1
    assert result["allocated_purchase_supply"] == 2
    source = next(row for row in result["evidence"]["supply"] if row["kind"] == "purchase_line")
    assert source["eligible"] is True
    assert source["reason_codes"] == []
    assert "purchase_delivery_date_missing" in source["timing_warnings"][0]["reason_codes"]


def test_inventory_detail_uses_canonical_plan_and_retains_evidence(
    planning_handler: IPCHandler,
):
    local_changes_before = planning_handler.db.conn.total_changes
    snapshot_changes_before = planning_handler.snapshot.conn.total_changes

    result = _rpc(
        planning_handler,
        "get_inventory_part_planning",
        {"part_number": "BUY-PANEL"},
    )
    assert planning_handler.db.conn.total_changes == local_changes_before
    assert planning_handler.snapshot.conn.total_changes == snapshot_changes_before
    assert result["mode"] == "canonical"
    assert result["authoritative_path"] == "canonical"
    assert result["writes_permitted"] is False
    assert result["snapshot_id"].startswith("planning:")
    assert result["policy_version"] == "stores-paint-v1"
    assert result["freshness"]["is_stale"] is False
    assert result["freshness"]["offline"] is False
    assert {
        "on_hand": result["on_hand"],
        "raw_on_order": result["on_order"],
        "open_purchase_supply": result["open_purchase_supply"],
        "system_demand": result["system_demand"],
        "allocated_supply": result["allocated_supply"],
        "effective_available": result["effective_available"],
        "net_needed": result["net_needed"],
    } == {
        "on_hand": 2.0,
        "raw_on_order": 1.0,
        "open_purchase_supply": 0.0,
        "system_demand": 5.0,
        "allocated_supply": 2.0,
        "effective_available": 0.0,
        "net_needed": 3.0,
    }
    assert "comparison" not in result
    assert any(
        row["supply_id"] == "supply:area:BUY-PANEL:AREA3" and row["eligible"] is False
        for row in result["evidence"]["supply"]
    )


def test_book_builder_preview_uses_canonical_purchase_supply_reconciliation(
    planning_handler: IPCHandler,
):
    local_changes_before = planning_handler.db.conn.total_changes

    result = _rpc(planning_handler, "explode_bom", {"aerials": ["UTLN3000"]})

    assert planning_handler.db.conn.total_changes == local_changes_before
    assert len(result) == 1
    assert len(result[0]) == 1
    assert {
        "part_number": result[0][0]["part_number"],
        "qty_required": result[0][0]["qty_required"],
        "on_hand": result[0][0]["on_hand"],
        "on_order": result[0][0]["on_order"],
        "planning_available": result[0][0]["effective_available"],
        "to_make": result[0][0]["net_needed"],
        "children": result[0][0]["children"],
    } == {
        "part_number": "ASSY-SINGLE",
        "qty_required": 2.0,
        "on_hand": 0.0,
        "on_order": 1.0,
        "planning_available": 0.0,
        "to_make": 2.0,
        "children": [],
    }


def test_book_builder_preview_uses_canonical_allocation_and_cascaded_demand(
    planning_handler: IPCHandler,
):
    result = _rpc(planning_handler, "explode_bom", {"aerials": ["UTLN1000"]})
    frame = _node_by_part(result[0], "ASSY-FRAME")
    bolt = _node_by_part(result[0], "BUY-BOLT")
    panel = _node_by_part(result[0], "BUY-PANEL")

    assert {
        "qty_required": frame["qty_required"],
        "total_on_hand": frame["on_hand"],
        "competing_demand": frame["system_demand"],
        "planning_available": frame["effective_available"],
        "to_make": frame["net_needed"],
    } == {
        "qty_required": 3.0,
        "total_on_hand": 2.0,
        "competing_demand": 0.0,
        "planning_available": 2.0,
        "to_make": 1.0,
    }
    assert {
        "qty_required": bolt["qty_required"],
        "total_on_hand": bolt["on_hand"],
        "on_order": bolt["on_order"],
        "planning_available": bolt["effective_available"],
        "net_needed": bolt["net_needed"],
    } == {
        "qty_required": 2.0,
        "total_on_hand": 4.0,
        "on_order": 2.0,
        "planning_available": 0.0,
        "net_needed": 2.0,
    }
    assert {
        "qty_required": panel["qty_required"],
        "total_on_hand": panel["on_hand"],
        "on_order": panel["on_order"],
        "planning_available": panel["effective_available"],
        "net_needed": panel["net_needed"],
    } == {
        "qty_required": 4.0,
        "total_on_hand": 2.0,
        "on_order": 1.0,
        "planning_available": 1.0,
        "net_needed": 3.0,
    }


def test_book_builder_preserves_qty_per_but_clears_demand_below_satisfied_parent(
    planning_handler: IPCHandler,
):
    planning_handler.snapshot.conn.execute("UPDATE partmast SET onhand = 3, area2qty = 0 WHERE partno = 'ASSY-FRAME'")
    planning_handler.snapshot.conn.commit()

    result = _rpc(planning_handler, "explode_bom", {"aerials": ["UTLN1000"]})
    frame = _node_by_part(result[0], "ASSY-FRAME")
    bolt = _node_by_part(result[0], "BUY-BOLT")

    assert frame["qty_required"] == 3.0
    assert frame["net_needed"] == 0.0
    assert bolt["qty_required"] == 0.0
    assert bolt["qty_per"] == 2.0
    assert bolt["system_demand"] == 0.0
    assert bolt["effective_available"] == 0.0
    assert bolt["net_needed"] == 0.0


def test_book_builder_sales_order_scope_preserves_one_unit_book_quantity(
    planning_handler: IPCHandler,
):
    planning_handler.snapshot.conn.execute("UPDATE sales SET qtyord = 2, qtyfill = 0 WHERE sono = 'S3000'")
    planning_handler.snapshot.conn.commit()

    result = _rpc(planning_handler, "explode_bom", {"sales_order": ["S3000"]})

    assert len(result) == 1
    assert result[0][0]["part_number"] == "ASSY-SINGLE"
    assert result[0][0]["qty_required"] == 2.0


def test_book_builder_generated_document_uses_canonical_to_make(
    planning_handler: IPCHandler,
    tmp_path: Path,
):
    from pypdf import PdfReader

    result = _rpc(
        planning_handler,
        "deliver_production_book",
        {
            "aerials": ["UTLN3000"],
            "output_path": str(tmp_path),
            "sections": {
                "cover": False,
                "checklist": False,
                "top_level_bom": True,
                "expanded_boms": False,
                "shipout": False,
                "shortage": False,
                "bom_comments": False,
                "work_orders": {},
                "shipout_types": {},
            },
        },
    )

    assert result["planning"] == {
        "mode": "canonical",
        "authoritative_path": "canonical",
        "writes_permitted": False,
        "snapshot_id": result["planning"]["snapshot_id"],
        "as_of_date": result["planning"]["as_of_date"],
        "policy_version": "stores-paint-v1",
        "freshness": {
            "last_load": result["planning"]["freshness"]["last_load"],
            "is_stale": False,
            "offline": False,
        },
    }
    reader = PdfReader(result["output_path"])
    text = "\n".join(page.extract_text() or "" for page in reader.pages)
    assert "ASSY-SINGLE" in text
    assert "SINGLE LEVEL ASSEMBLY" in text
    assert "2\n2\nMAKE" in text
    assert reader.metadata.subject is not None
    assert "Planning snapshot: planning:" in reader.metadata.subject
    assert "Policy: stores-paint-v1" in reader.metadata.subject


def test_book_builder_print_spools_canonical_document(
    planning_handler: IPCHandler,
    tmp_path: Path,
):
    from pypdf import PdfReader
    from reportlab.pdfgen import canvas

    drawings_path = tmp_path / "drawings"
    drawings_path.mkdir()
    drawing_path = drawings_path / "ASSY-SINGLE.pdf"
    drawing = canvas.Canvas(str(drawing_path))
    drawing.drawString(72, 720, "DRAWING ASSY-SINGLE")
    drawing.save()
    planning_handler.db.set_config("drawings_path", str(drawings_path))

    with (
        patch.object(planning_handler, "_ensure_job_worker"),
        patch("book_builder.printer.print_document") as print_document,
    ):
        result = _rpc(
            planning_handler,
            "deliver_production_book",
            {
                "idempotency_key": "planning-book-print",
                "delivery_mode": "print",
                "aerials": ["UTLN3000"],
                "output_path": str(tmp_path),
                "printer_name": "SANITIZED TEST QUEUE",
                "sections": {
                    "cover": False,
                    "checklist": False,
                    "top_level_bom": True,
                    "expanded_boms": False,
                    "shipout": False,
                    "shortage": False,
                    "bom_comments": False,
                    "work_orders": {"ASSEMBLY": True},
                    "shipout_types": {},
                },
            },
        )

    assert result["jobs_sent"] == 2
    assert result["stapled_groups"] == 1
    assert result["planning"]["authoritative_path"] == "canonical"
    assert result["planning"]["policy_version"] == "stores-paint-v1"
    spooled_jobs = []
    for job in result["print_jobs"]:
        reader = PdfReader(job["data"]["pdf_path"])
        spooled_jobs.append(
            {
                "page_texts": [page.extract_text() or "" for page in reader.pages],
                "subject": reader.metadata.subject,
                "staple_position": job["data"]["staple_position"],
            }
        )
    assert len(spooled_jobs) == 2
    print_document.assert_not_called()
    assert all(
        job["subject"] is not None
        and "Planning snapshot: planning:" in job["subject"]
        and "Policy: stores-paint-v1" in job["subject"]
        for job in spooled_jobs
    )

    loose_job = next(job for job in spooled_jobs if job["staple_position"] == "None")
    stapled_job = next(job for job in spooled_jobs if job["staple_position"] == "StapleTopLeft")
    assert "ASSY-SINGLE" in "\n".join(loose_job["page_texts"])
    assert "2\n2\nMAKE" in "\n".join(loose_job["page_texts"])
    assert "ASSY-SINGLE" in stapled_job["page_texts"][0]
    assert "DRAWING ASSY-SINGLE" in stapled_job["page_texts"][-1]


def test_book_builder_print_planning_failure_stops_before_spooling(
    planning_handler: IPCHandler,
    tmp_path: Path,
):
    planning_handler.snapshot.conn.execute(
        "UPDATE bom SET qtyper = 'NOT-A-QUANTITY' WHERE bomno = 'UTLN1000' AND partno = 'ASSY-FRAME'"
    )
    planning_handler.snapshot.conn.commit()
    request = json.dumps(
        {
            "id": 16,
            "method": "deliver_production_book",
            "params": {
                "idempotency_key": "planning-book-failure",
                "delivery_mode": "print",
                "aerials": ["UTLN1000"],
                "output_path": str(tmp_path),
                "printer_name": "SANITIZED TEST QUEUE",
            },
        }
    )

    with patch("book_builder.printer.print_document") as print_document:
        response = json.loads(process_line(planning_handler, request))

    assert response["result"]["status"] == "failed"
    assert response["result"]["message"] == (
        "Canonical Production Planning unavailable for Book Builder: "
        "could not convert string to float: 'NOT-A-QUANTITY'"
    )
    assert response["result"]["print_jobs"] == []
    print_document.assert_not_called()


def test_production_orders_preserves_shared_allocation_and_to_make(planning_handler: IPCHandler):
    # Repeated aerial selection takes real remaining units from the earliest line.
    planning_handler.snapshot.conn.execute("UPDATE sales SET qtyord = 2 WHERE sono = 'S1000'")
    planning_handler.snapshot.conn.commit()
    local_changes_before = planning_handler.db.conn.total_changes
    snapshot_changes_before = planning_handler.snapshot.conn.total_changes

    result = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN1000", "UTLN1000"], "filter_status": "all"},
    )

    assert planning_handler.db.conn.total_changes == local_changes_before
    assert planning_handler.snapshot.conn.total_changes == snapshot_changes_before
    assert result["aerial_count"] == 2
    assert [item["part_number"] for item in result["items"]] == ["ASSY-FRAME", "UTLN1000"]
    assert result["items"][1]["qty_required"] == result["items"][1]["net_needed"] == 2
    assert {
        "part_number": result["items"][0]["part_number"],
        "qty_required": result["items"][0]["qty_required"],
        "total_on_hand": result["items"][0]["on_hand"],
        "to_make": result["items"][0]["net_needed"],
    } == {
        "part_number": "ASSY-FRAME",
        "qty_required": 6.0,
        "total_on_hand": 2.0,
        "to_make": 4.0,
    }
    assert result["items"][0]["description"] == "WELDED FRAME"
    assert result["items"][0]["ticket_type"] == "WELD"
    assert result["planning"] == {
        "mode": "canonical",
        "authoritative_path": "canonical",
        "writes_permitted": False,
        "snapshot_id": result["planning"]["snapshot_id"],
        "as_of_date": result["planning"]["as_of_date"],
        "policy_version": "stores-paint-v1",
        "freshness": {
            "last_load": result["planning"]["freshness"]["last_load"],
            "is_stale": False,
            "offline": False,
        },
    }
    assert result["planning"]["snapshot_id"].startswith("planning:")


def test_production_orders_applies_canonical_purchase_reconciliation_correction(
    planning_handler: IPCHandler,
):
    result = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN3000"], "filter_status": "all"},
    )

    assert result["items"] == [
        {
            "part_number": "ASSY-SINGLE",
            "description": "SINGLE LEVEL ASSEMBLY",
            "ticket_type": "ASSEMBLY",
            "qty_required": 2.0,
            "on_hand": 0.0,
            "net_needed": 2.0,
            "lead_days": 3,
            "lead_source": "pcmrp",
        },
        {
            "part_number": "UTLN3000",
            "description": "BASELINE SINGLE LEVEL UNIT",
            "ticket_type": "ASSEMBLY",
            "qty_required": 1.0,
            "on_hand": 0.0,
            "net_needed": 1.0,
            "lead_days": 5,
            "lead_source": "pcmrp",
        },
    ]
    assert "comparison" not in result["planning"]


def test_production_orders_refreshes_cached_capture_after_supply_changes(
    planning_handler: IPCHandler,
    monkeypatch: pytest.MonkeyPatch,
):
    import pcmrp.production_planning as production_planning

    # Keep the dated supply eligible; this test exercises cache invalidation,
    # not the passage of wall-clock time beyond the fixture's demand dates.
    monkeypatch.setattr(production_planning, "planning_as_of_date", lambda: "2026-09-04")
    before = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN3000"], "filter_status": "all"},
    )
    planning_handler.db.conn.executemany(
        """INSERT INTO purchase_orders
           (po_number, source_line_id, supplier, part_number, qty_ordered, qty_received,
            expected_date, status, synced_from_pcmrp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        [
            (
                "PO-SINGLE",
                "0001",
                "SANITIZED",
                "ASSY-SINGLE",
                1.0,
                0.0,
                "2026-09-15",
                "submitted",
                1,
            )
        ],
    )

    planning_handler.db.conn.commit()  # Operations capture committed Companion inputs.

    after = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN3000"], "filter_status": "all"},
    )

    assert before["items"][0]["net_needed"] == 2.0
    assert after["items"][0]["net_needed"] == 1.0
    assert before["planning"]["snapshot_id"] != after["planning"]["snapshot_id"]
    cached_snapshot_ids = {cache_key[0] for cache_key in planning_handler._production_order_plan_cache}
    assert before["planning"]["snapshot_id"] in cached_snapshot_ids
    assert after["planning"]["snapshot_id"] in cached_snapshot_ids


def test_production_orders_refreshes_cached_capture_when_business_date_changes(
    planning_handler: IPCHandler,
    monkeypatch: pytest.MonkeyPatch,
):
    import pcmrp.production_planning as production_planning

    monkeypatch.setattr(production_planning, "planning_as_of_date", lambda: "2026-09-04")
    before = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN3000"], "filter_status": "all"},
    )

    monkeypatch.setattr(production_planning, "planning_as_of_date", lambda: "2026-09-05")
    after = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN3000"], "filter_status": "all"},
    )

    assert before["planning"]["as_of_date"] == "2026-09-04"
    assert after["planning"]["as_of_date"] == "2026-09-05"
    assert before["planning"]["snapshot_id"] != after["planning"]["snapshot_id"]


def test_production_orders_preserves_sales_order_demand_identity_quantity_and_date(
    planning_handler: IPCHandler,
):
    planning_handler.snapshot.conn.execute(
        """INSERT INTO sales
           (sono, partno, dession, custcorp, custpo, qtyord, qtyfill, acctno,
            datereq, dateship, serial, complete, orderdate)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            "S3001",
            "UTLN3000",
            "SECOND SAME-MODEL ORDER",
            "SANITIZED CUSTOMER",
            "PO-3001",
            2.0,
            0.0,
            "SANITIZED",
            "2026-11-15",
            "",
            "BASE-3001",
            "",
            "2026-09-02",
        ),
    )
    planning_handler.snapshot.conn.commit()
    planning_handler.db.conn.executemany(
        """INSERT INTO purchase_orders
           (po_number, source_line_id, supplier, part_number, qty_ordered, qty_received,
            expected_date, status, synced_from_pcmrp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        [
            (
                "PO-DATED-SINGLE",
                "0001",
                "SANITIZED",
                "ASSY-SINGLE",
                2.0,
                0.0,
                "2026-11-01",
                "submitted",
                1,
            )
        ],
    )

    planning_handler.db.conn.commit()  # Operations capture committed Companion inputs.

    result = _rpc(
        planning_handler,
        "get_production_orders_data",
        {
            "sales_order": ["S3000", "S3001"],
            "filter_status": "all",
        },
    )

    assert result["aerial_count"] == 1
    assert result["items"][0]["part_number"] == "ASSY-SINGLE"
    assert result["items"][0]["qty_required"] == 6.0
    assert result["items"][0]["net_needed"] == 4.0
    assert "comparison" not in result["planning"]


def test_production_orders_preserves_bom_order_and_filters_canonical_rows(
    planning_handler: IPCHandler,
):
    all_rows = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN1000", "UTLN3000"], "filter_status": "all"},
    )
    assembly_only = _rpc(
        planning_handler,
        "get_production_orders_data",
        {
            "aerials": ["UTLN1000", "UTLN3000"],
            "filter_status": "needs_only",
            "part_types": ["ASSEMBLY"],
        },
    )

    assert [item["part_number"] for item in all_rows["items"]] == [
        "ASSY-FRAME",
        "UTLN1000",
        "ASSY-SINGLE",
        "UTLN3000",
    ]
    assert [item["ticket_type"] for item in all_rows["items"]] == ["WELD", "ASSEMBLY", "ASSEMBLY", "ASSEMBLY"]
    assert [item["part_number"] for item in assembly_only["items"]] == ["UTLN1000", "ASSY-SINGLE", "UTLN3000"]


def test_production_orders_classification_uses_child_location_overrides(
    planning_handler: IPCHandler,
):
    planning_handler.snapshot.conn.execute(
        "UPDATE partmast SET descript = 'FRAME', parttype = '', raw_parttype = '' WHERE partno = 'ASSY-FRAME'"
    )
    planning_handler.snapshot.conn.commit()
    planning_handler.db.set_override("BUY-BOLT", locate="STLRK")

    result = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN1000"], "filter_status": "all"},
    )

    assert result["items"][0]["part_number"] == "ASSY-FRAME"
    assert result["items"][0]["ticket_type"] == "FAB"


def test_production_orders_pdf_uses_canonical_rows(
    planning_handler: IPCHandler,
    tmp_path: Path,
):
    from pypdf import PdfReader

    result = _rpc(
        planning_handler,
        "generate_make_report",
        {
            "aerials": ["UTLN3000"],
            "output_path": str(tmp_path),
            "filter_needs_only": False,
        },
    )
    reader = PdfReader(result["output_path"])
    text = "\n".join(page.extract_text() or "" for page in reader.pages)

    assert "ASSY-SINGLE\nSINGLE LEVEL ASSEMBLY\nASSEMBLY\n2\n0\n2" in text
    assert "Planning snapshot:" not in text
    assert reader.metadata.subject is not None
    assert "Planning snapshot: planning:" in reader.metadata.subject
    assert "As of:" in reader.metadata.subject
    assert "Policy: stores-paint-v1" in reader.metadata.subject


@pytest.mark.parametrize("type_name", ["SUB_ASSEMBLY", "SUB ASSEMBLY"])
@pytest.mark.parametrize("enabled", [False, True])
def test_production_orders_table_and_pdf_share_sub_assembly_visibility(
    planning_handler: IPCHandler,
    enabled: bool,
    type_name: str,
    tmp_path: Path,
):
    from pypdf import PdfReader

    planning_handler.snapshot.conn.execute(
        "UPDATE partmast SET locate = '', parttype = ?, raw_parttype = ? WHERE partno = 'ASSY-SINGLE'",
        (type_name, type_name),
    )
    planning_handler.snapshot.conn.commit()
    planning_handler.db.update_part_type("SUB ASSEMBLY", show_in_production_orders=enabled)

    table = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN3000"], "filter_status": "all"},
    )
    report = _rpc(
        planning_handler,
        "generate_make_report",
        {"aerials": ["UTLN3000"], "output_path": str(tmp_path)},
    )
    text = "\n".join(page.extract_text() or "" for page in PdfReader(report["output_path"]).pages)

    assert [row["part_number"] for row in table["items"]] == (["ASSY-SINGLE", "UTLN3000"] if enabled else ["UTLN3000"])
    assert ("ASSY-SINGLE\nSINGLE LEVEL ASSEMBLY\nSUB ASSEMBLY\n2\n0\n2" in text) is enabled


def test_stale_snapshot_is_explicit_while_read_only_planning_remains_available(planning_handler: IPCHandler):
    planning_handler.snapshot.conn.execute(
        "INSERT OR REPLACE INTO snapshot_meta (key, value) VALUES ('last_full_load', '2000-01-01T00:00:00')"
    )
    planning_handler.snapshot.conn.commit()

    status = _rpc(planning_handler, "get_snapshot_status")
    planning_result = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN1000"], "filter_status": "all"},
    )
    inventory_result = _rpc(
        planning_handler,
        "get_inventory_part_planning",
        {"part_number": "BUY-PANEL"},
    )

    assert status == {
        "last_load": "2000-01-01T00:00:00",
        "is_stale": True,
        "record_counts": {"partmast": 7, "bom": 5, "sales": 3},
        "offline": False,
        "publication_state": "published",
        "observation_status": "applied",
    }
    assert planning_result["items"][0]["net_needed"] == 1.0
    assert planning_result["planning"]["freshness"] == {
        "last_load": "2000-01-01T00:00:00",
        "is_stale": True,
        "offline": False,
    }
    assert planning_result["planning"]["authoritative_path"] == "canonical"
    assert inventory_result["freshness"] == {
        "last_load": "2000-01-01T00:00:00",
        "is_stale": True,
        "offline": False,
    }
    assert inventory_result["authoritative_path"] == "canonical"


@pytest.mark.parametrize(
    "method",
    ["explode_bom", "get_production_orders_data"],
)
def test_planning_failure_is_an_explicit_json_rpc_error(planning_handler: IPCHandler, method: str):
    planning_handler.snapshot.conn.execute(
        "UPDATE bom SET qtyper = 'NOT-A-QUANTITY' WHERE bomno = 'UTLN1000' AND partno = 'ASSY-FRAME'"
    )
    planning_handler.snapshot.conn.commit()
    request = json.dumps({"id": 16, "method": method, "params": {"aerials": ["UTLN1000"]}})

    response = json.loads(process_line(planning_handler, request))

    assert response["id"] == 16
    assert response["error"]["code"] == -1
    if method == "get_production_orders_data":
        assert response["error"]["message"] == (
            "Internal error: Canonical Production Planning unavailable for Production Orders: "
            "could not convert string to float: 'NOT-A-QUANTITY'"
        )
    else:
        assert response["error"]["message"] == (
            "Internal error: Canonical Production Planning unavailable for Book Builder: "
            "could not convert string to float: 'NOT-A-QUANTITY'"
        )
    assert "result" not in response


def test_sanitized_planning_fixture_meets_preservation_runtime_ceilings(planning_handler: IPCHandler):
    p95 = {
        "inventory_lookup_ms": _p95_ms(
            planning_handler,
            "query_inventory",
            {"search": "BUY-", "sort_field": "partno"},
        ),
        "book_builder_bom_preview_ms": _p95_ms(
            planning_handler,
            "explode_bom",
            {"aerials": ["UTLN1000"]},
        ),
        "production_orders_ms": _p95_ms(
            planning_handler,
            "get_production_orders_data",
            {"aerials": ["UTLN1000", "UTLN3000"], "filter_status": "all"},
        ),
    }

    rounded_p95 = {name: round(duration_ms, 3) for name, duration_ms in p95.items()}
    print("PLANNING_BASELINE_P95=" + json.dumps(rounded_p95, sort_keys=True))

    assert p95["inventory_lookup_ms"] <= 250, p95
    assert p95["book_builder_bom_preview_ms"] <= 3_000, p95
    assert p95["production_orders_ms"] <= 1_000, p95


def test_migrated_production_core_does_not_execute_legacy_planning(
    planning_handler: IPCHandler,
    monkeypatch: pytest.MonkeyPatch,
):
    inventory = _rpc(
        planning_handler,
        "get_inventory_part_planning",
        {"part_number": "BUY-PANEL"},
    )
    orders = _rpc(
        planning_handler,
        "get_production_orders_data",
        {"aerials": ["UTLN3000"], "filter_status": "all"},
    )
    book = _rpc(planning_handler, "explode_bom", {"aerials": ["UTLN3000"]})

    assert inventory["authoritative_path"] == "canonical"
    assert orders["planning"]["authoritative_path"] == "canonical"
    assert book[0][0]["part_number"] == "ASSY-SINGLE"


@pytest.mark.parametrize(
    "method",
    ["get_part_demand", "get_system_demand", "trace_production_planning"],
)
def test_superseded_planning_compatibility_methods_are_removed(
    planning_handler: IPCHandler,
    method: str,
):
    request = json.dumps({"id": 26, "method": method, "params": {}})
    response = json.loads(process_line(planning_handler, request))

    assert response["error"]["code"] == -32601


def test_open_order_search_keeps_all_lines_for_customer_part_and_order_matches():
    from book_builder.production_selections import ProductionSelections

    class Reader:
        def get_open_sales_orders(self):
            return [
                {"SONO": "S01", "CUSTCORP": "Lift Co", "PARTNO": "UTLN1", "DESSION": "Aerial"},
                {"SONO": "S01", "CUSTCORP": "Lift Co", "PARTNO": "KIT2", "DESSION": "Install hardware"},
                {"SONO": "S02", "CUSTCORP": "Trucks", "PARTNO": "UTLN3", "DESSION": "Boom"},
            ]

    selections = ProductionSelections(Reader(), None)
    for query in ("s01", "lift", "kit2", "hardWARE"):
        result = selections.search_open_order_lines(query, offset=0, limit=1)
        assert result["total"] == 2
        assert result["items"][0]["part_number"] == "UTLN1"
        assert (
            selections.search_open_order_lines(query, offset=1, limit=1)["items"][0]["description"]
            == "Install hardware"
        )


def test_mixed_order_ignores_an_unmatched_charge_while_preserving_its_inventory_line(planning_handler):
    from book_builder.production_selections import ProductionSelections

    planning_handler.snapshot.conn.execute(
        "INSERT INTO sales (sono, partno, qtyord, qtyfill, complete) VALUES ('S1000', 'FREIGHT-NOTE', 1, 0, '')"
    )
    planning_handler.snapshot.conn.commit()
    selections = ProductionSelections(planning_handler.snap_reader, None)
    units = selections.sales_order_units(["S1000"])
    assert [unit["part_number"] for unit in units] == ["UTLN1000"]
    snapshot, trees = planning_handler._plan_book_unit_trees(units)
    assert len(snapshot["selections"]) == len(trees) == 1
    assert trees[0]


def test_planning_and_book_use_native_bom_effective_dates_on_the_captured_business_day(planning_handler, monkeypatch):
    from datetime import date

    from pcmrp import production_planning

    day = date(2026, 11, 18)
    monkeypatch.setattr(production_planning, "planning_as_of_date", lambda: day.isoformat())
    reader = planning_handler.reader
    bom = reader._tables["BOM"]
    original = next(line for line in bom if line["BOMNO"] == "UTLN3000")
    bom[:] = [line for line in bom if line["BOMNO"] != "UTLN3000"]
    for number, start, end in (
        ("01", None, date(2026, 11, 17)),
        ("02", day, day),
        ("03", date(2026, 11, 19), None),
    ):
        bom.append({**original, "ITEMNO": number, "SDATE": start, "EDATE": end})
    planning_handler.handle_request("refresh_data", {})
    plan, trees = planning_handler._plan_book_unit_trees([{"part_number": "UTLN3000"}])
    assert [row["item_number"] for row in plan["selections"][0]["nodes"]] == ["02"]
    assert [node.item_number for node in trees[0]] == ["02"]
    assert trees[0][0].qty_required == original["QTYPER"] == 2
