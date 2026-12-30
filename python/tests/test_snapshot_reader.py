# python/tests/test_snapshot_reader.py
from datetime import date
from types import SimpleNamespace

import pytest

from pcmrp.snapshot import SnapshotManager
from pcmrp.snapshot_reader import SnapshotReader


@pytest.fixture
def snapshot_reader(tmp_path):
    db_path = str(tmp_path / "snapshot.db")
    mgr = SnapshotManager(db_path)
    mgr.init_schema()
    conn = mgr.conn
    conn.execute("""INSERT INTO partmast (partno, descript, part_assy, onhand, onorder, avail, locate, uom, minqty, parttype)
                    VALUES ('PART-001', 'Test Widget', 'P', 10.0, 5.0, 15.0, 'SHELF', 'EA', 50.0, '')""")
    conn.execute("""INSERT INTO partmast (partno, descript, part_assy, onhand, onorder, avail, locate, uom, minqty, parttype)
                    VALUES ('ASSY-001', 'Test Assembly', 'A', 2.0, 0.0, 2.0, 'ASSY', 'EA', 0.0, 'WELD')""")
    conn.execute("INSERT INTO bom (bomno, partno, qtyper, itemno) VALUES ('ASSY-001', 'PART-001', 3.0, '001')")
    conn.execute("""INSERT INTO sales (sono, partno, dession, custcorp, custpo, qtyord, qtyfill, acctno)
                    VALUES ('S1234', 'UTLN34088', 'Test Aerial', 'ACME', 'PO-99', 1.0, 0.0, 'A001')""")
    conn.commit()
    mgr.close()
    return SnapshotReader(db_path)


def test_same_frozen_source_keeps_bom_index_between_settings_changes(snapshot_reader):
    scans = []

    class Records(tuple):
        def __iter__(self):
            scans.append(1)
            return super().__iter__()

    source = Records(snapshot_reader.get_all_bom_rows())
    first = SimpleNamespace(bom_records=source, source_time="first")
    revised = SimpleNamespace(bom_records=source, source_time="revised")
    other = SimpleNamespace(bom_records=(), source_time="other")
    with snapshot_reader.use_capture(first):
        parents = snapshot_reader.get_bom_parents("PART-001")
        assert parents
    with snapshot_reader.use_capture(revised):
        assert snapshot_reader.get_snapshot_time() == "revised"
        assert snapshot_reader.get_bom_parents("PART-001") == parents
        with snapshot_reader.use_capture(other):
            assert snapshot_reader.get_bom_parents("PART-001") == []
        assert snapshot_reader.get_bom_parents("PART-001") == parents
    assert len(scans) == 1


def test_report_using_only_part_records_does_not_scan_bom_to_build_navigation_indexes(snapshot_reader):
    class Records(tuple):
        def __iter__(self):
            pytest.fail("Report navigation index built without any navigation")

    records = Records(snapshot_reader.get_all_bom_rows())
    capture = SimpleNamespace(bom_records=records, source_time="document")
    with snapshot_reader.use_capture(capture):
        assert snapshot_reader.get_snapshot_time() == "document"
        assert snapshot_reader.get_all_bom_rows() is records


def test_failed_index_does_not_replace_outer_source(snapshot_reader):
    with snapshot_reader.use_capture(SimpleNamespace(bom_records=(), source_time="active")):
        with (
            pytest.raises(IndexError),
            snapshot_reader.use_capture(SimpleNamespace(bom_records=((),), source_time="broken")),
        ):
            snapshot_reader.get_bom_parents("PART-001")
        assert snapshot_reader.get_snapshot_time() == "active"
        assert snapshot_reader.get_bom_parents("PART-001") == []


class TestSnapshotReaderAPI:
    """SnapshotReader provides same interface as PcmrpReader but reads from SQLite."""

    def test_get_part_returns_uppercase_keys(self, snapshot_reader):
        part = snapshot_reader.get_part("PART-001")
        assert part is not None
        assert part["PARTNO"] == "PART-001"
        assert part["DESCRIPT"] == "Test Widget"
        assert part["ONHAND"] == 10.0
        assert part["MINQTY"] == 50.0
        assert part["PART_ASSY"] == "P"

    def test_get_part_not_found(self, snapshot_reader):
        assert snapshot_reader.get_part("NOPE") is None

    def test_get_bom_components_returns_uppercase_keys(self, snapshot_reader):
        components = snapshot_reader.get_bom_components("ASSY-001")
        assert len(components) == 1
        assert components[0]["PARTNO"] == "PART-001"
        assert components[0]["QTYPER"] == 3.0
        assert components[0]["BOMNO"] == "ASSY-001"

        # Issue #6 fix: must include PART_ASSY field for assembly status dots
        # (populated via join with partmast)

    def test_open_sales_orders_has_aliases(self, snapshot_reader):
        """get_open_sales_orders should also include aliased field names."""
        orders = snapshot_reader.get_open_sales_orders()
        assert len(orders) >= 1
        order = orders[0]
        assert "CUSTPONO" in order
        assert "ACCOUNTNO" in order

    def test_validate_aerial(self, snapshot_reader):
        # ASSY-001 is an assembly (PART_ASSY=A) with BOM children
        assert snapshot_reader.validate_aerial("ASSY-001") is True
        assert snapshot_reader.validate_aerial("PART-001") is False  # purchased, no children


@pytest.mark.parametrize("parent", ["ASSY-001", " ASSY-001", "ASSY-001 ", "assy-001", " AsSy-001 "])
@pytest.mark.parametrize("component", ["PART-001", " PART-001", "PART-001 ", "part-001", " PaRt-001 "])
def test_captured_bom_indexes_use_canonical_identity_without_changing_occurrences(snapshot_reader, parent, component):
    rows = (
        (parent, component, 3.0, "001", "first occurrence", "2026-01-01", ""),
        (parent, component, 5.0, "002", "second occurrence", "", ""),
        (parent, component, 7.0, "003", "future occurrence", "2027-01-01", ""),
    )
    capture = SimpleNamespace(bom_records=rows)
    source_before = snapshot_reader.get_all_bom_rows()
    with snapshot_reader.use_capture(capture):
        components = snapshot_reader.get_bom_components(" assy-001 ", date(2026, 11, 9))
        assert [row["QTYPER"] for row in components] == [3.0, 5.0]
        assert [row["REFDESMEMO"] for row in components] == ["first occurrence", "second occurrence"]
        assert all(row["BOMNO"] == parent and row["PARTNO"] == component for row in components)
        assert snapshot_reader.get_bom_components_batch(["ASSY-001"], date(2026, 11, 9)) == {"ASSY-001": components}
        parents = snapshot_reader.get_bom_parents(" part-001 ")
        assert [row["QTYPER"] for row in parents] == [3.0, 5.0, 7.0]
        assert all(row["BOMNO"] == parent and row["PARTNO"] == component for row in parents)
        assert snapshot_reader.get_all_bom_rows() == rows
        assert capture.bom_records == rows
    assert snapshot_reader.get_all_bom_rows() == source_before
