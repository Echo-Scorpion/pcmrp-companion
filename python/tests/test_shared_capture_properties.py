"""Reproduce historical source, demand and background-worker defects on tiny fixtures."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date
from threading import Barrier
from unittest.mock import patch

import dbf

from pcmrp.db import LocalDB
from pcmrp.production_planning import DemandSnapshot, capture_planning_snapshot, plan_inventory, reconfigure_inventory
from pcmrp.reader import PcmrpReader
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


def test_normalized_open_demand_participates_in_plan_identity(planning_handler, monkeypatch):  # noqa: F811
    reader, db = planning_handler.snap_reader, planning_handler.db
    sale = {"SONO": " 001 ", "PARTNO": " buy-bolt ", "QTYORD": "1.125", "QTYFILL": "0.25", "DATEREQ": "10/20/2026"}
    rows = [
        sale,
        dict(sale, QTYFILL="2"),
        dict(sale, QTYORD="0.5"),
        dict(sale, PARTNO="missing"),
        dict(sale, SONO="  "),
    ]
    monkeypatch.setattr(reader, "get_open_sales_orders", lambda: rows)

    def capture():
        return capture_planning_snapshot(reader, db, as_of=date(2026, 10, 8), source_purchase_supply=())

    original = capture()
    expected = (
        DemandSnapshot("demand:001:BUY-BOLT:1", "001", "BUY-BOLT", 0.875, "2026-10-20"),
        DemandSnapshot("demand:001:BUY-BOLT:2", "001", "BUY-BOLT", 0.25, "2026-10-20"),
    )
    assert original.demands == expected
    # Same source bytes, different interpretation. A key based solely on raw
    # sales rows would reuse the previous allocation across this boundary.
    with patch("pcmrp.production_planning._iso_date", return_value=None):
        changed = capture()
    assert changed.sales_records == original.sales_records
    assert [d.need_by_date for d in changed.demands] == [None, None]
    assert changed.snapshot_id != original.snapshot_id
    assert capture().snapshot_id == original.snapshot_id
    plan = plan_inventory(original)
    db.set_override("BUY-BOLT", ticket_type="FAB")
    fresh = capture()
    reconfigured, updated, _ = reconfigure_inventory(original, plan, fresh.configuration)
    assert reconfigured.snapshot_id == fresh.snapshot_id != original.snapshot_id
    assert reconfigured.demands == original.demands == expected
    assert updated.to_dict() == plan_inventory(fresh).to_dict()


def test_projected_rows_use_one_bounded_read_only_stream_and_leave_source_unchanged(tmp_path):
    path = tmp_path / "SALES.DBF"
    with dbf.Table(str(path), "SONO C(12); QTYORD N(9,3)") as table:
        table.append(("001", 0.875))
        table.append(("omitted", 17))
        dbf.delete(table[-1])
        table.append(("002", -1))
    original = path.read_bytes()
    reader = PcmrpReader(str(tmp_path))
    with patch("pcmrp.reader.open", wraps=open, create=True) as streams:
        result = reader.read_table_fields("SALES", frozenset({"SONO", "QTYORD"}))
    assert result == [{"SONO": "001", "QTYORD": 0.875}, {"SONO": "002", "QTYORD": -1}]
    streams.assert_called_once_with(path, "rb", buffering=1024 * 1024)
    assert path.read_bytes() == original


def test_two_background_workers_keep_each_standalone_revision_exactly_once(tmp_path):
    path = str(tmp_path / "worker.sqlite")
    with closing(LocalDB(path)) as database:
        database.execute("CREATE TABLE progress (revision INTEGER NOT NULL)")
        database.execute("INSERT INTO progress VALUES (0)")
        start = Barrier(2, timeout=8)

        def run():
            start.wait()
            return [
                database.execute("UPDATE progress SET revision = revision + 1 RETURNING revision")[0]["revision"]
                for _ in range(12)
            ]

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(run) for _ in range(2)]
            assert sorted(value for future in futures for value in future.result(timeout=10)) == list(range(1, 25))
        with closing(sqlite3.connect(path)) as observer:
            assert observer.execute("SELECT revision FROM progress").fetchall() == [(24,)]
