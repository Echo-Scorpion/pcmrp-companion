"""Projected source reads retain dbfread's values and deleted-row behavior."""

from datetime import date

import dbf
import pytest
from dbfread import DBF

from pcmrp.reader import PcmrpReader


def test_projected_read_matches_full_read_and_does_not_poison_cache(tmp_path):
    path = tmp_path / "SALES.DBF"
    table = dbf.Table(str(path), "SONO C(12); ORQTYREQ N(9,3); DATEREQ D; UNUSED C(20)")
    table.open(dbf.READ_WRITE)
    table.append(("S1000", 0.375, date(2026, 10, 1), "retain in full read"))
    table.append(("S2000", -2, None, "deleted"))
    dbf.delete(table[1])
    table.close()
    before = path.read_bytes()
    reader = PcmrpReader(str(tmp_path))
    fields = frozenset({"SONO", "ORQTYREQ", "DATEREQ", "ABSENT"})
    projected = reader.read_table_fields("SALES", fields)
    complete = reader._load_table("SALES")
    assert projected == [{key: value for key, value in row.items() if key in fields} for row in complete]
    assert len(projected) == 1
    assert complete[0]["UNUSED"] == "retain in full read"
    assert path.read_bytes() == before


def test_bom_family_projection_preserves_interleaved_duplicates_and_skips_deleted_rows(tmp_path):
    path = tmp_path / "BOM.DBF"
    with dbf.Table(str(path), "BOMNO C(12); PARTNO C(12); ITEMNO N(4,0); NOTE M") as table:
        for parent, note in (("ROOT", "First"), ("OTHER", "Unrelated"), ("sub", "Nested"), ("ROOT", "Second")):
            table.append((parent, "LEAF", 4, note))
        table.append(("SUB", "LEAF", 4, "Deleted"))
        dbf.delete(table[-1])
    before = {file.name: file.read_bytes() for file in tmp_path.iterdir()}
    reader = PcmrpReader(str(tmp_path))

    def select(parents):
        rows = reader.read_table_fields("BOM", frozenset({"NOTE"}), match_text=("BOMNO", parents))
        return [row["NOTE"] for row in rows]

    assert select(frozenset({" root ", "SUB"})) == ["First", "Nested", "Second"]
    assert select("root") == ["First", "Second"]
    assert select(frozenset()) == []
    assert {file.name: file.read_bytes() for file in tmp_path.iterdir()} == before


def test_projection_does_not_scan_to_count_records(tmp_path, monkeypatch):
    table = dbf.Table(str(tmp_path / "SALES.DBF"), "SONO C(12); NOTE M")
    table.open(dbf.READ_WRITE)
    table.append(("S1000", "A memo longer than its pointer field"))
    table.append(("S2000", "Another memo"))
    table.close()
    reader = PcmrpReader(str(tmp_path))
    expected = reader._load_table("SALES")

    def unexpected_count(*args, **kwargs):
        pytest.fail("Projected reads must not rescan the source to count rows")

    monkeypatch.setattr(DBF, "_count_records", unexpected_count)
    assert reader.read_table_fields("SALES", frozenset({"SONO", "NOTE"})) == expected


def test_projection_rejects_truncated_record(tmp_path):
    path = tmp_path / "SALES.DBF"
    table = dbf.Table(str(path), "SONO C(12); QTY N(9,3)")
    table.open(dbf.READ_WRITE)
    table.append(("S1000", 2))
    table.close()
    path.write_bytes(path.read_bytes()[:-5])
    with pytest.raises(ValueError, match="Truncated record"):
        PcmrpReader(str(tmp_path)).read_table_fields("SALES", frozenset({"SONO", "QTY"}))


def test_projection_uses_resolved_filename_without_rescanning_directory(tmp_path, monkeypatch):
    table = dbf.Table(str(tmp_path / "Sales.DBF"), "SONO C(12); QTY N(9,3)")
    table.open(dbf.READ_WRITE)
    table.append(("S1000", 0.375))
    table.close()
    reader = PcmrpReader(str(tmp_path))

    def unexpected_lookup(*args, **kwargs):
        pytest.fail("The indexed DBF path must not trigger another directory scan")

    monkeypatch.setattr("dbfread.dbf.ifind", unexpected_lookup)
    assert reader.read_table_fields("SALES", frozenset({"SONO", "QTY"})) == [
        {"SONO": "S1000", "QTY": 0.375}
    ]
