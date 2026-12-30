"""Retired feature history cannot control the five current Production Core workflows."""

import pytest

from tests.test_production_planning_baseline import planning_handler  # noqa: F401


@pytest.mark.parametrize("status", ["completed", "cancelled", "invoiced"])
def test_live_sales_orders_ignore_retired_schedule_status(planning_handler, status):  # noqa: F811
    handler = planning_handler
    handler.db.conn.execute(
        "INSERT INTO schedule_orders (aerial_id, sales_order, status, model) VALUES (?, ?, ?, ?)",
        ("UTLN1000", "S1000", status, "UTLN"),
    )
    handler.db.conn.commit()
    before = handler.db.conn.total_changes
    assert any(row["sales_order"] == "S1000" for row in handler.handle_get_so_selector_data({})["orders"])
    assert handler.handle_explode_bom({"sales_order": ["S1000"]})
    assert handler.handle_get_production_orders_data({"sales_order": ["S1000"]})["items"]
    assert handler.db.conn.total_changes == before
    assert handler.db.conn.execute("SELECT status FROM schedule_orders").fetchone()[0] == status


def test_refresh_stock_ignores_legacy_inventory_adjustments(planning_handler):  # noqa: F811
    handler = planning_handler
    handler.db.conn.execute(
        "INSERT INTO inventory_state (part_number, stores_qty, paint_qty, on_order_qty) VALUES ('BUY-BOLT', 999, 998, 997)"
    )
    handler.db.conn.commit()
    for row in handler.reader._tables["PARTMAST"]:
        if row["PARTNO"] == "BUY-BOLT":
            row["ONHAND"] = 7
            row["AREA2QTY"] = 2
            row["ONORDER"] = 1
    assert handler.handle_refresh_data({})["offline"] is False
    result = handler.handle_query_inventory({"search": "BUY-BOLT"})["items"][0]
    assert (result["onhand"], result["area2qty"], result["onorder"]) == (7, 2, 1)
    assert handler.snap_reader.get_part("BUY-BOLT")["ONHAND"] == 7
    assert handler.snap_reader.get_parts_batch(["BUY-BOLT"])["BUY-BOLT"]["ONHAND"] == 7
    assert handler.handle_get_inventory_part_planning({"part_number": "BUY-BOLT"})["on_hand"] == 9
    assert (
        handler.db.conn.execute("SELECT stores_qty FROM inventory_state WHERE part_number='BUY-BOLT'").fetchone()[0]
        == 999
    )


def test_selector_and_book_units_classify_the_same_parts(planning_handler):  # noqa: F811
    handler = planning_handler
    handler.snapshot.conn.executemany(
        "INSERT INTO sales (sono, partno, qtyord, qtyfill) VALUES (?, ?, 1, 0)",
        [("S1000", "KIT-1"), ("S1000", "Z-PART")],
    )
    handler.snapshot.conn.executemany(
        "INSERT INTO partmast (partno, part_assy) VALUES (?, ?)", [("KIT-1", "A"), ("Z-PART", "P")]
    )
    handler.snapshot.conn.commit()
    order = next(o for o in handler.handle_get_so_selector_data({})["orders"] if o["sales_order"] == "S1000")
    assert order["order_type"] == "A+K"
    labels = {i["partno"]: i["type"] for i in order["line_items"]}
    assert labels["KIT-1"] == "kit"
    assert labels["Z-PART"] == "part"
    units = {u["part_number"]: u["unit_type"] for u in handler._resolve_book_units({"sales_order": ["S1000"]})}
    assert units["KIT-1"] == "kit"
    assert units["Z-PART"] == "part_order"


def test_print_history_checks_saved_artifact_existence(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    artifact = tmp_path / "saved-book.pdf"
    assert handler.handle_request("file_exists", {"path": str(artifact)}) is False
    artifact.write_bytes(b"%PDF-fixture")
    assert handler.handle_request("file_exists", {"path": str(artifact)}) is True
    assert handler.handle_request("file_exists", {"path": str(tmp_path)}) is False


def test_workstation_paths_remain_local_with_a_shared_backend(planning_handler, tmp_path):  # noqa: F811
    from unittest.mock import MagicMock

    handler = planning_handler
    local = handler.db
    shared = MagicMock()
    shared.get_config.return_value = "/wrong-shared-path"
    dataset = tmp_path / "source"
    dataset.mkdir()
    local.set_config("pcmrp_path", str(dataset))
    local.set_config("output_path", str(tmp_path / "documents"))
    handler.db = shared
    handler.reader = None
    try:
        assert handler._resolve_output_dir({}) == str(tmp_path / "documents")
        assert handler._resolve_output_dir({"output_path": str(tmp_path / "explicit")}) == str(tmp_path / "explicit")
        handler._require_reader()
        assert handler.reader.pcmrp_path == dataset
        shared.get_config.assert_not_called()
    finally:
        handler.db = local
