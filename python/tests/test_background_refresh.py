"""Refresh must leave the dispatcher available and publish only completed data."""

import sqlite3
import threading
from unittest.mock import patch

import pytest

from book_builder.source_refresh import SourceRefresh
from tests.test_production_planning_baseline import planning_handler as planning_handler


@pytest.mark.parametrize("fails", [False, True])
def test_background_refresh_keeps_lookup_available_and_reports_its_outcome(planning_handler, fails):  # noqa: F811
    handler = planning_handler
    entered, release, returned = (threading.Event() for _ in range(3))
    load = handler.reader._load_table
    response = {}
    before = handler.snapshot.get_part("BUY-BOLT")["onhand"]
    handler.handle_query_inventory({"search": "BUY-BOLT"})
    captured = handler._capture_production_planning_snapshot()

    def blocked_read(name):
        rows = load(name)
        if name == "PARTMAST":
            for row in rows:
                if row["PARTNO"] == "BUY-BOLT":
                    row["ONHAND"] = 99
        elif name == "BOM":
            entered.set()
            assert release.wait(5)
            if fails:
                raise OSError("Synthetic source unavailable")
        return rows

    def start():
        response.update(handler.handle_refresh_data({"background": True}))
        returned.set()

    with patch.object(handler.reader, "_load_table", side_effect=blocked_read):
        requester = threading.Thread(target=start)
        requester.start()
        try:
            assert entered.wait(5)
            assert returned.wait(0.5), "Starting refresh must release the request dispatcher"
            assert handler.handle_request("ping", {}) == "pong"
            assert handler._capture_production_planning_snapshot() is captured
            assert handler.handle_query_inventory({"search": "BUY-BOLT"})["items"][0]["onhand"] == before
            pending = handler.handle_get_snapshot_status({"refresh_id": response["refresh_id"]})["refresh"]
            assert pending["running"] is True
            assert handler.handle_refresh_data({"background": True}) == response
        finally:
            release.set()
            requester.join(5)
            if hasattr(handler, "_pcmrp_snapshot"):
                handler._pcmrp_snapshot._source_refresh.close()
    final = handler.handle_get_snapshot_status({"refresh_id": response["refresh_id"]})["refresh"]
    assert final["running"] is False
    assert final["result"]["offline"] is fails
    assert handler.snapshot.get_part("BUY-BOLT")["onhand"] == (before if fails else 99)


def test_completed_auto_refresh_invalidates_the_ui_and_cached_drawings(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    handler.db.set_config("drawings_path", str(drawings))
    assert handler.handle_query_inventory({"search": "ASSY-FRAME"})["items"][0]["has_drawing"] is False
    (drawings / "ASSY-FRAME.pdf").write_bytes(b"synthetic drawing membership")
    with patch.object(handler, "_emit_stderr_event") as emit:
        handler._pcmrp_snapshot._auto_refresh_tick()
    assert handler.handle_query_inventory({"search": "ASSY-FRAME"})["items"][0]["has_drawing"] is True
    assert any(call.args[0] == "snapshot-updated" for call in emit.call_args_list)


def test_completed_result_survives_another_request():
    refresh = SourceRefresh(lambda: {"offline": False})
    try:
        first = refresh.start()["refresh_id"]
        refresh._thread.join(5)
        second = refresh.start()["refresh_id"]
        refresh._thread.join(5)
        assert first != second
        assert refresh.status(first)["result"] == {"offline": False}
        assert refresh.status(second)["result"] == {"offline": False}
    finally:
        refresh.close()


def test_refresh_between_planning_and_inventory_rows_keeps_one_generation(planning_handler, monkeypatch):  # noqa: F811
    handler = planning_handler
    before = handler.handle_query_inventory({"search": "BUY-BOLT"})
    plan = handler._production_planning.inventory
    load = handler.reader._load_table

    def changed_source(name):
        rows = load(name)
        if name == "PARTMAST":
            for row in rows:
                if row["PARTNO"] == "BUY-BOLT":
                    row["ONHAND"] = 0
        return rows

    def publish_after_planning():
        result = plan()
        handler.handle_refresh_data({})
        return result

    monkeypatch.setattr(handler.reader, "_load_table", changed_source)
    monkeypatch.setattr(handler._production_planning, "inventory", publish_after_planning)
    during = handler.handle_query_inventory({"search": "BUY-BOLT"})
    assert during == before
    monkeypatch.setattr(handler._production_planning, "inventory", plan)
    after = handler.handle_query_inventory({"search": "BUY-BOLT"})
    assert after["items"][0]["onhand"] == 0
    assert after["items"][0]["allocated_supply"] == 1
    assert after["items"][0]["to_make"] == 13  # Four ordered plus ten minimum, less one unit available.
    assert after["planning"]["snapshot_id"] != before["planning"]["snapshot_id"]


def test_refresh_after_book_capture_keeps_descriptive_bom_with_its_plan(planning_handler, monkeypatch):  # noqa: F811
    handler = planning_handler
    params = {"aerials": ["UTLN1000"]}
    before = handler.handle_explode_bom(params)
    capture = handler._capture_production_planning_snapshot
    load = handler.reader._load_table

    def changed_source(name):
        rows = load(name)
        if name == "BOM":
            for row in rows:
                row["QTYPER"] = 99
        return rows

    def publish_after_capture():
        result = capture()
        handler.handle_refresh_data({})
        return result

    monkeypatch.setattr(handler.reader, "_load_table", changed_source)
    monkeypatch.setattr(handler, "_capture_production_planning_snapshot", publish_after_capture)
    assert handler.handle_explode_bom(params) == before
    monkeypatch.setattr(handler, "_capture_production_planning_snapshot", capture)
    assert handler.handle_explode_bom(params) != before


def test_report_classification_keeps_the_captured_source(planning_handler, monkeypatch):  # noqa: F811
    from pypdf import PdfReader

    handler = planning_handler
    params = {"aerials": ["UTLN1000"]}

    def report_text():
        result = handler.handle_generate_make_report(params)
        return "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)

    before = report_text()
    capture = handler._capture_production_planning_snapshot

    def publish_after_capture():
        result = capture()
        with sqlite3.connect(handler.snapshot.db_path) as writer:
            writer.execute("DELETE FROM partmast WHERE partno = 'ASSY-FRAME'")
        return result

    handler._production_order_plan_cache.clear()
    monkeypatch.setattr(handler, "_capture_production_planning_snapshot", publish_after_capture)
    assert report_text() == before
    monkeypatch.setattr(handler, "_capture_production_planning_snapshot", capture)
    assert report_text() != before


def test_print_groups_and_appended_report_share_one_source(planning_handler):
    from pypdf import PdfReader

    handler = planning_handler
    params = {
        "aerials": ["UTLN1000"],
        "delivery_mode": "print",
        "sections": {"production_orders_report": True, "checklist": False},
    }
    documents = handler._get_production_documents()
    prepared = documents.prepare_production_book(params, "synthetic-shared-source")
    with sqlite3.connect(handler.snapshot.db_path) as writer:
        writer.execute("UPDATE bom SET qtyper = qtyper + 100")
    result = documents.render_prepared_book(
        prepared["resource"],
        {
            **params,
            "preparation_id": prepared["view"]["preparation_id"],
            "accepted_warning_ids": prepared["view"]["warning_ids"],
        },
    )
    report = next(group for group in result["print_jobs"] if group["section_names"] == ["production_orders_report"])
    subject = PdfReader(report["output_path"]).metadata.subject
    assert result["planning"]["snapshot_id"] in subject
    assert "policy" in subject.lower()


def test_production_orders_freshness_matches_pinned_rows(planning_handler, monkeypatch):  # noqa: F811
    handler = planning_handler
    params = {"aerials": ["UTLN1000"]}
    before = handler.handle_get_production_orders_data(params)
    plan = handler._plan_production_order_items

    def publish_after_plan(*args, **kwargs):
        result = plan(*args, **kwargs)
        with sqlite3.connect(handler.snapshot.db_path) as writer:
            writer.execute("UPDATE snapshot_meta SET value = '2000-01-01T00:00:00' WHERE key = 'last_full_load'")
        return result

    monkeypatch.setattr(handler, "_plan_production_order_items", publish_after_plan)
    assert handler.handle_get_production_orders_data(params) == before
