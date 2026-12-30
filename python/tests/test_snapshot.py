# python/tests/test_snapshot.py
import sqlite3
import time
from unittest.mock import MagicMock

import pytest

from pcmrp.snapshot import SnapshotManager


@pytest.fixture
def tmp_db(tmp_path):
    return str(tmp_path / "snapshot.db")


@pytest.fixture
def mock_reader():
    reader = MagicMock()
    reader.pcmrp_path = "C:/fake/pcmrp"
    reader._load_table.side_effect = lambda name: {
        "PARTMAST": [
            {
                "PARTNO": "PART-001",
                "DESCRIPT": "Test Part",
                "PART_ASSY": "P",
                "ONHAND": 10.0,
                "ONORDER": 5.0,
                "AVAIL": 15.0,
                "LOCATE": "SHELF",
                "UOM": "EA",
                "MINQTY": 100.0,
                "PARTTYPE": "",
                "COMMENT": "note",
                "MODEL_NO": "",
                "REV_LEVEL": "",
            },
            {
                "PARTNO": "PART-002",
                "DESCRIPT": "Assembly",
                "PART_ASSY": "A",
                "ONHAND": 2.0,
                "ONORDER": 0.0,
                "AVAIL": 2.0,
                "LOCATE": "ASSY",
                "UOM": "EA",
                "MINQTY": 0.0,
                "PARTTYPE": "WELD",
                "COMMENT": "",
                "MODEL_NO": "",
                "REV_LEVEL": "",
            },
        ],
        "BOM": [
            {
                "BOMNO": "PART-002",
                "PARTNO": "PART-001",
                "QTYPER": 3.0,
                "ITEMNO": "001",
                "REFDESMEMO": "",
                "EFFDTE": None,
                "EFFENDDTE": None,
            },
        ],
        "SALES": [
            {
                "SONO": "S1234",
                "PARTNO": "UTLN34088",
                "DESSION": "Test Aerial",
                "CUSTCORP": "ACME Corp",
                "CUSTPO": "PO-99",
                "QTYORD": 1.0,
                "QTYFILL": 0.0,
                "ACCTNO": "A001",
            },
        ],
    }.get(name, [])
    return reader


class TestSnapshotSchema:
    def test_creates_tables(self, tmp_db):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        conn = sqlite3.connect(tmp_db)
        tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
        assert "partmast" in tables
        assert "bom" in tables
        assert "sales" in tables
        assert "snapshot_meta" in tables
        conn.close()

    def test_partmast_columns(self, tmp_db):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        conn = sqlite3.connect(tmp_db)
        cols = [r[1] for r in conn.execute("PRAGMA table_info(partmast)").fetchall()]
        for col in [
            "partno",
            "descript",
            "part_assy",
            "onhand",
            "onorder",
            "avail",
            "locate",
            "uom",
            "minqty",
            "parttype",
            "comment",
        ]:
            assert col in cols
        conn.close()


class TestSnapshotBulkLoad:
    def test_full_load(self, tmp_db, mock_reader):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        stats = mgr.full_load(mock_reader)
        assert stats["partmast"] == 2
        assert stats["bom"] == 1
        assert stats["sales"] == 1

    def test_load_sets_timestamp(self, tmp_db, mock_reader):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        mgr.full_load(mock_reader)
        conn = sqlite3.connect(tmp_db)
        row = conn.execute("SELECT value FROM snapshot_meta WHERE key='last_full_load'").fetchone()
        assert row is not None
        conn.close()

    def test_query_partmast(self, tmp_db, mock_reader):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        mgr.full_load(mock_reader)
        part = mgr.get_part("PART-001")
        assert part is not None
        assert part["descript"] == "Test Part"
        assert part["onhand"] == 10.0
        assert part["minqty"] == 100.0

    def test_query_bom(self, tmp_db, mock_reader):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        mgr.full_load(mock_reader)
        components = mgr.get_bom_components("PART-002")
        assert len(components) == 1
        assert components[0]["partno"] == "PART-001"
        assert components[0]["qtyper"] == 3.0

    def test_is_stale_when_empty(self, tmp_db):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        assert mgr.is_stale() is True

    def test_not_stale_after_load(self, tmp_db, mock_reader):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        mgr.full_load(mock_reader)
        assert mgr.is_stale() is False


class TestWhereUsed:
    """Tests for get_where_used query."""

    def test_get_where_used_finds_parents(self, tmp_db, mock_reader):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        mgr.full_load(mock_reader)
        # PART-001 is used in PART-002's BOM
        results = mgr.get_where_used("PART-001")
        assert len(results) == 1
        assert results[0]["part_number"] == "PART-002"
        assert results[0]["description"] == "Assembly"

    def test_get_where_used_empty_for_top_level(self, tmp_db, mock_reader):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        mgr.full_load(mock_reader)
        # PART-002 is a top-level assembly, not used in any other BOM
        results = mgr.get_where_used("PART-002")
        assert results == []

    def test_get_where_used_deduplicates(self, tmp_db):
        """If a part appears multiple times in the same parent BOM, it should deduplicate."""
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        # Manually insert data with duplicate bomno entries
        c = mgr.conn
        c.execute("INSERT INTO partmast (partno, descript, part_assy) VALUES ('PARENT', 'Parent Assy', 'A')")
        c.execute("INSERT INTO partmast (partno, descript, part_assy) VALUES ('CHILD', 'Child Part', 'P')")
        c.execute("INSERT INTO bom (bomno, partno, qtyper) VALUES ('PARENT', 'CHILD', 2.0)")
        c.execute("INSERT INTO bom (bomno, partno, qtyper) VALUES ('PARENT', 'CHILD', 3.0)")
        c.commit()
        results = mgr.get_where_used("CHILD")
        # DISTINCT bomno should produce only 1 result
        assert len(results) == 1
        assert results[0]["part_number"] == "PARENT"

    def test_get_where_used_case_insensitive(self, tmp_db, mock_reader):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        mgr.full_load(mock_reader)
        # Search with lowercase should still match (data stored as uppercase)
        results = mgr.get_where_used("part-001")
        # BOM data has PARTNO stored as "PART-001" — the query uppercases input
        # but the data in bom table is already uppercase from the loader
        assert len(results) == 1


class TestSnapshotPerformance:
    """Issue #4.6 fix: verify snapshot queries meet performance targets."""

    def test_get_part_under_10ms(self, tmp_db, mock_reader):
        mgr = SnapshotManager(tmp_db)
        mgr.init_schema()
        mgr.full_load(mock_reader)
        start = time.perf_counter()
        for _ in range(100):
            mgr.get_part("PART-001")
        elapsed = (time.perf_counter() - start) / 100
        assert elapsed < 0.01  # <10ms per lookup
