"""The Snapshot owner preserves publication, borrowed state and shutdown."""

import sqlite3
import threading
from unittest.mock import patch

import pytest

from book_builder.pcmrp_snapshot_service import PcmrpSnapshot
from pcmrp.db import LocalDB
from tests.test_inventory_observation_recovery import reject_history
from tests.test_production_planning_baseline import SanitizedPlanningReader


@pytest.fixture
def snapshot_owner(tmp_path):
    db = LocalDB(str(tmp_path / "local.db"))
    db.set_config("refresh_interval_seconds", "0")
    events = []
    refreshed = []
    backend = [db]
    owner = PcmrpSnapshot(
        snapshot_db_path=str(tmp_path / "snapshot.db"),
        local_db=db,
        get_backend=lambda: backend[0],
        emit_event=lambda name, payload: events.append((name, payload)),
        on_refreshed=lambda: refreshed.append(True),
    )
    owner.source = SanitizedPlanningReader(
        {"PARTMAST": [{"PARTNO": "TEST", "ONHAND": 2}], "BOM": [], "SALES": []},
        tmp_path / "synthetic",
    )
    try:
        yield owner, db, backend, events, refreshed
    finally:
        owner.close()
        db.close()


def test_refresh_status_and_reader_use_one_owned_replica(snapshot_owner):
    owner, db, _, events, refreshed = snapshot_owner
    result = owner.refresh()
    assert result["partmast"] == 1
    assert result["offline"] is False
    with owner.read() as reader:
        assert reader.get_part("test")["ONHAND"] == 2
        assert reader.cache_token() == reader.cache_token()
    status = owner.status()
    assert status["record_counts"]["partmast"] == 1
    assert status["last_load"]
    assert status["offline"] is False
    assert events[-1] == ("snapshot-updated", {"last_load": status["last_load"]})
    assert refreshed == [True]
    owner.close()
    assert db.get_config("refresh_interval_seconds") == "0", "The backend is borrowed, not owned"
    with pytest.raises(RuntimeError, match="closed"):
        owner.refresh()
    with pytest.raises(RuntimeError, match="closed"):
        owner.status()
    with pytest.raises(RuntimeError, match="closed"):
        with owner.read():
            pytest.fail("A closed owner cannot lend readers")


def test_refresh_uses_replaced_backend_and_closes_only_its_owned_connection(snapshot_owner, tmp_path):
    owner, db, backend, _, _ = snapshot_owner
    other = LocalDB(str(tmp_path / "other.db"))
    try:
        other.set_override("TEST", ticket_type="FAB")
        backend[0] = other
        refresh_connection = other.open_connection()
        with patch.object(other, "open_connection", return_value=refresh_connection):
            owner.refresh()
        with pytest.raises(sqlite3.ProgrammingError, match="closed"):
            refresh_connection.conn.execute("SELECT 1")
        # Materialization uses the current backend, and its main connection survives.
        assert owner.snapshot.conn.execute("SELECT parttype FROM partmast WHERE partno='TEST'").fetchone()[0] == "FAB"
        assert other.list_overrides()[0]["ticket_type"] == "FAB"
        assert db.list_overrides() == []
    finally:
        backend[0] = db
        other.close()


@pytest.mark.parametrize("error", [OSError("missing source"), ValueError("invalid source")])
def test_refresh_failure_preserves_last_good_and_reports_failure(snapshot_owner, error):
    owner, _, _, events, refreshed = snapshot_owner
    owner.refresh()
    before = owner.status()
    events.clear()
    refreshed.clear()
    with patch.object(owner.snapshot, "full_load", side_effect=error):
        if isinstance(error, OSError):
            result = owner.refresh()
            assert result["offline"] is True
            assert result["error"] == "missing source"
        else:
            with pytest.raises(ValueError, match="invalid source"):
                owner.refresh()
    assert owner.status()["last_load"] == before["last_load"]
    assert owner.status()["offline"] is True
    assert owner.reader.get_part("TEST")["ONHAND"] == 2
    assert not events and not refreshed


def test_stop_drains_background_refresh_before_closing_readers(snapshot_owner):
    owner, db, _, _, _ = snapshot_owner
    owner.refresh()
    entered, release, stopped = (threading.Event() for _ in range(3))
    load = owner.source._load_table

    def blocked(table):
        if table == "BOM":
            entered.set()
            assert release.wait(5)
        return load(table)

    with patch.object(owner.source, "_load_table", side_effect=blocked):
        refresh_id = owner.refresh(background=True)["refresh_id"]
        assert entered.wait(5)
        assert owner.status(refresh_id)["refresh"]["running"] is True

        def stop():
            owner.stop_refresh()
            stopped.set()

        worker = threading.Thread(target=stop)
        worker.start()
        try:
            assert owner._closed.wait(5)
            assert not stopped.is_set()
            assert db.get_config("refresh_interval_seconds") == "0"
            assert owner.reader.get_part("TEST")["ONHAND"] == 2
        finally:
            release.set()
            worker.join(5)
        assert stopped.is_set()
    assert owner.status(refresh_id)["refresh"]["running"] is False
    # Stopping producers does not close readers still borrowed by document jobs.
    assert owner.reader.get_part("TEST")["ONHAND"] == 2
    owner.close()


def test_read_scope_keeps_old_generation_until_exit(snapshot_owner):
    owner, _, _, _, _ = snapshot_owner
    owner.refresh()
    with owner.read() as reader:
        before = reader.cache_token()
        assert reader.get_part("TEST")["ONHAND"] == 2
        owner.source._tables["PARTMAST"][0]["ONHAND"] = 7
        owner.refresh()
        assert reader.get_part("TEST")["ONHAND"] == 2
        assert reader.cache_token() == before
    with owner.read() as reader:
        assert reader.get_part("TEST")["ONHAND"] == 7
        assert reader.cache_token() != before


def test_observation_failure_keeps_published_reads_online_and_blocks_only_next_refresh(snapshot_owner):
    owner, db, _, events, refreshed = snapshot_owner
    owner.refresh()
    owner.source._tables["PARTMAST"][0]["ONHAND"] = 7
    with reject_history(db):
        result = owner.refresh()
        assert result["offline"] is False
        assert result["observation_status"] == "pending"
        assert owner.status()["publication_state"] == "published"
        assert owner.reader.get_part("TEST")["ONHAND"] == 7
        events.clear()
        refreshed.clear()
        owner.source._tables["PARTMAST"][0]["ONHAND"] = 9
        result = owner.refresh()
        assert result["publication_state"] == "blocked"
        assert result["offline"] is False
        assert owner.status()["publication_state"] == "blocked"
        assert owner.reader.get_part("TEST")["ONHAND"] == 7
        assert not events and not refreshed
        with pytest.raises(RuntimeError, match="Database change is paused"):
            owner.require_observations_settled()
    owner.require_observations_settled()
    owner.refresh()
    assert owner.reader.get_part("TEST")["ONHAND"] == 9
    assert sorted(row["delta"] for row in db.get_inventory_history("TEST")) == [2, 5]
