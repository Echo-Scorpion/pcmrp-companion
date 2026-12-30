"""Background resources must stop before their databases close."""

import threading
from unittest.mock import Mock, patch

import pytest

from book_builder.main import IPCHandler


def test_handler_close_stops_timer_and_prevents_rescheduling(tmp_path):
    handler = IPCHandler(
        db_path=str(tmp_path / "local.db"),
        snapshot_db_path=str(tmp_path / "snapshot.db"),
    )
    timer = handler._pcmrp_snapshot._refresh_timer
    try:
        handler.close()
        assert timer is not None
        assert not timer.is_alive()
        with patch.object(handler.snapshot, "full_load") as load:
            handler._pcmrp_snapshot._auto_refresh_tick()
        load.assert_not_called()
        handler._pcmrp_snapshot.start()
        assert handler._pcmrp_snapshot._refresh_timer is None
        handler.close()  # Repeated shutdown is harmless.
    finally:
        if timer:
            timer.cancel()
            timer.join(timeout=2)


def test_failed_postgres_start_closes_owned_pool():
    # Placeholder-rewrite tests deliberately reload this module; resolve the
    # constructor and patched pool from the same current module instance.
    from pcmrp.postgres import PostgresManager

    pool = Mock()
    with (
        patch("pcmrp.postgres.ConnectionPool", return_value=pool),
        patch.object(PostgresManager, "run_migrations", side_effect=RuntimeError("fixture failure")),
    ):
        with pytest.raises(RuntimeError, match="fixture failure"):
            PostgresManager("synthetic-unused-dsn")
    pool.close.assert_called_once()


def test_watcher_follows_environment_configured_and_rebound_sources(tmp_path):
    paths = [tmp_path / name for name in ("initial", "rebound", "configured")]
    for path in paths:
        path.mkdir()
    with patch.object(IPCHandler, "_emit_stderr_event") as emit:
        handler = IPCHandler(pcmrp_data_path=str(paths[0]), db_path=str(tmp_path / "local.db"))
        try:
            handler.handle_set_config({"key": "pcmrp_path", "value": str(paths[1])})
            handler._local_db.set_config("pcmrp_path", str(paths[2]))
            handler.reader = None
            handler._require_reader()
            assert [call.args for call in emit.call_args_list if call.args[0] == "source_path"] == [
                ("source_path", {"path": str(path.resolve())}) for path in paths
            ]
        finally:
            handler.close()


def test_close_waits_for_inflight_refresh_before_closing_database(tmp_path):
    handler = IPCHandler(
        db_path=str(tmp_path / "local.db"),
        snapshot_db_path=str(tmp_path / "snapshot.db"),
    )
    handler._pcmrp_snapshot._refresh_timer.cancel()
    entered = threading.Event()
    release = threading.Event()
    database_closed = threading.Event()
    handler.reader = Mock()

    def load(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        assert not database_closed.is_set()
        return {}

    with (
        patch.object(handler.snapshot, "full_load", side_effect=load),
        patch.object(handler._pcmrp_snapshot, "_validate_refresh_tables"),
        patch.object(handler.snapshot, "materialize_overrides"),
        patch.object(handler.snapshot, "materialize_lead_times"),
        patch.object(handler.db, "close", side_effect=database_closed.set),
    ):
        handler._pcmrp_snapshot._refresh_timer = threading.Timer(0, handler._pcmrp_snapshot._auto_refresh_tick)
        handler._pcmrp_snapshot._refresh_timer.start()
        assert entered.wait(5)
        observations = []

        def release_during_close():
            if handler._closed.wait(5):
                observations.append(not database_closed.is_set())
            release.set()

        releaser = threading.Thread(target=release_during_close)
        releaser.start()
        try:
            handler.close()  # Module SQLite connections belong to this thread.
        finally:
            release.set()
            releaser.join(timeout=5)
        assert observations == [True]
        assert not releaser.is_alive()
        assert database_closed.is_set()
        assert handler._pcmrp_snapshot._refresh_timer is None
    handler.db.close()
