"""Inventory filtering must reuse calculations without retaining obsolete stock."""

from unittest.mock import patch

from book_builder.production_catalog import ProductionCatalog
from pcmrp.production_planning import plan_inventory
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


def test_filter_queries_reuse_one_plan_and_return_independent_rows(planning_handler):  # noqa: F811
    handler = planning_handler
    with patch("pcmrp.production_planning.plan_inventory", wraps=plan_inventory) as calculate:
        first = handler.handle_query_inventory({"search": "BUY*"})
        second = handler.handle_query_inventory({"search": "ASSY*"})
        assert calculate.call_count == 1
        first["items"][0]["onhand"] = -999
        again = handler.handle_query_inventory({"search": "BUY*"})
        assert again["items"][0]["onhand"] != -999
        assert first["planning"] == second["planning"] == again["planning"]
        handler.snapshot.conn.execute("UPDATE partmast SET onhand=onhand+10 WHERE partno='BUY-BOLT'")
        handler.snapshot.conn.commit()
        changed = handler.handle_query_inventory({"search": "BUY*"})
        assert calculate.call_count == 2
        assert changed["planning"]["snapshot_id"] != first["planning"]["snapshot_id"]


def test_retained_projection_matches_uncached_queries_and_invalidates(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    catalog = ProductionCatalog(
        snapshot=handler._pcmrp_snapshot,
        planning=handler._production_planning,
        db=handler.db,
        retain_inventory_rows=True,
    )
    uncached = ProductionCatalog(snapshot=handler._pcmrp_snapshot, planning=handler._production_planning, db=handler.db)
    queries = [
        {},
        {"search": "*bolt*", "sort_field": "to_make", "sort_dir": "desc"},
        {"type_filter": "PURCHASED", "limit": 1, "offset": 1},
        {"column_filters": {"to_make": {"type": "numeric", "min": 1}}},
        {"quick_filter": "in_stock"},
    ]
    for query in queries:
        result = catalog.query_inventory(query)
        assert result == uncached.query_inventory(query)
    before = catalog.query_inventory({})
    before["items"][0]["onhand"] = -999
    assert catalog.query_inventory({}) == uncached.query_inventory({})
    handler.db.set_override("BUY-BOLT", ticket_type="FAB")
    assert catalog.query_inventory({}) == uncached.query_inventory({})
    handler.snapshot.conn.execute("UPDATE partmast SET onhand=onhand+10 WHERE partno='BUY-BOLT'")
    handler.snapshot.conn.commit()
    assert catalog.query_inventory({}) == uncached.query_inventory({})
    assert catalog.filter_values({"column": "parttype"}) == uncached.filter_values({"column": "parttype"})
    drawings = tmp_path / "synthetic-drawings"
    drawings.mkdir()
    (drawings / "BUY-BOLT.pdf").write_bytes(b"synthetic file association only")
    handler.db.set_config("drawings_path", str(drawings))
    assert catalog.query_inventory({}) == uncached.query_inventory({})
    handler.db.set_config("drawings_path", "")
    assert all("has_drawing" not in row for row in catalog.query_inventory({})["items"])
