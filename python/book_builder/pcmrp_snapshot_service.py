"""Own current-runtime source refresh, replica reads and their lifecycle."""

import json
import logging
import threading
from collections.abc import Callable
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from book_builder.source_refresh import SourceRefresh
from pcmrp.db import DatabaseBackend, LocalDB
from pcmrp.reader import PcmrpReader
from pcmrp.snapshot import SnapshotManager
from pcmrp.snapshot_reader import SnapshotReader

logger = logging.getLogger("sidecar")


class PcmrpSnapshot:
    """Manage the replica while borrowing the active Companion backend.

    Refresh producers stop before callers release borrowed readers. Call close
    after those callers have drained. Storage, publication and offline behavior
    remain the existing current-runtime implementation; this owner does not
    establish a transaction across PCMRP files and Companion configuration.
    """

    def __init__(
        self,
        *,
        snapshot_db_path: str,
        local_db: LocalDB,
        get_backend: Callable[[], DatabaseBackend],
        emit_event: Callable[[str, dict], None],
        on_refreshed: Callable[[], None],
    ):
        self._local_db = local_db
        self._get_backend = get_backend
        self._emit_event = emit_event
        self._on_refreshed = on_refreshed
        # Companion resolution follows the selected backend, never a second
        # implicit override read from the device's settings database.
        origin = local_db.get_config("inventory_observation_origin")
        if not origin:
            origin = uuid4().hex
            local_db.set_config("inventory_observation_origin", origin)
        self.snapshot = SnapshotManager(snapshot_db_path, observation_origin=origin)
        self.snapshot.init_schema()
        self.reader = SnapshotReader(snapshot_db_path)
        self.source: PcmrpReader | None = None
        self.offline = False
        self._observation_status = {"observation_status": "applied"}
        self._refresh_lock = threading.Lock()
        self._timer_lock = threading.Lock()
        self._close_lock = threading.Lock()
        self._closed = threading.Event()
        self._readers_closed = False
        self._source_refresh = SourceRefresh(self.refresh)
        self._refresh_interval = int(get_backend().get_config("refresh_interval_seconds") or "60")
        self._refresh_timer: threading.Timer | None = None

    @contextmanager
    def read(self):
        """Borrow the reader pinned to one committed source generation."""
        if self._readers_closed:
            raise RuntimeError("Snapshot readers are closed")
        with self.reader.planning_read():
            yield self.reader

    @contextmanager
    def pause_refresh(self):
        """Exclude refresh writers during existing backend handoff/migration."""
        with self._refresh_lock:
            yield

    def bind_source(self, path: str) -> None:
        """Retain current source binding and notify the desktop file watcher."""
        self.source = PcmrpReader(path)
        self._emit_event("source_path", {"path": str(Path(path).resolve())})

    def require_source(self) -> None:
        if self.source is None:
            path = self._local_db.get_config("pcmrp_path")
            if not path:
                raise RuntimeError("PCMRP data path not configured. Use Settings to set the PCMRP data path.")
            self.bind_source(path)

    @staticmethod
    def _validate_refresh_tables(stats: dict) -> None:
        required = SnapshotManager.REQUIRED_TABLES
        missing = set(required.intersection(str(name).upper() for name in stats.get("missing_tables", [])))
        if stats.get("source_replacement_incomplete"):
            missing.update(stats.get("missing_tables", []))
        if missing:
            raise FileNotFoundError(f"Required PCMRP tables unavailable: {', '.join(sorted(missing))}")

    def refresh(self, *, background: bool = False) -> dict:
        """Refresh synchronously or start the existing bounded background job."""
        if self._closed.is_set():
            raise RuntimeError("Snapshot refresh is closed")
        self.require_source()
        if background:
            return self._source_refresh.start()
        with self._refresh_lock:
            if self._closed.is_set():
                raise RuntimeError("Snapshot refresh is closed")
            return self._refresh_source()

    def _refresh_source(self) -> dict:
        # A refresh must not share the request thread's SQLite history connection.
        backend = self._get_backend()
        owned_backend = None
        try:
            if isinstance(backend, LocalDB):
                owned_backend = backend.open_connection()
            stats = self.snapshot.full_load(self.source, changes_db=owned_backend or backend)
            self._observation_status = {
                key: value
                for key, value in stats.items()
                if key.startswith("observation_") or key == "publication_state"
            }
            if stats.get("publication_state") == "blocked":
                return {**stats, "offline": self.offline}
            self._validate_refresh_tables(stats)
            self.offline = False
            self._on_refreshed()
            self._emit_event("snapshot-updated", {"last_load": self.snapshot.get_snapshot_time()})
            return {**stats, "offline": False}
        except (FileNotFoundError, OSError) as exc:
            self.offline = True
            return {**self.snapshot.record_counts(), "offline": True, "error": str(exc)}
        except Exception:
            self.offline = True
            raise
        finally:
            if owned_backend:
                owned_backend.close()

    def status(self, refresh_id: str | None = None) -> dict:
        if self._readers_closed:
            raise RuntimeError("Snapshot readers are closed")
        result = {
            "last_load": self.snapshot.get_snapshot_time(),
            "is_stale": self.snapshot.is_stale(),
            "record_counts": self.snapshot.record_counts(),
            "offline": self.offline,
            **self._observation_status,
        }
        if refresh_id:
            result["refresh"] = self._source_refresh.status(refresh_id)
        return result

    def recover_observations(self):
        self._observation_status = self.snapshot.recover_observations(self._get_backend())
        return self._observation_status

    def require_observations_settled(self):
        result = self.recover_observations()
        if result["observation_status"] == "pending":
            raise RuntimeError(
                "Database change is paused until inventory observation recovery completes: "
                + result["observation_error"]
            )

    def prepare_backend_change(self, candidate):
        """Preserve pending evidence, allowing a return to its owning backend."""
        try:
            self.require_observations_settled()
        except Exception:
            pending = self.snapshot.pending_observation_id()
            receipt = candidate.get_inventory_observation(pending) if pending else None
            if not receipt or receipt["origin_id"] != self.snapshot.observation_origin:
                raise RuntimeError("The selected database does not hold the pending observation") from None
            recovered = self.snapshot.recover_observations(candidate)
            if recovered["observation_status"] != "applied":
                raise RuntimeError(recovered["observation_error"]) from None
            self._observation_status = recovered

    def start(self) -> None:
        """Start periodic refresh after the application has wired its consumers."""
        with self._timer_lock:
            if self._refresh_timer:
                self._refresh_timer.cancel()
            if self._closed.is_set() or self._refresh_interval <= 0:
                self._refresh_timer = None
                return
            self._refresh_timer = threading.Timer(self._refresh_interval, self._auto_refresh_tick)
            self._refresh_timer.daemon = True
            self._refresh_timer.start()

    def _auto_refresh_tick(self) -> None:
        if self._closed.is_set():
            return
        if not self._refresh_lock.acquire(blocking=False):
            self.start()
            return
        try:
            if self._closed.is_set():
                return
            if self.source:
                stats = self._refresh_source()
                if stats.get("offline"):
                    raise OSError(stats.get("error", "Source unavailable"))
                self._validate_refresh_tables(stats)
                logger.info(
                    json.dumps({"event": "auto_refresh", "stats": stats, "interval_seconds": self._refresh_interval})
                )
        except Exception as exc:
            self.offline = True
            logger.error(json.dumps({"event": "auto_refresh_error", "error": str(exc)}))
        finally:
            self._refresh_lock.release()
            self.start()

    def stop_refresh(self) -> None:
        """Drain producers, leaving readers available to in-flight consumers."""
        with self._timer_lock:
            self._closed.set()
            timer = self._refresh_timer
            self._refresh_timer = None
            if timer:
                timer.cancel()
        if timer and timer is not threading.current_thread():
            timer.join()
        self._source_refresh.close()
        # Also wait for a synchronous refresh already inside its critical section.
        with self._refresh_lock:
            pass

    def close(self) -> None:
        """Release both owned replica connections after consumers have drained."""
        with self._close_lock:
            if self._readers_closed:
                return
            self.stop_refresh()
            self.snapshot.close()
            self.reader.snapshot.close()
            self._readers_closed = True
