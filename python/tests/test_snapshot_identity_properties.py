"""Compare live and captured lookups of the same local, synthetic source."""

from contextlib import closing
from datetime import date

import pytest

from pcmrp.db import LocalDB
from pcmrp.production_planning import capture_planning_snapshot
from pcmrp.snapshot_reader import SnapshotReader
from tests.test_production_planning_baseline import SanitizedPlanningReader


@pytest.fixture
def live_and_frozen(tmp_path):
    path = str(tmp_path / "example.db")
    raw = {
        "PARTMAST": [
            {"PARTNO": " 00-BaSe ", "PART_ASSY": "A", "DESCRIPT": "Shop aerial", "PARTTYPE": "ASSEMBLY"},
            {"PARTNO": " 00-WiNg ", "PART_ASSY": "P", "DESCRIPT": "Wing", "PARTTYPE": "PURCHASED"},
        ],
        "BOM": [
            {"BOMNO": form, "PARTNO": child, "ITEMNO": "0001", "QTYPER": n}
            for n, (form, child) in enumerate(
                [("00-base ", "00-WiNG"), ("00-BASE", " 00-wing"), ("00-BASE", "00-WING")], 1
            )
        ],
        "SALES": [
            {
                "SONO": "00123",
                "PARTNO": "00-BASE",
                "CUSTPONO": "00074",
                "ACCOUNTNO": "017",
                "ORQTYREQ": 12.5,
                "QTYSHIP": 4.125,
                "QTYORD": 900,
                "QTYFILL": 800,
                "CUSTPO": "old",
                "ACCTNO": "wrong",
            },
        ],
    }
    with closing(LocalDB(str(tmp_path / "policy.db"))) as db:
        with closing(SnapshotReader(path).snapshot) as snap:
            snap.full_load(SanitizedPlanningReader(raw, tmp_path / "offline"))
            reader = SnapshotReader(path, readonly=True)
            with closing(reader.snapshot):
                frozen = capture_planning_snapshot(reader, db, as_of=date(2026, 7, 1), source_purchase_supply=())
                yield snap, reader, frozen, db


def test_native_sales_fields_win_over_display_aliases_before_and_after_capture(live_and_frozen):
    _, reader, frozen, _ = live_and_frozen
    [demand] = frozen.demands
    assert (demand.sales_order, demand.quantity) == ("00123", 8.375)
    [live] = reader.get_open_sales_orders()
    with reader.use_capture(frozen):
        assert reader.get_open_sales_orders() == [live]
    assert live["ACCOUNTNO"] == live["ACCTNO"] == "017"
    assert live["CUSTPONO"] == live["CUSTPO"] == "00074"
    assert (live["QTYORD"], live["QTYFILL"]) == (12.5, 4.125)


def test_part_and_batch_keep_leading_zeros_and_exact_source_values(live_and_frozen):
    _, reader, frozen, _ = live_and_frozen
    requested = [" 00-WinG", "00-wing ", "absent", "00-base", "  "]
    with reader.use_capture(frozen):
        expected = reader.get_parts_batch(requested)
    assert set(expected) == {"00-BASE", "00-WING"}
    assert expected["00-WING"]["PARTNO"] == " 00-WiNg "
    assert reader.get_part("00-wing") == expected["00-WING"]
    assert reader.get_parts_batch(requested) == expected


def test_show_all_bom_occurrences_in_the_same_order_for_every_lookup(live_and_frozen):
    snapshot, reader, frozen, _ = live_and_frozen
    requested = [" 00-bAse ", "00-BASE", "misSing"]
    with reader.use_capture(frozen):
        by_parent = reader.get_bom_components_batch(requested)
        by_child = reader.get_bom_parents(" 00-wing ")
    assert [r["QTYPER"] for r in by_parent["00-BASE"]] == [2, 3, 1]
    assert by_parent["MISSING"] == []
    assert by_child == by_parent["00-BASE"]
    assert reader.get_bom_components(" 00-base ") == by_parent["00-BASE"]
    assert reader.get_bom_components_batch(requested) == by_parent
    assert reader.get_bom_parents(" 00-WING ") == by_child
    assert snapshot.get_where_used(" 00-WING ") == [{"part_number": "00-BASE", "description": "Shop aerial"}]


def test_validation_does_not_switch_to_next_source_during_a_capture(live_and_frozen):
    snapshot, reader, frozen, _ = live_and_frozen
    snapshot.conn.execute("DELETE FROM bom")
    snapshot.conn.commit()
    assert not reader.validate_aerial("00-BASE")
    with reader.use_capture(frozen):
        assert reader.validate_aerial("00-BASE")
        assert not reader.validate_aerial("00-WING")
        assert not reader.validate_aerial("unknown")
    assert not reader.validate_aerial("00-BASE")


def test_attached_override_keeps_the_index_and_exposes_the_current_type(live_and_frozen):
    original, _, _, db = live_and_frozen
    db.set_override("00-wing", ticket_type="DECAL")
    with closing(SnapshotReader(original.db_path, db.path).snapshot) as attached:
        row = attached.conn.execute(
            "SELECT partno, parttype, raw_parttype FROM partmast_v WHERE partno = ?", (" 00-WiNg ",)
        ).fetchone()
        assert tuple(row) == (" 00-WiNg ", "DECAL", "PURCHASED")
        plan = attached.conn.execute(
            "EXPLAIN QUERY PLAN SELECT parttype FROM partmast_v WHERE partno = ?", (" 00-WiNg ",)
        )
        assert any("SEARCH o USING INDEX" in row[-1] for row in plan)
        db.set_override("00-WING", ticket_type="FAB")
        assert attached.get_part("00-wing")["parttype"] == "FAB"
        assert attached.get_part("00-wing")["raw_parttype"] == "PURCHASED"


def test_same_parent_on_two_sides_of_an_engineering_page_is_never_counted_twice(live_and_frozen):
    from book_builder.service.bom_source import EngineeringSource

    _, reader, _, _ = live_and_frozen
    source = EngineeringSource(reader)
    assert [r["QTYPER"] for r in source.get_bom_components("00-BASE")] == [2, 3, 1]
    requests = ["00-BASE"] * 501
    assert [r["QTYPER"] for r in source.get_bom_components_batch(requests)["00-BASE"]] == [2, 3, 1]


def test_snapshot_explosion_retains_the_actual_component_spelling(live_and_frozen):
    from book_builder.bom_exploder import BomExploder

    _, reader, frozen, _ = live_and_frozen
    for key in ("00-base", " 00-bAse ", "00-BASE"):
        direct = BomExploder(reader).explode_descriptive(key)
        with reader.use_capture(frozen):
            captured = BomExploder(reader).explode_descriptive(key)
        assert [n.qty_per for n in direct] == [2, 3, 1]
        assert [n.qty_per for n in captured] == [2, 3, 1]
        for nodes in (direct, captured):
            assert [n.part_number for n in nodes] == ["00-wing", "00-WING", "00-WiNG"]


def test_padded_override_and_lead_time_update_only_the_original_part(live_and_frozen):
    source, reader, _, db = live_and_frozen
    source.materialize_single_override("00-WING", "DECAL")
    assert reader.get_part("00-WING")["PARTTYPE"] == "DECAL"
    db.set_override("00-WING", ticket_type="FAB")
    assert source.materialize_overrides(db) == 1
    db.set_part_lead_override("00-WING", 13)
    source.materialize_lead_times(db, part_number="00-wing")
    row = reader.get_part("00-WING")
    assert (row["PARTNO"], row["PARTTYPE"], row["RAW_PARTTYPE"]) == (" 00-WiNg ", "FAB", "PURCHASED")
    assert source.get_part("00-WING")["lead_days"] == 13
    source.materialize_lead_times(db)
    assert source.get_part("00-WING")["lead_days"] == 13
    source.materialize_bom_classifications({"00-BASE": "WELD"}, source_time="older")
    assert reader.get_part("00-BASE")["PARTTYPE"] != "WELD"
    source.materialize_bom_classifications({"00-BASE": "WELD"}, source_time=reader.get_snapshot_time())
    assert reader.get_part("00-BASE")["PARTTYPE"] == "WELD"


def test_lookup_reuses_indexes_and_legacy_read_only_files_keep_their_schema(live_and_frozen):
    from pcmrp.snapshot import _number_filter

    source, reader, _, _ = live_and_frozen
    for table, key, number in (
        ("partmast", "partno", "00-BASE"),
        ("bom", "bomno", "00-BASE"),
        ("bom", "partno", "00-WING"),
    ):
        lookup = _number_filter(table, key, 1)
        plan = [
            row[-1]
            for row in source.conn.execute(f"EXPLAIN QUERY PLAN SELECT * FROM {table} WHERE {lookup}", (number,))
        ]
        assert any(f"SEARCH {table} USING INDEX" in row for row in plan), plan
        assert any(f"idx_{table}_{key}_aliases" in row for row in plan), plan
        source.conn.execute(f"DROP INDEX idx_{table}_{key}_aliases")
    source.conn.commit()
    version = source.conn.execute("PRAGMA schema_version").fetchone()[0]
    assert reader.get_part("00-wing")["PARTNO"] == " 00-WiNg "
    assert len(reader.get_bom_components("00-base")) == 3
    assert len(reader.get_bom_parents("00-Wing")) == 3
    assert source.conn.execute("PRAGMA schema_version").fetchone()[0] == version


def test_non_ascii_keys_match_an_exact_snapshot_without_rewriting_source(live_and_frozen):
    source, reader, _, _ = live_and_frozen
    originals = ("\t00-Ñandú ", " 00-π ", "A\t1", " 00-ß ")
    source.conn.executemany("INSERT INTO partmast (partno) VALUES (?)", [(key,) for key in originals])
    source.conn.commit()
    for spelling in originals:
        assert reader.get_part(spelling.strip().upper())["PARTNO"] == spelling
    assert reader.get_part("00-πX") is None
    assert reader.get_part("A1") is None


def test_retained_lookups_reuse_spellings_without_missing_a_later_refresh(live_and_frozen):
    source, reader, _, _ = live_and_frozen
    for table, key in (("partmast", "partno"), ("bom", "bomno")):
        source.conn.execute(f"DROP INDEX idx_{table}_{key}_aliases")
    source.conn.commit()
    index_reads = []
    reader.snapshot.conn.set_trace_callback(lambda sql: index_reads.append(sql) if "GLOB" in sql.upper() else None)
    try:
        for _ in range(8):
            assert reader.get_part(" 00-wing")["PARTNO"] == " 00-WiNg "
            assert len(reader.get_bom_components("00-base")) == 3
        assert len(index_reads) <= 2
        source.conn.execute("UPDATE partmast SET partno = '00-wing  ' WHERE partno = ' 00-WiNg '")
        source.conn.execute("UPDATE bom SET bomno = '00-BASE '")
        source.conn.commit()
        assert reader.get_part(" 00-wing")["PARTNO"] == "00-wing  "
        assert [line["BOMNO"] for line in reader.get_bom_components("00-base")] == ["00-BASE "] * 3
    finally:
        reader.snapshot.conn.set_trace_callback(None)


def test_unassigned_original_key_cannot_hide_the_rest_of_inventory(live_and_frozen):
    original, _, _, db = live_and_frozen
    original.conn.execute("INSERT INTO partmast (partno, descript) VALUES (NULL, 'no number')")
    original.conn.commit()
    db.set_override("00-WING", ticket_type="DECAL")
    with closing(SnapshotReader(original.db_path, db.path).snapshot) as attached:
        resolved = dict(attached.conn.execute("SELECT partno, parttype FROM partmast_v"))
        assert resolved[" 00-WiNg "] == "DECAL"
        assert resolved[None] is None
    attached_reader = SnapshotReader(original.db_path, db.path)
    with closing(attached_reader.snapshot):
        assert {row["PARTNO"] for row in attached_reader.get_all_parts()} == {" 00-BaSe ", " 00-WiNg "}


def test_blank_padded_key_still_connects_plate_to_its_fabricated_parent(tmp_path):
    raw = {
        "PARTMAST": [
            {"PARTNO": " 00-BoOm ", "PART_ASSY": "A", "DESCRIPT": "Boom"},
            {"PARTNO": " 00-PlAtE ", "PART_ASSY": "P", "DESCRIPT": "PLATE 1/2"},
        ],
        "BOM": [{"BOMNO": "00-BOOM", "PARTNO": "00-plate", "ITEMNO": "01", "QTYPER": 1}],
        "SALES": [],
    }
    with closing(SnapshotReader(str(tmp_path / "example.db")).snapshot) as snapshot:
        snapshot.full_load(SanitizedPlanningReader(raw, tmp_path / "offline"))
        assert snapshot.get_part("00-BOOM")["parttype"] == "FAB"
        assert snapshot.get_part("00-PLATE")["parttype"] == "PURCHASED"


@pytest.mark.parametrize("incomplete", ["get_bom_components_batch", "get_parts_batch"])
def test_partial_prefetch_is_not_evidence_of_missing_material(live_and_frozen, monkeypatch, incomplete):
    from book_builder.bom_exploder import BomExploder

    _, reader, _, _ = live_and_frozen
    expected = BomExploder(reader).explode_descriptive("00-BASE")
    monkeypatch.setattr(reader, incomplete, lambda keys: {})
    actual = BomExploder(reader).explode_descriptive("00-BASE")
    assert [n.qty_per for n in expected] == [2, 3, 1]
    assert actual == expected
