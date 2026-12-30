"""Lead-time materialization preserves exact keys and avoids unchanged writes."""

from types import SimpleNamespace

from pcmrp.snapshot import SnapshotManager


def test_materialization_preserves_mixed_case_keys_and_skips_unchanged_rows(tmp_path):
    snapshot = SnapshotManager(str(tmp_path / "snapshot.db"))
    snapshot.init_schema()
    snapshot.conn.executemany(
        "INSERT INTO partmast (partno, parttype, ltime) VALUES (?, ?, ?)",
        [("mixed-Part", "WELD", 8), ("TYPE", "WELD", 0), ("GLOBAL", "", 0)],
    )
    snapshot.conn.commit()
    db = SimpleNamespace(
        list_part_lead_overrides=lambda: [{"part_number": "MIXED-PART", "lead_days": 12}],
        list_part_types=lambda: [{"name": "WELD", "default_lead_time_days": 7}],
    )
    snapshot.materialize_lead_times(db)
    values = dict(snapshot.conn.execute("SELECT partno, lead_days FROM partmast"))
    assert values == {"mixed-Part": 12, "TYPE": 7, "GLOBAL": 5}
    changes = snapshot.conn.total_changes
    snapshot.materialize_lead_times(db)
    assert snapshot.conn.total_changes == changes
    snapshot.close()

def test_bom_classification_does_not_invalidate_unchanged_snapshot(tmp_path):
    snapshot = SnapshotManager(str(tmp_path / 'snapshot.db'))
    snapshot.init_schema()
    snapshot.conn.execute("INSERT INTO partmast (partno, parttype) VALUES ('mixed-Part', 'WELD')")
    snapshot.conn.commit()
    before = snapshot.conn.total_changes
    snapshot.materialize_bom_classifications({'MIXED-PART': 'WELD'})
    assert snapshot.conn.total_changes == before
    snapshot.materialize_bom_classifications({'MIXED-PART': 'FAB'})
    assert snapshot.conn.execute("SELECT parttype FROM partmast WHERE partno='mixed-Part'").fetchone()[0] == 'FAB'
    snapshot.close()
