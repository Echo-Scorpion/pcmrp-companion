"""Source publication and observation history must recover independently."""

import json
import threading
from contextlib import contextmanager
from uuid import uuid4

import pytest

from pcmrp.db import LocalDB
from pcmrp.snapshot import SnapshotManager
from tests.test_document_publication import publication_backends  # noqa: F401
from tests.test_production_planning_baseline import SanitizedPlanningReader


@pytest.fixture
def observation_source(publication_backends, tmp_path):  # noqa: F811
    backend, external = publication_backends
    path = str(tmp_path / "source.db")
    snapshot = SnapshotManager(path)
    snapshot.init_schema()
    reader = SanitizedPlanningReader(
        {"PARTMAST": [{"PARTNO": "OBS-PART", "PART_ASSY": "P", "ONHAND": 10}], "BOM": [], "SALES": []},
        tmp_path / "synthetic-source",
    )
    snapshot.full_load(reader, changes_db=backend)
    reader._tables["PARTMAST"][0]["ONHAND"] = 17
    try:
        yield snapshot, reader, backend, external
    finally:
        snapshot.close()


@contextmanager
def reject_history(backend):
    if isinstance(backend, LocalDB):
        backend.execute(
            "CREATE TRIGGER reject_observation BEFORE INSERT ON inventory_changes "
            "BEGIN SELECT RAISE(FAIL, 'synthetic history failure'); END"
        )
    else:
        with backend._mgr.connection() as conn:
            conn.execute(
                "CREATE FUNCTION reject_observation() RETURNS trigger LANGUAGE plpgsql AS $$ "
                "BEGIN RAISE EXCEPTION 'synthetic history failure'; END $$"
            )
            conn.execute(
                "CREATE TRIGGER reject_observation BEFORE INSERT ON inventory_changes "
                "FOR EACH ROW EXECUTE FUNCTION reject_observation()"
            )
    try:
        yield
    finally:
        # A failed legacy SQLite insert leaves its writer transaction open.
        if isinstance(backend, LocalDB):
            backend.conn.rollback()
            backend.execute("DROP TRIGGER reject_observation")
        else:
            with backend._mgr.connection() as conn:
                conn.execute("DROP TRIGGER reject_observation ON inventory_changes")
                conn.execute("DROP FUNCTION reject_observation()")


def test_published_delta_recovers_after_history_failure_and_restart(observation_source):
    snapshot, reader, backend, _external = observation_source
    with reject_history(backend):
        try:
            snapshot.full_load(reader, changes_db=backend)
        except Exception as exc:
            assert "synthetic history failure" in str(exc)
        assert snapshot.get_part("OBS-PART")["onhand"] == 17
        assert backend.get_inventory_history("OBS-PART") == []
    restarted = SnapshotManager(snapshot.db_path)
    restarted.init_schema()
    try:
        restarted.full_load(reader, changes_db=backend)
        restarted.full_load(reader, changes_db=backend)
    finally:
        restarted.close()
    history = backend.get_inventory_history("OBS-PART")
    assert [(row["old_value"], row["new_value"], row["delta"]) for row in history] == [(10, 17, 7)]


def test_history_failure_reports_actual_publication(observation_source):
    snapshot, reader, backend, _external = observation_source
    with reject_history(backend):
        result = snapshot.full_load(reader, changes_db=backend)
    assert result["publication_state"] == "published"
    assert result["observation_status"] == "pending"
    assert "synthetic history failure" in result["observation_error"]
    assert snapshot.get_part("OBS-PART")["onhand"] == 17


def test_pruning_failure_does_not_erase_successful_publication(observation_source, monkeypatch):
    snapshot, reader, backend, _external = observation_source

    def fail_pruning(*args, **kwargs):
        raise OSError("synthetic pruning failure")

    with monkeypatch.context() as patcher:
        patcher.setattr(backend, "prune_inventory_changes", fail_pruning)
        result = snapshot.full_load(reader, changes_db=backend)
    assert result["publication_state"] == "published"
    assert result["observation_status"] == "applied"
    assert result["observation_maintenance_error"] == "synthetic pruning failure"
    snapshot.full_load(reader, changes_db=backend)
    assert len(backend.get_inventory_history("OBS-PART")) == 1


@pytest.mark.parametrize("boundary", ["stage", "publication", "history"])
@pytest.mark.parametrize("committed", [False, True])
def test_commit_failure_reconciles_exact_publication(observation_source, monkeypatch, boundary, committed):
    snapshot, reader, backend, _ = observation_source
    target, name = {
        "stage": (backend, "stage_inventory_observation"),
        "publication": (SnapshotManager, "_commit_publication"),
        "history": (backend, "finish_inventory_observation"),
    }[boundary]
    original = getattr(target, name)

    def interrupted(*args, **kwargs):
        if committed:
            original(*args, **kwargs)
        raise OSError(f"synthetic {boundary} acknowledgement failure")

    with monkeypatch.context() as patcher:
        patcher.setattr(target, name, interrupted)
        if boundary == "stage" or (boundary == "publication" and not committed):
            with pytest.raises(OSError, match="acknowledgement failure"):
                snapshot.full_load(reader, changes_db=backend)
            assert snapshot.get_part("OBS-PART")["onhand"] == 10
        else:
            result = snapshot.full_load(reader, changes_db=backend)
            assert result["publication_state"] == "published"
            assert snapshot.get_part("OBS-PART")["onhand"] == 17
    # A restart can recover history without accessing DBFs, then refresh safely.
    with restarted_snapshot(snapshot) as restarted:
        assert restarted.recover_observations(backend)["observation_status"] == "applied"
        restarted.full_load(reader, changes_db=backend)
        restarted.full_load(reader, changes_db=backend)
    history = backend.get_inventory_history("OBS-PART")
    assert [(row["old_value"], row["new_value"], row["delta"]) for row in history] == [(10, 17, 7)]
    assert backend.pending_inventory_observations(snapshot.observation_origin) == []


@contextmanager
def restarted_snapshot(snapshot):
    restarted = SnapshotManager(snapshot.db_path, observation_origin=snapshot.observation_origin)
    restarted.init_schema()
    try:
        yield restarted
    finally:
        restarted.close()


def test_process_exit_after_source_commit_recovers_without_source(observation_source, monkeypatch):
    snapshot, reader, backend, _ = observation_source
    commit = SnapshotManager._commit_publication

    def exit_after_commit(writer):
        commit(writer)
        raise SystemExit("synthetic process exit")

    with monkeypatch.context() as patcher:
        patcher.setattr(SnapshotManager, "_commit_publication", exit_after_commit)
        with pytest.raises(SystemExit):
            snapshot.full_load(reader, changes_db=backend)
    assert snapshot.get_part("OBS-PART")["onhand"] == 17
    assert backend.get_inventory_history("OBS-PART") == []
    with restarted_snapshot(snapshot) as restarted:
        assert restarted.recover_observations(backend)["observation_status"] == "applied"
        assert restarted.recover_observations(backend)["observation_status"] == "applied"
    assert len(backend.get_inventory_history("OBS-PART")) == 1


def test_rebuilt_cache_does_not_guess_or_discard_unknown_publication(observation_source, tmp_path):
    snapshot, reader, backend, _ = observation_source
    with reject_history(backend):
        snapshot.full_load(reader, changes_db=backend)
    pending = backend.pending_inventory_observations(snapshot.observation_origin)
    replacement = SnapshotManager(str(tmp_path / "rebuilt.db"), observation_origin=snapshot.observation_origin)
    replacement.init_schema()
    try:
        result = replacement.full_load(reader, changes_db=backend)
        assert result["publication_state"] == "blocked"
        assert "publication is unknown" in result["observation_error"]
        assert replacement.get_part("OBS-PART") is None
        assert backend.pending_inventory_observations(snapshot.observation_origin) == pending
    finally:
        replacement.close()
    assert snapshot.recover_observations(backend)["observation_status"] == "applied"
    assert len(backend.get_inventory_history("OBS-PART")) == 1


def test_recover_prior_delta_before_reading_next_source_change(observation_source):
    snapshot, reader, backend, _ = observation_source
    with reject_history(backend):
        snapshot.full_load(reader, changes_db=backend)
        reader._tables["PARTMAST"][0]["ONHAND"] = 21
        blocked = snapshot.full_load(reader, changes_db=backend)
    assert blocked["publication_state"] == "blocked"
    assert snapshot.get_part("OBS-PART")["onhand"] == 17
    snapshot.full_load(reader, changes_db=backend)
    history = backend.get_inventory_history("OBS-PART")
    assert sorted((row["old_value"], row["new_value"], row["delta"]) for row in history) == [(10, 17, 7), (17, 21, 4)]


def test_other_origin_and_pending_evidence_survive_pruning(observation_source):
    snapshot, reader, backend, _ = observation_source
    replica, publication = snapshot._observation_publication()
    batch = {
        "batch_id": uuid4().hex,
        "origin_id": "another-device",
        "replica_id": replica,
        "prior_publication_id": publication,
        "snapshot_time": "2020-01-01T00:00:00",
        "changes_json": json.dumps([["OTHER", "onhand", 1, 4, 3, "2020-01-01T00:00:00"]]),
    }
    backend.stage_inventory_observation(batch)
    backend.execute("UPDATE inventory_observation_batches SET created_at='2020-01-01 00:00:00'")
    snapshot.full_load(reader, changes_db=backend)
    backend.prune_inventory_changes()
    assert len(backend.pending_inventory_observations("another-device")) == 1
    assert backend.get_inventory_history("OTHER") == []
    assert len(backend.get_inventory_history("OBS-PART")) == 1
    backend.finish_inventory_observation(batch["batch_id"], published=False)
    backend.prune_inventory_changes()
    assert len(backend.execute("SELECT * FROM inventory_observation_batches WHERE origin_id='another-device'")) == 1
    backend.execute(
        "UPDATE inventory_observation_batches SET finished_at='2020-01-01 00:00:00' WHERE origin_id='another-device'"
    )
    backend.prune_inventory_changes()
    assert backend.execute("SELECT * FROM inventory_observation_batches WHERE origin_id='another-device'") == []


def test_old_batch_lost_history_ack_retains_receipt_until_recovery(observation_source, monkeypatch):
    snapshot, reader, backend, _ = observation_source
    stage = backend.stage_inventory_observation
    finish = backend.finish_inventory_observation

    def stage_old(batch):
        stage(batch)
        backend.execute("UPDATE inventory_observation_batches SET created_at='2020-01-01 00:00:00'")

    def lose_ack(*args, **kwargs):
        finish(*args, **kwargs)
        raise OSError("synthetic history acknowledgement lost")

    with monkeypatch.context() as patcher:
        patcher.setattr(backend, "stage_inventory_observation", stage_old)
        patcher.setattr(backend, "finish_inventory_observation", lose_ack)
        result = snapshot.full_load(reader, changes_db=backend)
    assert result["observation_status"] == "pending"
    pending_id = snapshot.pending_observation_id()
    assert backend.get_inventory_observation(pending_id)["state"] == "applied"
    backend.execute("UPDATE inventory_observation_batches SET finished_at='2020-01-01 00:00:00'")
    backend.prune_inventory_changes()
    assert backend.get_inventory_observation(pending_id)["state"] == "applied"
    assert backend.get_inventory_observation(pending_id)["acknowledged_at"] is None
    assert snapshot.recover_observations(backend)["observation_status"] == "applied"
    assert snapshot.pending_observation_id() is None
    assert backend.get_inventory_observation(pending_id)["acknowledged_at"] is not None
    backend.prune_inventory_changes()
    assert backend.get_inventory_observation(pending_id) is not None
    assert len(backend.get_inventory_history("OBS-PART")) == 1


def test_acknowledgement_failure_does_not_duplicate_applied_history(observation_source, monkeypatch):
    snapshot, reader, backend, _ = observation_source
    acknowledge = backend.acknowledge_inventory_observations
    calls = []

    def lose_ack(*args, **kwargs):
        acknowledge(*args, **kwargs)
        calls.append(True)
        raise OSError("synthetic retention acknowledgement lost")

    with monkeypatch.context() as patcher:
        patcher.setattr(backend, "acknowledge_inventory_observations", lose_ack)
        result = snapshot.full_load(reader, changes_db=backend)
    assert calls and result["publication_state"] == "published"
    assert result["observation_status"] == "pending"
    assert snapshot.pending_observation_id() is None
    assert len(backend.get_inventory_history("OBS-PART")) == 1
    assert snapshot.recover_observations(backend)["observation_status"] == "applied"
    snapshot.full_load(reader, changes_db=backend)
    assert len(backend.get_inventory_history("OBS-PART")) == 1


def test_competing_recovery_waits_for_source_publisher(observation_source, monkeypatch):
    snapshot, reader, backend, _ = observation_source
    staged, release = threading.Event(), threading.Event()
    original = backend.stage_inventory_observation
    outcomes, errors = [], []

    def pause_staged(batch):
        original(batch)
        staged.set()
        assert release.wait(5)

    def publish():
        try:
            outcomes.append(snapshot.full_load(reader, changes_db=backend))
        except BaseException as exc:
            errors.append(exc)

    def recover():
        try:
            with restarted_snapshot(snapshot) as restarted:
                outcomes.append(restarted.recover_observations(backend))
        except BaseException as exc:
            errors.append(exc)

    monkeypatch.setattr(backend, "stage_inventory_observation", pause_staged)
    publisher = threading.Thread(target=publish)
    publisher.start()
    assert staged.wait(5)
    recovery = threading.Thread(target=recover)
    recovery.start()
    try:
        assert backend.pending_inventory_observations(snapshot.observation_origin)
    finally:
        release.set()
        publisher.join(10)
        recovery.join(10)
    assert not errors
    assert len(outcomes) == 2
    assert all(result["observation_status"] == "applied" for result in outcomes)
    assert len(backend.get_inventory_history("OBS-PART")) == 1


def test_fallback_database_cannot_advance_published_pending_batch(observation_source, tmp_path):
    snapshot, reader, backend, _ = observation_source
    with reject_history(backend):
        snapshot.full_load(reader, changes_db=backend)
    fallback = LocalDB(str(tmp_path / "unrelated-fallback.db"))
    try:
        reader._tables["PARTMAST"][0]["ONHAND"] = 23
        assert snapshot.full_load(reader)["publication_state"] == "blocked"
        result = snapshot.full_load(reader, changes_db=fallback)
        assert result["publication_state"] == "blocked"
        assert "Reconnect the database" in result["observation_error"]
        assert snapshot.get_part("OBS-PART")["onhand"] == 17
        assert fallback.get_inventory_history("OBS-PART") == []
        snapshot.full_load(reader, changes_db=backend)
        assert snapshot.get_part("OBS-PART")["onhand"] == 23
        assert sorted(row["delta"] for row in backend.get_inventory_history("OBS-PART")) == [6, 7]
    finally:
        fallback.close()
