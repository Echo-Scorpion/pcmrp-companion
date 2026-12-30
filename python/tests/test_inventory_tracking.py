"""Test inventory change tracking table and operations."""


def test_inventory_changes_table_exists(tmp_path):
    from pcmrp.db import LocalDB

    db = LocalDB(str(tmp_path / "test.db"))
    cols = {row[1] for row in db.conn.execute("PRAGMA table_info(inventory_changes)").fetchall()}
    assert "part_number" in cols
    assert "field" in cols
    assert "old_value" in cols
    assert "new_value" in cols
    assert "delta" in cols
    assert "snapshot_time" in cols


def test_record_inventory_change(tmp_path):
    from pcmrp.db import LocalDB

    db = LocalDB(str(tmp_path / "test.db"))
    db.record_inventory_changes_batch([("TEST001", "onhand", 10.0, 15.0, 5.0, "2026-02-12T10:00:00")])
    changes = db.get_inventory_history("TEST001")
    assert len(changes) == 1
    assert changes[0]["delta"] == 5.0


def test_prune_old_changes(tmp_path):
    from pcmrp.db import LocalDB

    db = LocalDB(str(tmp_path / "test.db"))
    # Insert an old record
    db.conn.execute(
        "INSERT INTO inventory_changes (part_number, field, old_value, new_value, delta, snapshot_time, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, datetime('now', '-100 days'))",
        ("OLD001", "onhand", 10.0, 5.0, -5.0, "2026-01-01T00:00:00"),
    )
    db.conn.commit()
    db.prune_inventory_changes(retention_days=90)
    changes = db.get_inventory_history("OLD001")
    assert len(changes) == 0


def test_snapshot_records_diffs_on_reload(tmp_path):
    """full_load should record inventory changes when quantities change."""
    from pcmrp.db import LocalDB
    from pcmrp.snapshot import SnapshotManager

    db = LocalDB(str(tmp_path / "overrides.db"))
    sm = SnapshotManager(str(tmp_path / "snapshot.db"))
    sm.init_schema()

    # First load: baseline
    class Reader1:
        def _load_table(self, name):
            if name == "PARTMAST":
                return [
                    {
                        "PARTNO": "X001",
                        "DESCRIPT": "Widget",
                        "PART_ASSY": "P",
                        "ONHAND": 100,
                        "ONORDER": 50,
                        "AVAIL": 50,
                        "LOCATE": "",
                        "UOM": "EA",
                        "MINQTY": 0,
                        "PARTTYPE": "",
                        "COMMENT": "",
                        "MODEL_NO": "",
                        "REV_LEVEL": "",
                        "LTIME": 0,
                    }
                ]
            return []

    sm.full_load(Reader1(), changes_db=db)

    # Second load: quantities changed
    class Reader2:
        def _load_table(self, name):
            if name == "PARTMAST":
                return [
                    {
                        "PARTNO": "X001",
                        "DESCRIPT": "Widget",
                        "PART_ASSY": "P",
                        "ONHAND": 90,
                        "ONORDER": 60,
                        "AVAIL": 50,
                        "LOCATE": "",
                        "UOM": "EA",
                        "MINQTY": 0,
                        "PARTTYPE": "",
                        "COMMENT": "",
                        "MODEL_NO": "",
                        "REV_LEVEL": "",
                        "LTIME": 0,
                    }
                ]
            return []

    sm.full_load(Reader2(), changes_db=db)

    history = db.get_inventory_history("X001")
    fields_changed = {h["field"] for h in history}
    assert "onhand" in fields_changed  # 100 -> 90
    assert "onorder" in fields_changed  # 50 -> 60
    # avail didn't change (50 -> 50), so it should NOT be recorded
    assert "avail" not in fields_changed
