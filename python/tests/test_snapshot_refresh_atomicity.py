"""A failed required-table refresh must not publish mixed source generations."""

import sqlite3

import pytest

from pcmrp.production_planning import capture_planning_snapshot
from pcmrp.snapshot import SnapshotManager
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


@pytest.mark.parametrize("failure", [OSError("source unavailable"), ValueError("bad source row")])
def test_failed_later_table_preserves_previous_snapshot(planning_handler, failure):  # noqa: F811
    handler = planning_handler
    before = handler.snapshot.get_part("BUY-BOLT")["onhand"]
    previous_time = handler.snapshot.get_snapshot_time()
    load = handler.reader._load_table

    def failing_load(name):
        if name == "BOM":
            raise failure
        rows = load(name)
        if name == "PARTMAST":
            for row in rows:
                if row["PARTNO"] == "BUY-BOLT":
                    row["ONHAND"] = before + 100
        return rows

    handler.reader._load_table = failing_load
    if isinstance(failure, OSError):
        result = handler.handle_refresh_data({})
        assert result["offline"] is True
    else:
        with pytest.raises(ValueError, match="bad source row"):
            handler.handle_refresh_data({})
        assert handler._pcmrp_snapshot.offline is True
    assert handler.snapshot.get_part("BUY-BOLT")["onhand"] == before
    assert handler.snapshot.get_snapshot_time() == previous_time
    with sqlite3.connect(handler.snapshot.db_path) as observer:
        assert observer.execute("SELECT onhand FROM partmast WHERE partno = 'BUY-BOLT'").fetchone()[0] == before


def test_pending_refresh_is_invisible_to_lookup_readers(planning_handler):  # noqa: F811
    handler = planning_handler
    before = handler.snapshot.get_part("BUY-BOLT")["onhand"]
    load = handler.reader._load_table
    observations = []

    def changing_load(name):
        rows = load(name)
        if name == "PARTMAST":
            for row in rows:
                if row["PARTNO"] == "BUY-BOLT":
                    row["ONHAND"] = before + 100
        elif name == "BOM":
            # Lookup uses the long-lived manager while a refresh owns its writer.
            observations.append(handler.snapshot.get_part("BUY-BOLT")["onhand"])
            observations.append(handler.snap_reader.get_part("BUY-BOLT")["ONHAND"])
        return rows

    handler.reader._load_table = changing_load
    handler.snapshot.full_load(handler.reader)
    assert observations == [before, before]
    assert handler.snapshot.get_part("BUY-BOLT")["onhand"] == before + 100


def test_capture_keeps_one_source_generation_across_multiple_reads(planning_handler, monkeypatch):  # noqa: F811
    handler = planning_handler
    before = capture_planning_snapshot(handler.snap_reader, handler.db)
    read_bom = handler.snap_reader.get_all_bom_rows
    publications = []

    def publish_before_reading_bom():
        with sqlite3.connect(handler.snapshot.db_path) as writer:
            writer.execute("UPDATE bom SET qtyper = qtyper + 100")
        publications.append(True)
        return read_bom()

    with monkeypatch.context() as patcher:
        patcher.setattr(handler.snap_reader, "get_all_bom_rows", publish_before_reading_bom)
        captured = capture_planning_snapshot(handler.snap_reader, handler.db)
    assert publications == [True]
    assert captured.bom_lines == before.bom_lines
    following = capture_planning_snapshot(handler.snap_reader, handler.db)
    assert [line.quantity_per for line in following.bom_lines] == [line.quantity_per + 100 for line in before.bom_lines]
    assert not handler.snap_reader.snapshot.conn.in_transaction


def test_materialization_failure_keeps_rows_and_freshness_atomic(planning_handler, monkeypatch):  # noqa: F811
    handler = planning_handler
    before = handler.snapshot.get_part("BUY-BOLT")
    previous_time = handler.snapshot.get_snapshot_time()
    load = handler.reader._load_table

    def changed_source(name):
        rows = load(name)
        if name == "PARTMAST":
            for row in rows:
                if row["PARTNO"] == "BUY-BOLT":
                    row["ONHAND"] = 99
        return rows

    def fail_after_overrides(writer, backend, part_number=None):
        assert writer.get_part("BUY-BOLT")["onhand"] == 99
        assert handler.snapshot.get_part("BUY-BOLT") == before
        raise ValueError("Synthetic lead-time failure")

    monkeypatch.setattr(handler.reader, "_load_table", changed_source)
    monkeypatch.setattr(SnapshotManager, "_apply_lead_times", fail_after_overrides)
    with pytest.raises(ValueError, match="Synthetic lead-time failure"):
        handler.handle_refresh_data({})
    assert handler.snapshot.get_part("BUY-BOLT") == before
    assert handler.snapshot.get_snapshot_time() == previous_time
