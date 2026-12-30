"""Part-only book selection keeps the earliest sales-line identity."""

from tests import test_production_planning_baseline as baseline

planning_handler = baseline.planning_handler


def test_book_part_selection_uses_earliest_open_order_not_first_schedule_row(planning_handler):
    handler = planning_handler
    handler.snapshot.conn.execute("UPDATE sales SET datereq = '2026-12-01' WHERE sono = 'S1000'")
    handler.snapshot.conn.execute("UPDATE sales SET partno = 'UTLN1000', datereq = '2026-10-01' WHERE sono = 'S2000'")
    handler.snapshot.conn.commit()
    # Only the later order has a schedule row; the earlier order is source-only.
    handler.db.conn.executemany("DELETE FROM schedule_orders WHERE sales_order = ?", [("S2000",)])
    units = handler._resolve_book_units({"aerials": ["UTLN1000"]})
    assert len(units) == 1
    assert units[0]["sales_order"] == "S2000"
    assert units[0]["planning_demand_id"] == "demand:S2000:UTLN1000:1"
    by_part = handler.handle_explode_bom({"aerials": ["UTLN1000"]})
    by_so = handler.handle_explode_bom({"sales_order": ["S2000"]})
    assert by_part == by_so


def test_book_uses_earliest_repeated_line_within_order(planning_handler):
    handler = planning_handler
    handler.snapshot.conn.execute("UPDATE sales SET datereq = '2026-12-01' WHERE sono = 'S1000'")
    handler.snapshot.conn.execute(
        "INSERT INTO sales (sono, partno, qtyord, qtyfill, datereq) VALUES ('S1000', 'UTLN1000', 1, 0, '2026-10-01')"
    )
    handler.snapshot.conn.commit()
    units = handler._resolve_book_units({"aerials": ["UTLN1000"]})
    assert units[0]["planning_demand_id"] == "demand:S1000:UTLN1000:2"
    by_part = handler.handle_explode_bom({"aerials": ["UTLN1000"]})
    by_so = handler.handle_explode_bom({"sales_order": ["S1000"]})
    assert by_part == by_so


def test_book_keeps_earliest_line_when_only_another_so_line_is_scheduled(planning_handler):
    handler = planning_handler
    handler.snapshot.conn.execute("UPDATE sales SET datereq = '2026-12-01' WHERE sono = 'S1000'")
    handler.snapshot.conn.execute(
        "INSERT INTO sales (sono, partno, qtyord, qtyfill, datereq) VALUES ('S2000', 'UTLN1000', 1, 0, '2026-10-01')"
    )
    handler.snapshot.conn.commit()
    units = handler._resolve_book_units({"aerials": ["UTLN1000"]})
    assert len(units) == 1
    assert units[0]["sales_order"] == "S2000"
    assert units[0]["planning_demand_id"] == "demand:S2000:UTLN1000:1"
    assert units[0]["part_number"] == "UTLN1000"
    plan, _ = handler._plan_book_unit_trees(units)
    assert plan["selections"][0]["demand_id"] == "demand:S2000:UTLN1000:1"
