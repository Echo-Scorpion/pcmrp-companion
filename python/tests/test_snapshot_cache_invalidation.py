# python/tests/test_snapshot_cache_invalidation.py
"""A refresh must not bake stale in-memory DBF rows into the snapshot.

Uses real temp .DBF files (via the `dbf` package) with a real PcmrpReader so the
reader's process-lifetime _table_cache behavior is exercised, not stubbed away.
"""

import os
import time

import dbf
import pytest

from book_builder.main import IPCHandler
from pcmrp.reader import PcmrpReader
from pcmrp.snapshot import SnapshotManager

PARTMAST_SPEC = "PARTNO C(20); DESCRIPT C(30); PART_ASSY C(1)"
BOM_SPEC = "BOMNO C(20); PARTNO C(20)"


def _write_dbf(path, spec, rows):
    """Create (or replace) a .dbf file at path with the given rows."""
    if path.exists():
        path.unlink()
    table = dbf.Table(str(path), spec)
    table.open(dbf.READ_WRITE)
    for row in rows:
        table.append(row)
    table.close()


def _write_partmast(dir_path, part_assy):
    # A publishable snapshot includes all required sources, even when empty.
    for name, spec in (("BOM", BOM_SPEC), ("SALES", "SONO C(20); PARTNO C(20)")):
        if not (dir_path / f"{name}.DBF").exists():
            _write_dbf(dir_path / f"{name}.DBF", spec, [])
    _write_dbf(
        dir_path / "PARTMAST.DBF",
        PARTMAST_SPEC,
        [{"PARTNO": "WIDGET-1", "DESCRIPT": "Widget", "PART_ASSY": part_assy}],
    )


def _write_bom(dir_path):
    _write_dbf(
        dir_path / "BOM.DBF",
        BOM_SPEC,
        [{"BOMNO": "WIDGET-1", "PARTNO": "BOLT-1"}],
    )


def _bump_mtime(path, offset_seconds=100):
    """Force a deterministic mtime change regardless of filesystem granularity."""
    target = time.time() + offset_seconds
    os.utime(str(path), (target, target))


def test_should_reload_from_disk_when_reader_cache_is_stale(tmp_path):
    """A warm reader._table_cache must not be baked into the snapshot on refresh."""
    _write_partmast(tmp_path, "P")
    reader = PcmrpReader(str(tmp_path))
    mgr = SnapshotManager(str(tmp_path / "snap.db"))
    mgr.init_schema()

    # First load warms the reader cache with PART_ASSY='P' and saves the mtime.
    mgr.full_load(reader)
    part = mgr.get_part("WIDGET-1")
    assert part is not None
    assert part["part_assy"] == "P"

    # PCMRP updates the file on disk: PART_ASSY becomes 'A', mtime changes.
    _write_partmast(tmp_path, "A")
    _bump_mtime(tmp_path / "PARTMAST.DBF")

    # Refresh must re-read from disk, not serve the stale in-memory rows.
    mgr.full_load(reader)
    part = mgr.get_part("WIDGET-1")
    assert part is not None
    assert part["part_assy"] == "A"


def test_should_skip_reload_when_mtime_unchanged(tmp_path):
    """Regression guard: unchanged .dbf files are still skipped on refresh."""
    _write_partmast(tmp_path, "P")
    reader = PcmrpReader(str(tmp_path))
    loads = []
    original_load = reader.read_table_fields

    def counting_load(table_name, fields):
        loads.append(table_name)
        return original_load(table_name, fields)

    reader.read_table_fields = counting_load

    mgr = SnapshotManager(str(tmp_path / "snap.db"))
    mgr.init_schema()

    stats_first = mgr.full_load(reader)
    assert stats_first["partmast"] == 1
    assert loads.count("PARTMAST") == 1

    # File untouched: second load must skip PARTMAST entirely.
    stats_second = mgr.full_load(reader)
    assert stats_second["partmast"] == 1
    assert loads.count("PARTMAST") == 1


def test_should_preserve_rows_and_report_missing_when_dbf_vanishes(tmp_path):
    """A table whose .dbf becomes unreadable must keep its snapshot rows.

    The old rows are the only remaining copy of the data; wiping them before
    the load succeeds turns a transient network failure into data loss. The
    failure must also be surfaced via stats["missing_tables"] so the refresh
    handler can report offline instead of success.
    """
    _write_partmast(tmp_path, "P")
    reader = PcmrpReader(str(tmp_path))
    mgr = SnapshotManager(str(tmp_path / "snap.db"))
    mgr.init_schema()
    mgr.full_load(reader)

    # The PCMRP source disappears (network drive drops, file renamed, ...).
    (tmp_path / "PARTMAST.DBF").unlink()

    stats = mgr.full_load(reader)

    part = mgr.get_part("WIDGET-1")
    assert part is not None, "existing snapshot rows must survive a failed reload"
    assert part["part_assy"] == "P"
    assert stats["partmast"] == 1
    assert "PARTMAST" in stats["missing_tables"]


@pytest.mark.parametrize("table_type", ["vfp", "db3"])
def test_memo_only_update_reaches_snapshot(tmp_path, table_type):
    _write_partmast(tmp_path, "P")
    path = tmp_path / "PARTMAST.DBF"
    table = dbf.Table(str(path), PARTMAST_SPEC + "; COMMENT M", dbf_type=table_type)
    with table:
        table.append(("WIDGET-1", "Widget", "P", "Original memo"))
    reader = PcmrpReader(str(tmp_path))
    mgr = SnapshotManager(str(tmp_path / "snap.db"))
    mgr.init_schema()
    try:
        mgr.full_load(reader)
        old_stat = path.stat()
        with table:
            dbf.write(table[0], COMMENT="Revised memo")
        os.utime(path, ns=(old_stat.st_atime_ns, old_stat.st_mtime_ns))
        _bump_mtime(path.with_suffix(".fpt" if table_type == "vfp" else ".dbt"))
        mgr.full_load(reader)
        assert mgr.get_part("WIDGET-1")["comment"] == "Revised memo"
    finally:
        mgr.close()


@pytest.mark.parametrize("missing_invoice", [False, True])
def test_source_replacement_with_equal_timestamps_reaches_inventory(tmp_path, missing_invoice):
    paths = [tmp_path / name for name in ("source-a", "source-b")]
    for path, stock in zip(paths, (1, 9), strict=True):
        path.mkdir()
        _write_partmast(path, "P")
        _write_dbf(path / "PARTMAST.DBF", PARTMAST_SPEC + "; ONHAND N(10,2)", [("WIDGET-1", "Widget", "P", stock)])
        for file in path.glob("*.DBF"):
            os.utime(file, (1000000000, 1000000000))
    if missing_invoice:
        _write_dbf(paths[0] / "INVOICE.DBF", "SONO C(20)", [("SYN-1",)])
    handler = IPCHandler(
        pcmrp_data_path=str(paths[0]), db_path=str(tmp_path / "local.db"), snapshot_db_path=str(tmp_path / "snap.db")
    )
    try:
        handler.handle_refresh_data({})
        assert handler.handle_query_inventory({})["items"][0]["onhand"] == 1
        handler.handle_set_config({"key": "pcmrp_path", "value": str(paths[1])})
        if missing_invoice:
            assert handler.handle_refresh_data({})["offline"] is True
            assert handler.handle_query_inventory({})["items"][0]["onhand"] == 1
            _write_dbf(paths[1] / "INVOICE.DBF", "SONO C(20)", [])
        assert handler.handle_refresh_data({})["offline"] is False
        assert handler.handle_query_inventory({})["items"][0]["onhand"] == 9
        assert handler.handle_get_inventory_part_planning({"part_number": "WIDGET-1"})["on_hand"] == 9
    finally:
        handler.close()
