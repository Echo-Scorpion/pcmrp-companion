"""Preserve content-addressed planning evidence while reducing capture cost."""

from dataclasses import replace
from datetime import date

import pytest

from pcmrp.production_planning import (
    PurchaseSupplySnapshot,
    capture_planning_snapshot,
    plan_inventory,
    plan_production_orders,
)
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


def test_capture_fingerprint_retains_source_changes(planning_handler):  # noqa: F811
    planning_handler.snapshot.conn.execute(
        "UPDATE partmast SET descript = ?, onhand = ? WHERE partno = 'BUY-BOLT'",
        ('Bolt – café "M6"', -0.375),
    )
    planning_handler.snapshot.conn.commit()
    captured = capture_planning_snapshot(planning_handler.snap_reader, planning_handler.db)
    assert captured.part_records["BUY-BOLT"]["DESCRIPT"] == 'Bolt – café "M6"'
    assert captured.snapshot_id.startswith("planning:")
    assert capture_planning_snapshot(planning_handler.snap_reader, planning_handler.db) == captured
    planning_handler.snapshot.conn.execute("UPDATE partmast SET onhand = onhand + 1 WHERE partno = 'BUY-BOLT'")
    planning_handler.snapshot.conn.commit()
    assert (
        capture_planning_snapshot(planning_handler.snap_reader, planning_handler.db).snapshot_id != captured.snapshot_id
    )


def test_plan_exports_are_independently_mutable(planning_handler):  # noqa: F811
    snapshot = capture_planning_snapshot(planning_handler.snap_reader, planning_handler.db)
    plan = plan_production_orders(snapshot, ["UTLN1000"])
    original = plan.to_dict()
    exported = plan.to_dict()

    def mutate(value):
        if isinstance(value, dict):
            for child in list(value.values()):
                mutate(child)
            value["test_mutation"] = True
        elif isinstance(value, list):
            for child in value:
                mutate(child)
            value.append("test_mutation")

    mutate(exported)
    assert plan.to_dict() == original


def test_explicit_source_purchases_change_capture_and_removal_is_not_stale(planning_handler):  # noqa: F811
    reader, db = planning_handler.snap_reader, planning_handler.db
    before = capture_planning_snapshot(reader, db, source_purchase_supply=())
    line = PurchaseSupplySnapshot("pcmrp-po-line:000001:0001", "BUY-BOLT", 7, 2, "2026-10-15", "PARTIAL")
    added = capture_planning_snapshot(reader, db, source_purchase_supply=(line,))
    received = capture_planning_snapshot(reader, db, source_purchase_supply=(replace(line, quantity_received=4),))
    assert len({before.snapshot_id, added.snapshot_id, received.snapshot_id}) == 3
    assert added.purchase_supply == (line,)
    assert capture_planning_snapshot(reader, db, source_purchase_supply=()) == before


def test_source_and_companion_purchase_authorities_cannot_be_mixed(planning_handler):  # noqa: F811
    reader, db = planning_handler.snap_reader, planning_handler.db
    inputs = replace(db.capture_planning_inputs(), purchase_orders=({"id": 1},))
    with pytest.raises(ValueError, match="cannot be mixed"):
        capture_planning_snapshot(reader, db, inputs=inputs, source_purchase_supply=())
    line = PurchaseSupplySnapshot("duplicate", "BUY-BOLT", 1, 0, None, "OPEN")
    with pytest.raises(ValueError, match="unique immutable"):
        capture_planning_snapshot(reader, db, source_purchase_supply=(line, line))


def test_foxpro_character_sales_date_reaches_purchase_allocation(planning_handler):  # noqa: F811
    planning_handler.snapshot.conn.execute("UPDATE sales SET datereq = '10/20/2026'")
    planning_handler.snapshot.conn.commit()
    supply = (PurchaseSupplySnapshot("pcmrp-po-line:000001:0001", "BUY-BOLT", 1, 0, "2026-10-15", "OPEN"),)
    capture = capture_planning_snapshot(
        planning_handler.snap_reader, planning_handler.db, as_of=date(2026, 10, 8), source_purchase_supply=supply
    )
    assert capture.demands
    assert all(d.need_by_date == "2026-10-20" for d in capture.demands)
    evidence = plan_inventory(capture).part("BUY-BOLT")["evidence"]["supply"]
    assert next(s for s in evidence if s["kind"] == "purchase_line")["eligible"] is True
