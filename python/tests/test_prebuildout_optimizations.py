"""Performance repairs must preserve allocation identity and complete occurrences."""

from unittest.mock import patch

import pytest

from book_builder.bom_exploder import BomExploder
from pcmrp.production_planning import capture_planning_snapshot, plan_inventory
from tests.test_bom_exploder import MockReader
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


def test_detail_reuses_inventory_plan_without_sharing_mutable_evidence(planning_handler):  # noqa: F811
    handler = planning_handler
    with patch("pcmrp.production_planning.plan_inventory", wraps=plan_inventory) as plan:
        handler.handle_query_inventory({})
        first = handler.handle_get_inventory_part_planning({"part_number": "BUY-BOLT"})
        first["evidence"].clear()
        second = handler.handle_get_inventory_part_planning({"part_number": "BUY-BOLT"})
        assert second["evidence"]
        assert plan.call_count == 1
        handler.snapshot.conn.execute("UPDATE partmast SET onhand = 100 WHERE partno = 'BUY-BOLT'")
        handler.snapshot.conn.commit()
        updated = handler.handle_get_inventory_part_planning({"part_number": "BUY-BOLT"})
        assert updated["on_hand"] == 101
        assert updated["snapshot_id"] != second["snapshot_id"]
        assert plan.call_count == 2


@pytest.mark.parametrize("extra_lines", [0, 1, 2])
def test_historical_peg_requires_one_unambiguous_demand(planning_handler, extra_lines):  # noqa: F811
    handler = planning_handler
    order = handler.db.conn.execute(
        "INSERT INTO schedule_orders (sales_order, aerial_id, model) VALUES (' S1000 ', ' utln1000 ', 'SYN')"
    ).lastrowid
    handler.db.conn.execute(
        """INSERT INTO purchase_orders (po_number, supplier, part_number, qty_ordered, order_id)
           VALUES ('SYN-PO', 'SYNTHETIC', 'BUY-BOLT', 2, ?)""",
        (order,),
    )
    handler.db.conn.commit()
    for _ in range(extra_lines):
        handler.snapshot.conn.execute(
            "INSERT INTO sales (sono, partno, qtyord, qtyfill) VALUES ('S1000', 'UTLN1000', 1, 0)"
        )
    handler.snapshot.conn.commit()
    captured = capture_planning_snapshot(handler.snap_reader, handler.db)
    assert captured.purchase_supply[0].peg_demand_id == (None if extra_lines else "demand:S1000:UTLN1000:1")


def test_prefetch_deduplicates_reads_while_explosion_preserves_occurrences():
    reader = MockReader()
    reader.add_part("SUB", part_assy="A")
    reader.add_part("LEAF", part_assy="P")
    for i in range(20):
        reader.add_bom_line("ROOT", "SUB", i + 1, str(i))
    reader.add_bom_line("SUB", "LEAF", 0.5)
    calls = []

    def batch(names):
        calls.append(list(names))
        return {name: reader.get_bom_components(name) for name in names}

    reader.get_bom_components_batch = batch
    reader.get_parts_batch = lambda names: {name: reader.get_part(name) for name in names}
    nodes = BomExploder(reader).explode_descriptive("ROOT")
    assert calls == [["ROOT"], ["SUB"]]
    assert len(nodes) == 20
    assert [node.children[0].qty_required for node in nodes] == [i / 2 for i in range(1, 21)]
