"""Test snapshot schema expansion for LTIME and SALES fields."""


def test_partmast_has_ltime_column(tmp_path):
    """PARTMAST table must include ltime column after init_schema."""
    from pcmrp.snapshot import SnapshotManager

    sm = SnapshotManager(str(tmp_path / "test.db"))
    sm.init_schema()

    cols = {row[1] for row in sm.conn.execute("PRAGMA table_info(partmast)").fetchall()}
    assert "ltime" in cols


def test_ltime_loaded_from_reader(tmp_path):
    """full_load must populate ltime from LTIME field in .dbf data."""
    from pcmrp.snapshot import SnapshotManager

    sm = SnapshotManager(str(tmp_path / "test.db"))
    sm.init_schema()

    class FakeReader:
        def _load_table(self, name):
            if name == "PARTMAST":
                return [
                    {
                        "PARTNO": "TEST001",
                        "DESCRIPT": "Test Part",
                        "PART_ASSY": "P",
                        "ONHAND": 10,
                        "ONORDER": 5,
                        "AVAIL": 5,
                        "LOCATE": "",
                        "UOM": "EA",
                        "MINQTY": 0,
                        "PARTTYPE": "",
                        "COMMENT": "",
                        "MODEL_NO": "",
                        "REV_LEVEL": "",
                        "LTIME": 14.5,
                    }
                ]
            return []

    sm.full_load(FakeReader())
    row = sm.conn.execute("SELECT ltime FROM partmast WHERE partno = 'TEST001'").fetchone()
    assert row is not None
    assert row[0] == 14.5


def test_sales_has_new_columns(tmp_path):
    """SALES table must include datereq, dateship, serial, complete, orderdate."""
    from pcmrp.snapshot import SnapshotManager

    sm = SnapshotManager(str(tmp_path / "test.db"))
    sm.init_schema()

    cols = {row[1] for row in sm.conn.execute("PRAGMA table_info(sales)").fetchall()}
    for col in ("datereq", "dateship", "serial", "complete", "orderdate"):
        assert col in cols, f"Missing column: {col}"


def test_sales_datereq_loaded(tmp_path):
    """full_load must populate datereq from DATEREQ field."""
    from pcmrp.snapshot import SnapshotManager

    sm = SnapshotManager(str(tmp_path / "test.db"))
    sm.init_schema()

    class FakeReader:
        def _load_table(self, name):
            if name == "SALES":
                return [
                    {
                        "SONO": "SO001",
                        "PARTNO": "UTLN34085",
                        "DESSION": "",
                        "CUSTCORP": "ACME",
                        "CUSTPONO": "PO123",
                        "ORQTYREQ": 1,
                        "QTYSHIP": 0,
                        "ACCOUNTNO": "",
                        "DATEREQ": "03/15/2026",
                        "DATESHIP": "",
                        "SERIAL": "UTLN34085",
                        "COMPLETE": "",
                        "ORDERDATE": "01/15/2026",
                    }
                ]
            return []

    sm.full_load(FakeReader())
    row = sm.conn.execute("SELECT datereq, serial FROM sales WHERE sono = 'SO001'").fetchone()
    assert row is not None
    assert row[0] == "03/15/2026"
    assert row[1] == "UTLN34085"


def test_snapshot_reader_maps_ltime(tmp_path):
    """SnapshotReader must map ltime to LTIME (uppercase)."""
    from pcmrp.snapshot import SnapshotManager
    from pcmrp.snapshot_reader import SnapshotReader

    sm = SnapshotManager(str(tmp_path / "test.db"))
    sm.init_schema()

    class FakeReader:
        def _load_table(self, name):
            if name == "PARTMAST":
                return [
                    {
                        "PARTNO": "TEST001",
                        "DESCRIPT": "Test",
                        "PART_ASSY": "P",
                        "ONHAND": 10,
                        "ONORDER": 0,
                        "AVAIL": 10,
                        "LOCATE": "",
                        "UOM": "EA",
                        "MINQTY": 0,
                        "PARTTYPE": "",
                        "COMMENT": "",
                        "MODEL_NO": "",
                        "REV_LEVEL": "",
                        "LTIME": 7.5,
                    }
                ]
            return []

    sm.full_load(FakeReader())
    sr = SnapshotReader(str(tmp_path / "test.db"))
    part = sr.get_part("TEST001")
    assert part is not None
    assert part.get("LTIME") == 7.5
