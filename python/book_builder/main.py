#!/usr/bin/env python3
"""
JSON-RPC IPC Protocol Handler for Aerial Book Builder Sidecar.

Protocol:
  Request:  {"id": 1, "method": "ping", "params": {}}
  Response: {"id": 1, "result": "pong"}
  Error:    {"id": 1, "error": {"code": -1, "message": "..."}}

Each request and response is one JSON line.
"""

import functools
import json
import logging
import os
import sys
import tempfile
import time
import uuid
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

try:
    import orjson

    _USE_ORJSON = True
except ImportError:
    _USE_ORJSON = False

# Lightweight imports (always needed)
# Heavy imports are lazy-loaded in their handlers to reduce startup time:
# - book_builder.bom_exploder (BomExploder)
# - book_builder.book_assembler (reportlab + pypdf)
# - book_builder.printer (triggers pythonnet CLR ~1-2s)
from book_builder.path_utils import sanitize_path_component
from book_builder.pcmrp_snapshot_service import PcmrpSnapshot
from book_builder.production_catalog import ProductionCatalog
from book_builder.production_planning_service import ProductionPlanning
from book_builder.production_selections import ProductionSelections
from pcmrp.db import LOCAL_CONFIG_KEYS, DatabaseBackend, LocalDB, create_backend
from pcmrp.lead_time import resolve_lead_time
from pcmrp.models import BomNode
from pcmrp.reader import PcmrpReader
from pcmrp.source_dates import parse_source_date, ship_status

# ---------------------------------------------------------------------------
# Core IPC application


def _with_source_snapshot(method):
    """Keep a consumer on captured source and Companion inputs without live reads."""

    @functools.wraps(method)
    def read(self, *args, **kwargs):
        context = {
            "handle_explode_bom": "Book Builder",
            "_plan_book_unit_trees": "Book Builder",
            "handle_get_production_orders_data": "Production Orders",
            "_plan_production_order_items": "Production Orders",
        }.get(method.__name__)
        with self._production_planning.operation(self._capture_production_planning_snapshot, context=context):
            return method(self, *args, **kwargs)

    return read


class IPCHandler:
    """Handles JSON-RPC requests over stdin/stdout."""

    def __init__(
        self,
        pcmrp_data_path: str | None = None,
        db_path: str = "data/overrides.db",
        snapshot_db_path: str | None = None,
        db_connection_string: str | None = None,
    ):
        """Initialize the IPC handler.

        Args:
            pcmrp_data_path: Path to PCMRP .dbf data directory. If None,
                methods requiring PCMRP data will raise an error.
            db_path: Path to the local SQLite database for overrides/config.
            snapshot_db_path: Path to the SQLite snapshot database. If None,
                defaults to data/snapshot.db next to overrides.db.
            db_connection_string: Optional database connection string. When set
                to a ``postgresql://`` or ``host=...`` string the backend uses
                PostgreSQL via psycopg 3. Otherwise falls back to SQLite at
                *db_path*.
        """
        self._pending_pg_migration_message: str | None = None
        self.handlers = {
            "ping": self.handle_ping,
            "file_exists": self.handle_file_exists,
            "explode_bom": self.handle_explode_bom,
            "generate_make_report": self.handle_generate_make_report,
            "get_config": self.handle_get_config,
            "set_config": self.handle_set_config,
            "set_override": self.handle_set_override,
            "set_overrides_batch": self.handle_set_overrides_batch,
            "open_folder": self.handle_open_folder,
            "list_drawings": self.handle_list_drawings,
            "refresh_data": self.handle_refresh_data,
            "get_snapshot_status": self.handle_get_snapshot_status,
            "search_assemblies": self.handle_search_assemblies,
            "get_production_orders_data": self.handle_get_production_orders_data,
            "list_part_types": self.handle_list_part_types,
            "add_part_type": self.handle_add_part_type,
            "reorder_part_types": self.handle_reorder_part_types,
            "update_part_type": self.handle_update_part_type,
            "delete_part_type": self.handle_delete_part_type,
            "list_printers": self.handle_list_printers,
            "print_document": self.handle_print_document,
            "get_default_printer": self.handle_get_default_printer,
            "deliver_individual_work_orders": self.handle_deliver_individual_work_orders,
            "deliver_production_book": self.handle_deliver_production_book,
            "get_production_document_delivery": self.handle_get_production_document_delivery,
            "get_production_document_job": self.handle_get_production_document_job,
            "cancel_production_document_job": self.handle_cancel_production_document_job,
            "cancel_production_book_remaining": self.handle_cancel_production_book_remaining,
            "retry_production_document_job": self.handle_retry_production_document_job,
            "reprint_production_document_job": self.handle_reprint_production_document_job,
            "reconnect_database": self.handle_reconnect_database,
            "open_file": self.handle_open_file,
            "get_inventory_part_planning": self.handle_get_inventory_part_planning,
            "get_where_used": self.handle_get_where_used,
            "get_app_status": self.handle_get_app_status,
            "list_print_jobs": self.handle_list_print_jobs,
            "validate_aerial": self.handle_validate_aerial,
            "preflight_check": self.handle_preflight_check,
            "copy_file": self.handle_copy_file,
            "log_event": self.handle_log_event,
            "log_error": self.handle_log_error,
            "get_inventory_history": self.handle_get_inventory_history,
            "get_so_selector_data": self.handle_get_so_selector_data,
            "get_aerials_using_part": self.handle_get_aerials_using_part,
            "get_override_history": self.handle_get_override_history,
            "detect_pcmrp_path": self.handle_detect_pcmrp_path,
            "validate_pg_connection": self.handle_validate_pg_connection,
            "run_migration": self.handle_run_migration,
            "list_users": self.handle_list_users,
            "add_user": self.handle_add_user,
            "update_user": self.handle_update_user,
            "deactivate_user": self.handle_deactivate_user,
            "reactivate_user": self.handle_reactivate_user,
            "update_user_preferences": self.handle_update_user_preferences,
            "get_user_preferences": self.handle_get_user_preferences,
            "get_user_print_settings": self.handle_get_user_print_settings,
            "update_user_print_settings": self.handle_update_user_print_settings,
            "query_inventory": self.handle_query_inventory,
            "get_filter_values": self.handle_get_filter_values,
            "set_part_lead_override": self.handle_set_part_lead_override,
            "delete_part_lead_override": self.handle_delete_part_lead_override,
        }

        # Initialize the database backend (PostgreSQL or SQLite)
        # Always keep a local SQLite for local_config keys (E10-S8)
        os.makedirs(os.path.dirname(db_path) or ".", exist_ok=True)
        self._local_db = LocalDB(db_path)
        pending_db_connection_string = db_connection_string
        self.db: DatabaseBackend = self._local_db

        # Initialize snapshot
        if not snapshot_db_path:
            snapshot_db_path = os.path.join(os.path.dirname(db_path) or ".", "snapshot.db")
        self._pcmrp_snapshot = PcmrpSnapshot(
            snapshot_db_path=snapshot_db_path,
            local_db=self._local_db,
            get_backend=lambda: self.db,
            emit_event=lambda name, payload: self._emit_stderr_event(name, payload),
            on_refreshed=self._snapshot_refreshed,
        )
        if pcmrp_data_path:
            self._pcmrp_snapshot.bind_source(pcmrp_data_path)
        self._production_planning = ProductionPlanning(snapshot_reader=self.snap_reader, db=self.db)
        self._production_catalog = self._create_production_catalog()
        self._production_order_plan_cache: dict[
            tuple[str, tuple[str, ...], tuple[str, ...], bool],
            tuple[dict[str, Any], list[dict[str, Any]]],
        ] = {}
        self._book_plan_cache: dict[
            tuple[str, tuple[str, ...], tuple[str, ...]],
            tuple[dict[str, Any], dict[str, Decimal]],
        ] = {}

        # Initialize write queue for offline operation (E10-S5)
        from pcmrp.write_queue import WriteQueue

        self._write_queue = WriteQueue()
        self._queueable_writes = {"set_override", "set_config", "set_part_lead_override", "delete_part_lead_override"}

        # Job worker — created lazily, started on first print/queue request
        self._job_worker = None
        self._production_operations = None
        self._production_documents = None

        import threading

        self._close_lock = threading.Lock()
        self._closed = threading.Event()

        # LISTEN thread for real-time cross-user sync (E10-S6)
        self._listen_thread: threading.Thread | None = None
        self._listen_stop = threading.Event()
        try:
            from pcmrp.postgres import PostgresBackend

            if pending_db_connection_string:
                try:
                    self._connect_postgres_backend(pending_db_connection_string)
                except Exception:
                    self._replace_backend(self._local_db)
            else:
                self._try_connect_postgres()

            if isinstance(self.db, PostgresBackend) and (
                self._listen_thread is None or not self._listen_thread.is_alive()
            ):
                self._start_listen_thread()
        except ImportError:
            pass  # psycopg not installed; skip PostgreSQL listener

        self._pcmrp_snapshot.recover_observations()
        self._pcmrp_snapshot.start()
        self._resume_durable_print_jobs()

    def _try_connect_postgres(self) -> bool:
        """Build connection string from local db_* config keys and connect."""
        from psycopg.conninfo import make_conninfo

        host = self._local_db.get_config("db_host")
        if not host:
            return False
        port = self._local_db.get_config("db_port", "5432")
        dbname = self._local_db.get_config("db_name", "pcmrp")
        user = self._local_db.get_config("db_user", "postgres")
        password = self._local_db.get_config("db_password", "")
        conninfo = make_conninfo(host=host, port=port, dbname=dbname, user=user, password=password)
        try:
            return self._connect_postgres_backend(conninfo)
        except Exception:
            self._replace_backend(self._local_db)
            return False

    def _replace_backend(self, candidate) -> None:
        """Release the previous listener/pool before installing another backend."""
        previous = self.db
        if previous is candidate:
            return
        try:
            self._pcmrp_snapshot.prepare_backend_change(candidate)
        except Exception:
            if candidate is not self._local_db:
                candidate.close()
            raise
        if self._listen_thread is not None:
            self._listen_stop.set()
            self._listen_thread.join(timeout=4)
            if self._listen_thread.is_alive():
                if candidate is not self._local_db:
                    candidate.close()
                raise RuntimeError("Database listener is still finishing; retry reconnect")
            self._listen_thread = None
        self.db = candidate
        self._production_planning = ProductionPlanning(snapshot_reader=self.snap_reader, db=candidate)
        self._production_catalog = self._create_production_catalog()
        # Classified Report rows can differ even when canonical input hashes
        # agree across backends. Rebuild all retained consumer projections.
        self._production_order_plan_cache.clear()
        self._book_plan_cache.clear()
        self._production_operations = None
        self._production_documents = None
        if previous is not self._local_db:
            previous.close()

    def _connect_postgres_backend(self, conninfo: str) -> bool:
        """Connect core persistence to the configured PostgreSQL database."""
        from pcmrp.postgres import PostgresBackend

        candidate = create_backend(conninfo)
        self._pending_pg_migration_message = None
        if isinstance(candidate, PostgresBackend):
            handoff = self._migration_handoff()
            if handoff.get("state") == "pending":
                receipt = candidate.get_config(f"profile_migration:{handoff.get('migration_id', '')}")
                if receipt != "complete":
                    candidate.close()
                    self._pending_pg_migration_message = "The migration commit is unverified on this database. Printing remains paused until its outcome is verified."
                    return False
                self._local_db.set_config("db_migration_handoff", json.dumps({**handoff, "state": "complete"}))
            core_tables = (
                "overrides",
                "override_history",
                "jobs",
                "inventory_changes",
                "inventory_observation_batches",
                "part_lead_overrides",
            )
            local_rows = sum(
                self._local_db.execute(f"SELECT COUNT(*) AS count FROM {table}")[0]["count"] for table in core_tables
            )
            shared_rows = sum(
                candidate.execute(f"SELECT COUNT(*) AS count FROM {table}")[0]["count"]
                for table in (*core_tables, "users")
            )
            if not shared_rows and (local_rows or self._local_db.has_unmigrated_settings(candidate)):
                candidate.close()
                self._replace_backend(self._local_db)
                self._pending_pg_migration_message = "Local profile data has not been migrated to this empty PostgreSQL database. Run migration before switching."
                return False
        self._replace_backend(candidate)
        if isinstance(self.db, PostgresBackend) and (self._listen_thread is None or not self._listen_thread.is_alive()):
            self._start_listen_thread()
        return True

    def _ensure_job_worker(self):
        """Lazily create and start the print-job worker on first use."""
        if self._migration_in_progress or self._local_prints_transferred():
            return
        if self._job_worker is not None:
            worker_thread = self._job_worker._thread
            if worker_thread is not None and worker_thread.is_alive():
                return
            self._job_worker = None
        from book_builder.job_worker import PrintJobWorker

        self._job_worker = PrintJobWorker(
            self.db,
            self._execute_print_job,
        )
        self._job_worker.start()

    def _resume_durable_print_jobs(self) -> None:
        """Resume pending work and reconcile interrupted spool jobs on startup."""
        jobs = self.db.execute(
            "SELECT id FROM jobs WHERE type = 'print_document' AND status IN ('pending', 'running') LIMIT 1"
        )
        if jobs:
            self._ensure_job_worker()

    def _create_production_catalog(self) -> ProductionCatalog:
        return ProductionCatalog(
            snapshot=self._pcmrp_snapshot,
            planning=self._production_planning,
            db=self.db,
            resolve_data_subdir=self._resolve_data_subdir,
        )

    def _get_production_documents(self):
        """Return generation ownership with the current source and backend."""
        from book_builder.production_documents import ProductionDocuments

        module = getattr(self, "_production_documents", None)
        if module is None:
            module = ProductionDocuments(
                snapshot=self._pcmrp_snapshot,
                db=self.db,
                planning=self._production_planning,
                resolve_output_dir=self._resolve_output_dir,
                catalog=self._production_catalog,
                make_run_dir=self._make_run_dir,
                resolve_templates_path=self._resolve_templates_path,
                resolve_book_units=self._resolve_book_units,
                plan_book_unit_trees=self._plan_book_unit_trees,
                plan_production_order_items=self._plan_production_order_items,
                report_inputs=self._production_order_inputs,
            )
            self._production_documents = module
        return module

    def _get_production_operations(self):
        """Return the current-runtime Production Operations module."""
        if self._local_prints_transferred():
            raise RuntimeError(
                "This profile's document jobs were transferred to PostgreSQL or await migration verification. Reconnect before creating or submitting documents."
            )
        from book_builder.production_operations import ProductionOperations

        module = getattr(self, "_production_operations", None)
        if module is None:
            module = ProductionOperations(
                db=self.db,
                packet_builder=self.handle_generate_work_order_packet,
                book_builder=self._get_production_documents().generate_production_book,
                start_print_worker=self._ensure_job_worker,
                packet_preparer=self._get_production_documents().prepare_individual_work_orders,
                prepared_packet_renderer=self._get_production_documents().render_prepared_work_orders,
                book_preparer=self._get_production_documents().prepare_production_book,
                prepared_book_renderer=self._get_production_documents().render_prepared_book,
                report_preparer=self._get_production_documents().prepare_make_report,
                prepared_report_renderer=self._get_production_documents().render_prepared_report,
            )
            self._production_operations = module
        return module

    def _local_prints_transferred(self) -> bool:
        """A migrated local queue must never resume as a fallback copy."""
        return self.db is self._local_db and bool(self._local_db.get_config("db_migration_handoff"))

    def _migration_handoff(self) -> dict:
        stored = self._local_db.get_config("db_migration_handoff", "")
        if not stored:
            return {}
        try:
            parsed = json.loads(stored)
        except ValueError:
            return {"state": stored}
        return parsed if isinstance(parsed, dict) else {"state": stored}

    def _start_listen_thread(self):
        """Start the background LISTEN thread for PostgreSQL notifications."""
        import threading

        self._listen_stop.clear()
        self._listen_thread = threading.Thread(target=self._listen_loop, daemon=True, name="pg-listen")
        self._listen_thread.start()

    def _listen_loop(self):
        """Background LISTEN loop -- reconnects with backoff on failure."""
        _log = logging.getLogger("sidecar.listen")
        channels = [
            "overrides_changed",
            "part_types_changed",
        ]
        backoff_delays = [1.0, 2.0, 5.0, 10.0]
        retry_count = 0

        while not self._listen_stop.is_set():
            listen_conn = None
            try:
                from pcmrp.postgres import PostgresBackend

                if not isinstance(self.db, PostgresBackend):
                    return
                listen_conn = self.db.manager.listen(*channels)
                _log.info("LISTEN thread connected on channels: %s", channels)
                self._emit_stderr_event("listen_status", {"connected": True})
                retry_count = 0  # Reset on successful connection

                while not self._listen_stop.is_set():
                    for notify in listen_conn.notifies(timeout=0.5):
                        if self._listen_stop.is_set():
                            break
                        try:
                            payload = json.loads(notify.payload) if notify.payload else {}
                        except (json.JSONDecodeError, TypeError):
                            payload = {"raw": notify.payload}
                        self._emit_stderr_event(
                            "db_change",
                            {
                                "channel": notify.channel,
                                "payload": payload,
                            },
                        )

            except Exception as exc:
                _log.warning("LISTEN thread error: %s", exc)
                self._emit_stderr_event("listen_status", {"connected": False, "error": str(exc)})
            finally:
                if listen_conn:
                    try:
                        listen_conn.close()
                    except Exception:
                        pass

            # Reconnect with exponential backoff (1s, 2s, 5s, 10s max)
            if self._listen_stop.is_set():
                return
            delay = backoff_delays[min(retry_count, len(backoff_delays) - 1)]
            _log.info("LISTEN reconnecting in %.0fs (attempt %d)", delay, retry_count + 1)
            self._listen_stop.wait(delay)
            retry_count += 1

    def _emit_stderr_event(self, event_type: str, payload: dict):
        """Write a structured JSON event to stderr for the Rust frontend."""
        event = {"type": event_type, "payload": payload}
        sys.stderr.write(json.dumps(event) + "\n")
        sys.stderr.flush()

    # Compatibility data access for retained Book/preflight/configuration callers.
    @property
    def snapshot(self):
        return self._pcmrp_snapshot.snapshot

    @property
    def snap_reader(self):
        return self._pcmrp_snapshot.reader

    @property
    def reader(self) -> PcmrpReader | None:
        return self._pcmrp_snapshot.source

    @reader.setter
    def reader(self, value: PcmrpReader | None) -> None:
        self._pcmrp_snapshot.source = value

    def _snapshot_refreshed(self) -> None:
        self._production_catalog.invalidate_drawings()

    def close(self):
        """Stop background work before closing the handler's owned databases."""
        import threading

        with self._close_lock:
            if self._closed.is_set():
                return
            self._closed.set()
            self._pcmrp_snapshot.stop_refresh()
            if self._job_worker:
                self._job_worker.stop()
                worker = self._job_worker._thread
                if worker and worker is not threading.current_thread():
                    worker.join()
            if self._listen_thread:
                self._listen_stop.set()
                self._listen_thread.join(timeout=3)
            self._pcmrp_snapshot.close()
            self.db.close()
            if self._local_db is not self.db:
                self._local_db.close()

    def _resolve_output_dir(self, params: dict[str, Any]) -> str:
        """Resolve the output directory from the fallback chain.

        Priority: params["output_path"] -> db config "output_path" -> ~/Desktop/AerialBooks
        """
        output_path = params.get("output_path", "")
        if not output_path:
            output_path = self._local_db.get_config("output_path", "")
        if not output_path:
            output_path = os.path.join(os.path.expanduser("~"), "Desktop", "AerialBooks")
        return output_path

    def _make_run_dir(self, base_dir: str, serial: str) -> str:
        """Create a unique timestamped folder, preserving earlier job artifacts."""
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        safe_serial = sanitize_path_component(serial)
        os.makedirs(base_dir, exist_ok=True)
        return tempfile.mkdtemp(prefix=f"{safe_serial}_{timestamp}_", dir=base_dir)

    def _require_reader(self):
        """Ensure the PCMRP reader is available, trying config if env var wasn't set."""
        self._pcmrp_snapshot.require_source()

    def handle_request(self, method: str, params: dict[str, Any]) -> Any:
        """
        Dispatch a request to the appropriate handler.

        On connection failure for queueable write methods, the operation is
        enqueued locally for replay on reconnection (E10-S5).

        Args:
            method: The RPC method name.
            params: The method parameters.

        Returns:
            The result from the handler.

        Raises:
            KeyError: If the method is not found.
        """
        if method not in self.handlers:
            raise KeyError(f"Unknown method: {method}")
        try:
            result = self.handlers[method](params)
            # Successful call -- if we were offline, try replaying queue
            if self._pcmrp_snapshot.offline and method in self._queueable_writes:
                self._pcmrp_snapshot.offline = False
                self._emit_db_status()
                self._replay_write_queue()
            return result
        except Exception as exc:
            exc_name = type(exc).__name__
            if exc_name in ("OperationalError", "InterfaceError", "ConnectionError"):
                if method in self._queueable_writes:
                    ok = self._write_queue.enqueue(method, params)
                    self._pcmrp_snapshot.offline = True
                    self._emit_db_status()
                    if ok:
                        return {"queued": True, "queue_count": self._write_queue.count}
                    else:
                        raise RuntimeError("Write queue full -- cannot accept more offline operations") from None
            raise

    def _emit_db_status(self):
        """Emit a db-status event to stderr for the frontend."""
        self._emit_stderr_event(
            "db_status",
            {
                "online": not self._pcmrp_snapshot.offline,
                "queue_count": self._write_queue.count,
            },
        )

    def _replay_write_queue(self):
        """Replay queued writes after reconnection."""
        if self._write_queue.count == 0:
            return
        _log = logging.getLogger("sidecar")

        def _executor(method: str, params: dict[str, Any]):
            handler_fn = self.handlers.get(method)
            if handler_fn:
                handler_fn(params)
            else:
                raise KeyError(f"Unknown method: {method}")

        result = self._write_queue.replay(_executor)
        _log.info("Write queue replay: %s", json.dumps(result))
        self._emit_stderr_event("write_queue_replay", result)
        self._emit_db_status()

    def handle_ping(self, params: dict[str, Any]) -> str:
        """Handle ping request."""
        return "pong"

    def _selection_owner(self):
        return ProductionSelections(self.snap_reader, self._production_planning)

    _unit_type_priority = staticmethod(ProductionSelections.unit_type_priority)

    _normalize_unit_types = staticmethod(ProductionSelections.normalize_unit_types)

    _filter_units_by_type = staticmethod(ProductionSelections.filter_units_by_type)

    _classify_sales_part = staticmethod(ProductionSelections.classify_sales_part)

    def _resolve_units_for_sales_orders(self, sales_orders: list[str]) -> list[dict]:
        return self._selection_owner().sales_order_units(sales_orders)

    def _resolve_units_from_aerial_ids(self, aerial_ids: list[str]) -> list[dict]:
        return self._selection_owner().root_units(aerial_ids)

    def _resolve_book_units(self, params: dict[str, Any]) -> list[dict]:
        return self._selection_owner().book_units(params)

    def _resolve_so_to_parts(self, sales_orders: list[str], unit_types: Any = None) -> list[str]:
        return self._selection_owner().sales_order_parts(sales_orders, unit_types)

    def _build_group_root_dict(self, partno: str, unit: dict[str, Any] | None = None) -> dict[str, Any]:
        """Build a synthetic root BomNode dict for grouped multi-unit BOM display."""
        part = self.snap_reader.get_part(partno) or {}
        unit = unit or {}
        description = str(unit.get("description", "")).strip() or str(part.get("DESCRIPT", "")).strip()
        model_no = str(part.get("MODEL_NO", "") or part.get("MODELNO", "")).strip()
        rev_level = str(part.get("REV_LEVEL", "") or part.get("REVLEVEL", "")).strip()
        on_hand = float(part.get("ONHAND", 0) or 0)
        on_order = float(part.get("ONORDER", 0) or 0)
        locate = str(part.get("LOCATE", "")).strip()
        uom = str(part.get("UOM", "")).strip()
        unit_type = str(unit.get("unit_type", "")).strip().lower()
        if unit_type == "part_order":
            ticket_type = "PURCHASED"
        elif unit_type == "decal":
            ticket_type = "DECAL"
        else:
            ticket_type = "ASSEMBLY"

        return {
            "part_number": partno,
            "description": description,
            "model_no": model_no,
            "rev_level": rev_level,
            "level": 0,
            "qty_per": 1.0,
            "qty_required": 1.0,
            "on_hand": on_hand,
            "on_order": on_order,
            "effective_available": on_hand,
            "part_assy": "A",
            "locate": locate,
            "uom": uom,
            "item_number": "ROOT",
            "refdesmemo": "",
            "net_needed": 0.0,
            "ticket_type": ticket_type,
            "is_override": False,
            "avail": on_hand,
            "system_demand": 0.0,
            "override_notes": "",
            "override_has_print": None,
            "override_print_file": "",
            "comment": "",
            "children": [],
        }

    @_with_source_snapshot
    def handle_explode_bom(self, params: dict[str, Any]) -> Any:
        """Handle explode_bom request.

        Params:
            aerials: list of part numbers to explode.
            sales_order: optional list of SO# strings (resolves to part numbers).
            unit_types: optional list of unit types (aerial/kit/part_order/decal).
            group_boms: optional bool; when true, wrap each exploded tree under a
                synthetic root node so each selected unit appears as its own BOM.

        Returns a list of BOM trees as dicts (one per aerial).
        """
        unit_types = self._normalize_unit_types(params.get("unit_types"))
        group_boms = bool(params.get("group_boms"))
        resolved_units = self._filter_units_by_type(self._resolve_book_units(params), unit_types)
        if not resolved_units:
            return []

        plan, planned_trees = self._plan_book_unit_trees(resolved_units)
        trees = []
        group_roots = []
        bom_classifications: dict[str, str] = {}
        for unit, tree in zip(resolved_units, planned_trees, strict=True):
            partno = str(unit.get("part_number", "")).strip()
            tree_dicts = [node.to_dict() for node in tree]
            if group_boms:
                root = self._build_group_root_dict(partno, unit)
                group_roots.append(root)
                root["children"] = tree_dicts
                trees.append([root])
            else:
                trees.append(tree_dicts)
            self._collect_bom_classifications(tree_dicts, bom_classifications)

        self._enrich_lead_times_tree([node for tree in trees for node in tree], group_roots=group_roots)

        # Preserve the existing derived-classification synchronization used by
        # Inventory. This updates only the local snapshot replica, never DBFs.
        if bom_classifications:
            overrides = self._load_override_map()
            for part_number in overrides:
                bom_classifications.pop(part_number, None)
            self.snapshot.materialize_bom_classifications(
                bom_classifications, source_time=self.snap_reader.get_snapshot_time()
            )

        logger.info(
            json.dumps(
                {
                    "event": "book_builder_planning",
                    "snapshot_id": plan["snapshot_id"],
                    "policy_version": plan["policy_version"],
                    "authoritative_path": "canonical",
                }
            )
        )

        return trees

    def _capture_production_planning_snapshot(self):
        """Compatibility adapter for Book/Report until their later extraction."""
        return self._production_planning.capture()

    @_with_source_snapshot
    def _plan_book_unit_trees(
        self,
        units: list[dict[str, Any]],
    ) -> tuple[dict[str, Any], list[list[BomNode]]]:
        """Return canonical planning plus document-ready BOM trees for Book Builder."""
        from book_builder.production_book_planning import plan_book_unit_trees

        try:
            return plan_book_unit_trees(
                self.snap_reader,
                self._capture_production_planning_snapshot(),
                units,
                plan_cache=self._book_plan_cache,
            )
        except Exception as exc:
            raise RuntimeError(f"Canonical Production Planning unavailable for Book Builder: {exc}") from exc

    def handle_generate_make_report(self, params: dict[str, Any]) -> Any:
        """Generate the canonical Report through its document owner."""
        if params.get("preparation_id"):
            return self._get_production_operations().render_prepared_report(params)
        return self._get_production_documents().generate_make_report(params)

    def handle_generate_work_order_packet(self, params: dict[str, Any]) -> Any:
        """Generate Individual Work Order packets through their document owner."""
        return self._get_production_documents().generate_individual_work_orders(params)

    # --- Phase 5.1 new handlers ---

    def handle_file_exists(self, params: dict[str, Any]) -> bool:
        """Check a saved print artifact before offering an explicit reprint."""
        path = params.get("path")
        return isinstance(path, str) and os.path.isfile(path)

    def handle_open_file(self, params: dict[str, Any]) -> Any:
        """Open a file with the system's default application.

        Params:
            path: filesystem path to open.
        """
        path = params.get("path")
        if not path or not os.path.exists(path):
            raise ValueError(f"File not found: {path}")
        os.startfile(path)
        return {"success": True}

    def handle_copy_file(self, params: dict[str, Any]) -> Any:
        """Copy a file from source to destination.

        Params:
            source: source file path.
            destination: destination file path.
        """
        import shutil

        source = params["source"]
        destination = params["destination"]
        shutil.copy2(source, destination)
        return {"success": True, "path": destination}

    def handle_log_event(self, params: dict[str, Any]) -> Any:
        """Log a frontend event to stderr (same stream as backend events).

        Params: any dict — written as-is to the structured log.
        """
        import logging

        event = dict(params)
        event.setdefault("event", "frontend_action")
        logging.getLogger("sidecar").info(json.dumps(event))
        return {"ok": True}

    def handle_log_error(self, params: dict[str, Any]) -> Any:
        """Log a frontend error to stderr.

        Params:
            component: component that threw the error
            error: error message
            stack: error stack trace
        """
        import logging

        logger = logging.getLogger("sidecar")
        logger.error(
            json.dumps(
                {
                    "event": "react_error",
                    "component": params.get("component", "unknown"),
                    "error": params.get("error", ""),
                    "stack": params.get("stack", ""),
                }
            )
        )
        return {"ok": True}

    def handle_get_inventory_history(self, params: dict[str, Any]) -> Any:
        """Return inventory change history for a part.

        Params:
            part_number: the part to look up.
            limit: max records to return (default 200).
        """
        part_number = params["part_number"]
        limit = params.get("limit", 200)
        return self.db.get_inventory_history(part_number, limit)

    @_with_source_snapshot
    def handle_get_so_selector_data(self, params: dict[str, Any]) -> Any:
        """Group current open Sales Orders from the PCMRP snapshot for core selection."""
        return self._so_selector_from_snapshot()

    def _so_selector_from_snapshot(self) -> dict:
        """Build SO selector data from snapshot sales orders."""
        from datetime import date

        raw = self.snap_reader.get_open_sales_orders()
        so_groups: dict[str, list[dict]] = {}
        for r in raw:
            so = str(r.get("SONO", "")).strip()
            if not so:
                continue
            so_groups.setdefault(so, []).append(r)

        today = date.today()
        orders = []
        for so, group in so_groups.items():
            line_items = []
            has_aerial = False
            has_kit = False
            first = group[0]

            for r in group:
                partno = str(r.get("PARTNO", "")).strip()
                desc = str(r.get("DESSION", "")).strip()
                unit_type = self._classify_sales_part(partno)
                has_aerial = has_aerial or unit_type == "aerial"
                has_kit = has_kit or unit_type == "kit"
                line_items.append(
                    {"partno": partno, "type": "part" if unit_type == "part_order" else unit_type, "description": desc}
                )

            if has_aerial and has_kit:
                order_type = "A+K"
            elif has_aerial:
                order_type = "A"
            elif has_kit:
                order_type = "K"
            else:
                order_type = "P"

            ship_date_str = str(first.get("DATEREQ", "")).strip() or None
            status = ship_status(parse_source_date(ship_date_str), today)
            customer = str(first.get("CUSTCORP", "")).strip()

            orders.append(
                {
                    "sales_order": so,
                    "order_type": order_type,
                    "customer": customer,
                    "ship_date": ship_date_str,
                    "status": status,
                    "description": str(first.get("DESSION", "")).strip(),
                    "line_items": line_items,
                }
            )

        return {"orders": orders}

    def handle_get_inventory_part_planning(self, params: dict[str, Any]) -> Any:
        return self._production_catalog.part_planning(params)

    def handle_get_where_used(self, params: dict[str, Any]) -> Any:
        return self._production_catalog.where_used(params)

    def handle_preflight_check(self, params: dict[str, Any]) -> Any:
        if params.get("document_type") == "production_orders_report":
            return self._get_production_operations().prepare_make_report(params)
        if "items" in params:
            return self._get_production_operations().prepare_individual_work_orders(params)
        if not params.get("aerials") and not params.get("sales_order"):
            return {"missing_drawings": []}
        return self._get_production_operations().prepare_production_book(params)

    def handle_get_app_status(self, params: dict[str, Any]) -> Any:
        """Return core source freshness without computing retired dashboards."""
        return {"snapshot": self.handle_get_snapshot_status({})}

    def _resolve_data_subdir(self, subdir: str) -> str | None:
        """Auto-discover a data subdirectory (e.g. 'drawings', 'templates').

        Searches in order:
          1. Next to overrides.db (AppData in release, may be repo/data in dev)
          2. data/<subdir> relative to cwd (repo root in dev mode)
        """
        # Check next to overrides.db
        abs_db = os.path.abspath(self._local_db.db_path)
        candidate = os.path.join(os.path.dirname(abs_db), subdir)
        if os.path.isdir(candidate):
            return candidate
        # Check data/<subdir> relative to cwd (repo root in dev mode)
        candidate = os.path.join("data", subdir)
        if os.path.isdir(candidate):
            return os.path.abspath(candidate)
        return None

    def _resolve_drawings_path(self, params: dict[str, Any] | None = None) -> str | None:
        return self._production_catalog.resolve_drawings_path(params)

    def _resolve_templates_path(self) -> str | None:
        """Resolve the templates directory from db config or auto-discovery.

        Checks in order:
          1. db config "templates_path"
          2. Auto-discover next to db or in data/templates/
        """
        templates_path = self.db.get_config("templates_path", "")
        if templates_path and os.path.isdir(templates_path):
            return templates_path
        return self._resolve_data_subdir("templates")

    def handle_list_drawings(self, params: dict[str, Any]) -> Any:
        return self._production_catalog.list_drawings(params)

    # --- Snapshot IPC methods ---

    def handle_refresh_data(self, params: dict[str, Any]) -> Any:
        """Refresh the owned replica through the existing IPC response contract."""
        return self._pcmrp_snapshot.refresh(background=bool(params.get("background")))

    def handle_get_snapshot_status(self, params: dict[str, Any]) -> Any:
        """Return source freshness and optional background refresh status."""
        return self._pcmrp_snapshot.status(params.get("refresh_id"))

    def handle_query_inventory(self, params: dict[str, Any]) -> Any:
        return self._production_catalog.query_inventory(params)

    def handle_get_filter_values(self, params: dict[str, Any]) -> Any:
        return self._production_catalog.filter_values(params)

    def handle_search_assemblies(self, params: dict[str, Any]) -> Any:
        return self._production_catalog.search_assemblies(params)

    # --- Reactive data methods (Issue #3) ---

    def _load_override_map(self) -> dict[str, str]:
        """Load all ticket_type overrides into a {PART_NUMBER: type_name} map."""
        overrides = self._production_planning.capture().configuration.list_overrides()
        return {o["part_number"].upper(): o["ticket_type"] for o in overrides if o.get("ticket_type")}

    def _enrich_lead_times(
        self,
        items: list[dict],
        pn_key: str = "part_number",
        type_key: str = "ticket_type",
        *,
        source_classified_items: list[dict] | None = None,
    ) -> None:
        """Add lead_days and lead_source to each item using the cascade:

        Part override > PCMRP ltime > Type default > 5-day global default.
        Mutates items in-place. Call inside the consumer's pinned source read.
        """
        capture = self._production_planning.capture()
        overrides = {o["part_number"].upper(): o["lead_days"] for o in capture.configuration.lead_overrides}
        type_defaults = {
            pt["name"].upper(): pt.get("default_lead_time_days", 0) for pt in capture.configuration.part_types
        }
        source_classified_ids = {id(item) for item in source_classified_items or []}
        # Inventory already carries the raw fact. Book/Report rows do not;
        # fetch their distinct parts together from this request's source view.
        missing_source = sorted(
            {
                (item.get(pn_key) or "").upper()
                for item in items
                if "ltime" not in item or id(item) in source_classified_ids
            }
            - {""}
        )
        source_parts = {number: capture.part_records.get(number, {}) for number in missing_source}
        resolved = self._production_planning.resolved_parts() if source_classified_ids else {}

        for item in items:
            pn = (item.get(pn_key) or "").upper()
            source_part = source_parts.get(pn, {})
            # Group headers show a unit label, not the part's classification.
            classification = (
                resolved.get(pn, {}).get("parttype") if id(item) in source_classified_ids else item.get(type_key)
            )
            tt = (classification or "").upper()
            pcmrp_lt = item.get("ltime", source_part.get("LTIME"))
            item["lead_days"], item["lead_source"] = resolve_lead_time(
                part_override=overrides.get(pn), pcmrp_lead=pcmrp_lt, type_default=type_defaults.get(tt)
            )

    @staticmethod
    def _collect_bom_classifications(nodes: list[dict], out: dict[str, str]) -> None:
        """Walk BOM tree dicts and collect {PARTNO_UPPER: TYPE_UPPER} pairs."""
        for node in nodes:
            pn = (node.get("part_number") or "").upper()
            tt = (node.get("ticket_type") or "").upper()
            if pn and tt and not node.get("is_override"):
                out[pn] = tt
            if node.get("children"):
                IPCHandler._collect_bom_classifications(node["children"], out)

    def _enrich_lead_times_tree(self, nodes: list[dict], *, group_roots: list[dict] | None = None) -> None:
        """Enrich all occurrences together without per-node source queries."""
        pending = list(nodes)
        items = []
        while pending:
            node = pending.pop()
            items.append(node)
            pending.extend(node.get("children") or [])
        self._enrich_lead_times(items, source_classified_items=group_roots)

    @_with_source_snapshot
    def handle_get_production_orders_data(self, params: dict[str, Any]) -> Any:
        """Return JSON rows for production orders table.

        Params:
            aerials: list of part numbers.
            sales_order: optional list of SO# strings (resolves to part numbers).
            unit_types: optional list of unit types (aerial/kit/part_order/decal).

        Demand, allocation, and To Make come from canonical Production Planning.
        The response retains the existing row contract and includes migration,
        policy, and freshness evidence at the top level.
        """
        inputs = self._production_order_inputs(params)
        aerial_parts = inputs["aerial_parts"]
        if not aerial_parts:
            return {"items": [], "aerial_count": 0}
        plan, items = inputs["plan"], inputs["items"]
        filter_status = params.get("filter_status", "all")
        part_types_filter = params.get("part_types", None)

        if filter_status == "needs_only":
            items = [i for i in items if i["net_needed"] > 0]

        # Apply part type filter
        if part_types_filter:
            items = [i for i in items if i.get("ticket_type") in part_types_filter]

        planning = {
            "mode": plan["mode"],
            "authoritative_path": plan["authoritative_path"],
            "writes_permitted": plan["writes_permitted"],
            "snapshot_id": plan["snapshot_id"],
            "as_of_date": plan["as_of_date"],
            "policy_version": plan["policy_version"],
            "freshness": {
                "last_load": self.snap_reader.get_snapshot_time(),
                "is_stale": self.snap_reader.is_stale(),
                "offline": self._pcmrp_snapshot.offline,
            },
        }
        logger.info(
            json.dumps(
                {
                    "event": "production_orders_planning",
                    "snapshot_id": plan["snapshot_id"],
                    "policy_version": plan["policy_version"],
                    "authoritative_path": "canonical",
                }
            )
        )
        return {
            "items": items,
            "aerial_count": len(aerial_parts),
            "planning": planning,
            "table_id": inputs["table_id"],
        }

    @_with_source_snapshot
    def _production_order_inputs(self, params: dict) -> dict:
        """One canonical row/source selection shared by the table and its Report."""
        return self._selection_owner().report_inputs(
            params,
            calculate=self._plan_production_order_items,
        )

    @_with_source_snapshot
    def _plan_production_order_items(
        self,
        aerial_parts: list[str],
        *,
        sales_orders: list[str] | None = None,
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        try:
            snapshot = self._capture_production_planning_snapshot()
            roots = tuple(str(part).strip().upper() for part in aerial_parts)
            normalized_sales_orders = tuple(
                str(sales_order).strip() for sales_order in sales_orders or [] if str(sales_order).strip()
            )
            cache_key = (
                snapshot.snapshot_id,
                roots,
                normalized_sales_orders,
            )
            cached = self._production_order_plan_cache.get(cache_key)
            if cached is not None:
                cached_plan, cached_items = cached
                return cached_plan, [dict(item) for item in cached_items]

            plan, items = self._production_planning.production_orders(
                aerial_parts,
                sales_orders=sales_orders,
            )
            if len(self._production_order_plan_cache) >= 32:
                self._production_order_plan_cache.clear()
            self._production_order_plan_cache[cache_key] = (
                plan,
                [dict(item) for item in items],
            )
            return plan, items
        except Exception as exc:
            raise RuntimeError(f"Canonical Production Planning unavailable for Production Orders: {exc}") from exc

    # --- Part type CRUD IPC ---

    def handle_list_part_types(self, params: dict[str, Any]) -> Any:
        return self.db.list_part_types()

    def handle_add_part_type(self, params: dict[str, Any]) -> Any:
        self.db.add_part_type(
            name=params["name"],
            color=params.get("color", "#9EA7AD"),
            description=params.get("description", ""),
            sort_order=params.get("sort_order", 99),
            is_work_order=params.get("is_work_order", False),
            show_in_production_orders=params.get("show_in_production_orders", False),
            show_in_shipout=params.get("show_in_shipout", False),
            default_lead_time_days=params.get("default_lead_time_days", 0),
        )
        return {"ok": True}

    def handle_reorder_part_types(self, params: dict[str, Any]) -> Any:
        self.db.reorder_part_types(params.get("expected"), params.get("ordered"))
        return {"ok": True}

    def handle_update_part_type(self, params: dict[str, Any]) -> Any:
        p = dict(params)
        name = p.pop("name")
        new_name = p.pop("new_name", None)
        if new_name:
            p["new_name"] = new_name.strip().upper()
        self.db.update_part_type(name, **p)
        return {"ok": True}

    def handle_delete_part_type(self, params: dict[str, Any]) -> Any:
        self.db.delete_part_type(params["name"])
        return {"ok": True}

    # --- Printing IPC methods ---

    def handle_list_printers(self, params: dict[str, Any]) -> Any:
        """Enumerate available printers with capabilities.

        Returns list of {name, is_default, supports_stapling}.
        """
        from book_builder.printer import list_printers

        return list_printers()

    def handle_get_default_printer(self, params: dict[str, Any]) -> Any:
        """Detect the Windows default printer and user Desktop path.

        Returns dict with 'printer_name' and 'output_path'.
        """
        from book_builder.printer import get_default_printer

        return get_default_printer()

    def handle_print_document(self, params: dict[str, Any]) -> Any:
        """Print a PDF document.

        Params:
            pdf_path: absolute path to PDF file.
            printer_name: name of the printer queue.
            copies: number of copies (default 1).
            staple_position: None, StapleTopLeft, StapleTopRight,
                StapleDualLeft, StapleDualTop.
            staple: master staple toggle (default True).

        Returns dict with 'success' and 'message'.
        """
        from book_builder.printer import print_document

        return print_document(
            pdf_path=params["pdf_path"],
            printer_name=params["printer_name"],
            copies=params.get("copies", 1),
            staple_position=params.get("staple_position", "None"),
            staple=params.get("staple", True),
        )

    def handle_deliver_individual_work_orders(self, params: dict[str, Any]) -> Any:
        """Generate and durably deliver selected Individual Work Orders."""
        return self._get_production_operations().deliver_individual_work_orders(params)

    def handle_deliver_production_book(self, params: dict[str, Any]) -> Any:
        """Generate and durably deliver a complete Production Book."""
        return self._get_production_operations().deliver_production_book(params)

    def handle_get_production_document_delivery(self, params: dict[str, Any]) -> Any:
        """Return a delivery outcome with its spool-job evidence."""
        return self._get_production_operations().get_delivery(params)

    def handle_get_production_document_job(self, params: dict[str, Any]) -> Any:
        """Return one spool job and its transition evidence."""
        return self._get_production_operations().get_job(params)

    def handle_cancel_production_document_job(self, params: dict[str, Any]) -> Any:
        """Cancel a Production Documents spool job before submission."""
        return self._get_production_operations().cancel_job(params)

    def handle_retry_production_document_job(self, params: dict[str, Any]) -> Any:
        """Retry the same failed spool job only when duplicate printing is ruled out."""
        return self._get_production_operations().retry_job(params)

    def handle_cancel_production_book_remaining(self, params: dict[str, Any]) -> Any:
        """Cancel the unclaimed remainder of one published Book delivery."""
        return self._get_production_operations().cancel_book_remaining(params)

    def handle_reprint_production_document_job(self, params: dict[str, Any]) -> Any:
        """Create an explicit, audited reprint from a completed spool job."""
        return self._get_production_operations().reprint_job(params)

    def _execute_print_job(self, data: dict) -> dict:
        """Execute a print job from the job worker queue."""
        from book_builder.printer import print_document

        result = print_document(
            pdf_path=data["pdf_path"],
            printer_name=data["printer_name"],
            copies=data.get("copies", 1),
            staple_position=data.get("staple_position", "None"),
            staple=data.get("staple", True),
            artifact=data.get("artifact"),
            require_artifact=True,
        )
        if not result.get("success"):
            error = RuntimeError(result.get("message", "Print failed"))
            error.print_result = result
            error.retry_safe = bool(result.get("retry_safe", False))
            error.submission_state = result.get("submission_state", "unknown")
            error.spool_job_id = result.get("spool_job_id")
            raise error
        return result

    def handle_list_print_jobs(self, params: dict[str, Any]) -> Any:
        """List print jobs with optional status filtering.

        Params:
            status: optional status filter.
            limit: max results (default 50).

        Returns list of job dicts.
        """
        return self.db.list_jobs(
            job_type="print_document",
            status=params.get("status"),
            limit=params.get("limit", 50),
        )

    # --- Schedule Config IPC methods ---

    def handle_set_part_lead_override(self, params: dict[str, Any]) -> Any:
        """Set a part-level lead time override.

        Params:
            part_number: part number string.
            lead_days: number of days.
        """
        pn = params["part_number"]
        self.db.set_part_lead_override(pn, params["lead_days"])
        self.snapshot.materialize_lead_times(self.db, part_number=pn)
        return {"ok": True}

    def handle_delete_part_lead_override(self, params: dict[str, Any]) -> Any:
        """Delete a part-level lead time override.

        Params:
            part_number: part number string.
        """
        pn = params["part_number"]
        self.db.delete_part_lead_override(pn)
        self.snapshot.materialize_lead_times(self.db, part_number=pn)
        return {"ok": True}

    # Pipeline order for clearing timestamps on backward transitions

    # --- Location Tracking IPC methods ---

    def handle_validate_aerial(self, params: dict[str, Any]) -> Any:
        """Validate a core selection without creating production execution records."""
        aerial_id = str(params.get("aerial", params.get("aerial_id", ""))).strip()
        valid = self.snap_reader.validate_aerial(aerial_id)
        return {"valid": valid, "message": "" if valid else f"{aerial_id} is not a valid assembly with BOM"}

    def handle_reconnect_database(self, params: dict[str, Any]) -> Any:
        """Reconnect to PostgreSQL after config change."""
        if self._job_worker is not None:
            if not self._job_worker.stop():
                return {
                    "connected": False,
                    "error": "An active print is still finishing. Retry reconnect after it completes.",
                }
            self._job_worker = None
        self._production_operations = None
        self._production_documents = None
        with self._pcmrp_snapshot.pause_refresh():
            connected = self._try_connect_postgres()
        self._resume_durable_print_jobs()
        return {
            "connected": connected,
            "backend": "postgresql" if connected else "sqlite",
            "migration_required": bool(self._pending_pg_migration_message),
            "error": self._pending_pg_migration_message,
        }

    # --- Config / Override methods ---

    # Keys that stay in local SQLite (per-machine, never shared via PostgreSQL)
    _LOCAL_CONFIG_KEYS = LOCAL_CONFIG_KEYS

    def _config_db(self, key: str):
        """Route config key to local SQLite or shared backend (E10-S8)."""
        if key in self._LOCAL_CONFIG_KEYS:
            return self._local_db
        return self.db

    def handle_get_config(self, params: dict[str, Any]) -> Any:
        """Handle get_config request.

        Params:
            key: config key to retrieve.
            default: optional default value.

        Routes to local_config (SQLite) or shared_config (PostgreSQL) based on key.
        """
        db = self._config_db(params["key"])
        return db.get_config(params["key"], params.get("default"))

    def handle_set_config(self, params: dict[str, Any]) -> Any:
        """Handle set_config request.

        Params:
            key: config key.
            value: config value.

        Routes to local_config (SQLite) or shared_config (PostgreSQL) based on key.
        When key is pcmrp_path, rebinds the read-only source reader.
        """
        key = params["key"]
        value = params["value"]
        db = self._config_db(key)
        db.set_config(key, value)

        if key == "pcmrp_path" and value:
            self._rebind_pcmrp_path(value)

        return {"ok": True}

    def _rebind_pcmrp_path(self, new_path: str) -> None:
        """Rebind the read-only source after the configured path changes."""
        self._pcmrp_snapshot.bind_source(new_path)

    def handle_set_override(self, params: dict[str, Any]) -> Any:
        """Handle set_override request with optimistic locking (E12-S1).

        Params:
            part_number: the part to override (required).
            ticket_type, has_print, print_file, locate, notes, is_raw_material: optional fields.
            version: optional row version for conflict detection.
            user_id: optional UUID of the user making the change (E11-S5).
        """
        p = dict(params)
        part_number = p.pop("part_number")
        user_id = p.pop("user_id", None)
        result = self.db.set_override(part_number, **p)
        # If the backend returned a conflict dict, pass it through
        if isinstance(result, dict) and result.get("conflict"):
            return result
        # Materialize into snapshot so SQL queries return correct type
        ticket_type = p.get("ticket_type")
        if ticket_type:
            self.snapshot.materialize_single_override(part_number, ticket_type)
        # E11-S5: record user attribution on the override row
        if user_id:
            from pcmrp.postgres import PostgresBackend

            if isinstance(self.db, PostgresBackend):
                with self.db.manager.connection() as conn:
                    conn.execute(
                        "UPDATE overrides SET updated_by = %s WHERE part_number = %s",
                        (user_id, part_number.upper()),
                    )
                    conn.commit()
        return result if isinstance(result, dict) else {"ok": True}

    def handle_set_overrides_batch(self, params: dict[str, Any]) -> Any:
        """Set ticket_type overrides for multiple parts in a single call.

        Params:
            overrides: list of {part_number, ticket_type} dicts.
            user_id: optional UUID of the user making the changes.

        Returns {"ok": True, "count": N, "failed": [...]}.
        """
        items = params.get("overrides", [])
        failed = []
        for item in items:
            pn = item.get("part_number", "")
            tt = item.get("ticket_type", "")
            try:
                self.db.set_override(pn, ticket_type=tt)
                if tt:
                    self.snapshot.materialize_single_override(pn, tt)
            except Exception as e:
                failed.append({"part_number": pn, "error": str(e)})
        return {"ok": True, "count": len(items) - len(failed), "failed": failed}

    def handle_open_folder(self, params: dict[str, Any]) -> Any:
        """Open a folder in the system file explorer.

        Params:
            path: filesystem path to open.
        """
        import platform
        import subprocess

        path = params["path"]
        system = platform.system()
        if system == "Windows":
            os.startfile(path)
        elif system == "Darwin":
            subprocess.run(["open", path])
        else:
            subprocess.run(["xdg-open", path])
        return {"ok": True}

    def handle_get_aerials_using_part(self, params: dict[str, Any]) -> Any:
        return self._production_catalog.aerials_using_part(params)

    def handle_get_override_history(self, params: dict[str, Any]) -> Any:
        """Return override audit trail for a part.

        Params:
            part_number: the part to look up.
            limit: max rows to return (default 10). Pass 0 for all.

        Returns list of { id, part_number, old_type, new_type, timestamp, user_id }.
        """
        pn = params.get("part_number", "")
        limit = params.get("limit", 10)
        if limit == 0:
            return self.db.get_override_history_all(pn)
        return self.db.get_override_history(pn, limit)

    def handle_detect_pcmrp_path(self, params: dict[str, Any]) -> Any:
        """Scan common locations for PCMRP data directory.

        Returns dict with 'path' (found path or null) and 'scanned' (list of checked paths).
        """
        import glob as glob_mod

        candidates = [
            r"C:\PCMRP\Data",
            r"C:\pcmrp\Data",
            r"C:\PCMRP",
            r"C:\pcmrp",
            r"D:\PCMRP\Data",
            r"D:\PCMRP",
            r"C:\Users\Public\PCMRP\Data",
            r"C:\Users\Public\PCMRP",
        ]
        scanned = []
        for candidate in candidates:
            scanned.append(candidate)
            if os.path.isdir(candidate):
                dbf_files = glob_mod.glob(os.path.join(candidate, "*.dbf"))
                if dbf_files:
                    return {"path": candidate, "scanned": scanned}
        return {"path": None, "scanned": scanned}

    # ------------------------------------------------------------------
    # Migration handlers (E10-S4)
    # ------------------------------------------------------------------

    _migration_in_progress = False
    _migration_progress: dict | None = None

    def handle_validate_pg_connection(self, params: dict[str, Any]) -> Any:
        """Test PostgreSQL connection and check schema readiness.

        Params:
            connection_string: PostgreSQL connection string to test.

        Returns dict with 'connected', 'schema_ready', 'version', 'error'.
        """
        from pcmrp.migrate_to_postgres import validate_pg_connection

        cs = params.get("connection_string", "")
        if not cs:
            return {"connected": False, "schema_ready": False, "version": "", "error": "No connection_string provided"}
        return validate_pg_connection(cs)

    def handle_run_migration(self, params: dict[str, Any]) -> Any:
        """Run SQLite -> PostgreSQL migration.

        Params:
            connection_string: PostgreSQL connection string.
            sqlite_path: Path to local SQLite DB (default: current db_path).
            dry_run: If true, only check counts without writing.

        Returns migration result dict.
        """
        from pcmrp.migrate_to_postgres import MigrationError, VerificationError, migrate

        if IPCHandler._migration_in_progress:
            raise ValueError("Migration already in progress")

        cs = params.get("connection_string", "")
        if not cs:
            raise ValueError("No connection_string provided")

        sqlite_path = params.get("sqlite_path") or self._local_db.db_path
        dry_run = params.get("dry_run", False)
        own_profile = Path(sqlite_path).resolve() == Path(self._local_db.db_path).resolve()
        migration_id = uuid.uuid4().hex if own_profile and not dry_run else None
        handoff_started = False
        migration_completed = False
        if own_profile and not dry_run and self._local_db.get_config("db_migration_handoff"):
            return {
                "status": "failed",
                "error": "This profile already began its PostgreSQL handoff. Reconnect and verify that migration before copying the local queue again.",
            }

        def progress_cb(progress):
            nonlocal handoff_started
            IPCHandler._migration_progress = progress.to_dict()
            if own_profile and not dry_run and progress.phase == "committing":
                # Persist before the remote commit: an uncertain commit outcome
                # must not revive the old queue after a process restart.
                self._local_db.set_config(
                    "db_migration_handoff", json.dumps({"state": "pending", "migration_id": migration_id})
                )
                handoff_started = True

        IPCHandler._migration_in_progress = True
        IPCHandler._migration_progress = {"phase": "starting"}
        worker_stopped = False
        try:
            if dry_run:
                return migrate(sqlite_path, cs, progress_callback=progress_cb, dry_run=True)
            if self._job_worker is not None:
                if not self._job_worker.stop():
                    return {
                        "status": "failed",
                        "error": "An active print is still finishing. Retry migration after it completes.",
                    }
                self._job_worker = None
            worker_stopped = True
            # Timer/manual history writers must finish before taking the backup.
            with self._pcmrp_snapshot.pause_refresh():
                self._pcmrp_snapshot.require_observations_settled()
                result = migrate(
                    sqlite_path=sqlite_path,
                    pg_connection_string=cs,
                    progress_callback=progress_cb,
                    dry_run=dry_run,
                    migration_id=migration_id,
                )
                migration_completed = True
                if not dry_run and own_profile:
                    from psycopg.conninfo import conninfo_to_dict

                    fields = conninfo_to_dict(cs)
                    for field, key in {
                        "host": "db_host",
                        "port": "db_port",
                        "dbname": "db_name",
                        "user": "db_user",
                        "password": "db_password",
                    }.items():
                        if field in fields:
                            self._local_db.set_config(key, fields[field])
                    # Switch before allowing local jobs to be claimed again.
                    self._production_operations = None
                    self._production_documents = None
                    if not self._connect_postgres_backend(cs):
                        raise MigrationError("Migration completed but the target could not be activated")
                    result["connected"] = True
                    result["backend"] = "postgresql"
            return result
        except VerificationError as e:
            return {"status": "verification_failed", "error": str(e)}
        except MigrationError as e:
            if handoff_started and not migration_completed and not e.outcome_unknown:
                self._local_db.set_config("db_migration_handoff", "")
            return {"status": "failed", "error": str(e)}
        finally:
            IPCHandler._migration_in_progress = False
            if worker_stopped:
                self._resume_durable_print_jobs()

    # ------------------------------------------------------------------
    # E10-S7: Backup status

    # ------------------------------------------------------------------
    # E10-S9: Schema version compatibility check

    # ------------------------------------------------------------------
    # E10-S10: Concurrent BOM explosion guard

    # ------------------------------------------------------------------
    # E10-S11: Shared output path

    # ------------------------------------------------------------------
    # E11-S1/S2: User management
    # ------------------------------------------------------------------

    def handle_list_users(self, params: dict[str, Any]) -> Any:
        """List all active users (or all users if include_inactive=true)."""
        from pcmrp.postgres import PostgresBackend

        if not isinstance(self.db, PostgresBackend):
            return []
        include_inactive = params.get("include_inactive", False)
        return self.db.list_users(include_inactive=include_inactive)

    def handle_add_user(self, params: dict[str, Any]) -> Any:
        """Create a new user. Returns the created user profile."""
        from pcmrp.postgres import PostgresBackend

        if not isinstance(self.db, PostgresBackend):
            raise ValueError("User management requires PostgreSQL")
        display_name = params.get("display_name", "").strip()
        if not display_name:
            raise ValueError("display_name is required")
        role = params.get("role", "operator")
        return self.db.add_user(display_name, role)

    def handle_update_user(self, params: dict[str, Any]) -> Any:
        """Update a user profile. Returns the updated user profile."""
        from pcmrp.postgres import PostgresBackend

        if not isinstance(self.db, PostgresBackend):
            raise ValueError("User management requires PostgreSQL")
        user_id = params.pop("id", None)
        if not user_id:
            raise ValueError("id is required")
        return self.db.update_user(user_id, **params)

    def handle_deactivate_user(self, params: dict[str, Any]) -> Any:
        """Soft-delete a user by setting is_active=false."""
        from pcmrp.postgres import PostgresBackend

        if not isinstance(self.db, PostgresBackend):
            raise ValueError("User management requires PostgreSQL")
        user_id = params.get("id", "")
        if not user_id:
            raise ValueError("id is required")
        return self.db.deactivate_user(user_id)

    def handle_reactivate_user(self, params: dict[str, Any]) -> Any:
        """Re-activate a soft-deleted user."""
        from pcmrp.postgres import PostgresBackend

        if not isinstance(self.db, PostgresBackend):
            raise ValueError("User management requires PostgreSQL")
        user_id = params.get("id", "")
        if not user_id:
            raise ValueError("id is required")
        return self.db.reactivate_user(user_id)

    # ------------------------------------------------------------------
    # E11-S3: Per-user default module routing
    # ------------------------------------------------------------------

    def handle_update_user_preferences(self, params: dict[str, Any]) -> Any:
        """Update a single key in the user's preferences JSONB.

        Params:
            user_id: UUID of the user.
            key: preference key (e.g. 'last_used_path').
            value: JSON-serializable value.
        """
        from pcmrp.postgres import PostgresBackend

        if not isinstance(self.db, PostgresBackend):
            return {"ok": True}
        user_id = params.get("user_id", "")
        key = params.get("key", "")
        value = params.get("value")
        if not user_id or not key:
            raise ValueError("user_id and key are required")
        self.db.update_user_preferences(user_id, key, value)
        return {"ok": True}

    def handle_get_user_preferences(self, params: dict[str, Any]) -> Any:
        """Get all preferences for a user.

        Params:
            user_id: UUID of the user.
        """
        from pcmrp.postgres import PostgresBackend

        if not isinstance(self.db, PostgresBackend):
            return {}
        user_id = params.get("user_id", "")
        if not user_id:
            raise ValueError("user_id is required")
        return self.db.get_user_preferences(user_id)

    # ------------------------------------------------------------------
    # E11-S4: Per-user print settings
    # ------------------------------------------------------------------

    def handle_get_user_print_settings(self, params: dict[str, Any]) -> Any:
        """Get print settings for a user from their profile JSONB.

        Params:
            user_id: UUID of the user.
        """
        from pcmrp.postgres import PostgresBackend

        if not isinstance(self.db, PostgresBackend):
            return {}
        user_id = params.get("user_id", "")
        if not user_id:
            raise ValueError("user_id is required")
        return self.db.get_user_print_settings(user_id)

    def handle_update_user_print_settings(self, params: dict[str, Any]) -> Any:
        """Save print settings to the user's profile JSONB.

        Params:
            user_id: UUID of the user.
            print_settings: The full PrintSettingsStore object.
        """
        from pcmrp.postgres import PostgresBackend

        if not isinstance(self.db, PostgresBackend):
            return {"ok": True}
        user_id = params.get("user_id", "")
        print_settings = params.get("print_settings", {})
        if not user_id:
            raise ValueError("user_id is required")
        self.db.update_user_print_settings(user_id, print_settings)
        return {"ok": True}

    # ── Story 6.4: Audit Lineage & Decision Review ───────────────────────

    # ── Story 7.2: Degraded/Offline State ────────────────────────────────

    # ── Story 7.3: Safe Window Updates & Rollback ────────────────────────

    # ── Story 7.5: Table Performance Telemetry ───────────────────────────

    # ── Blast Radius (P3-T32) ────────────────────────────────────────────

    # ── Blanket POs (C8) ────────────────────────────────────────────────

    # ── Pat Dispatch pages (Unit 7) ──────────────────────────────────────────

    # ── Cycle Counting (Phase 2) ─────────────────────────────────────────


logger = logging.getLogger("sidecar")


def _summarize(method: str, params: dict, result) -> dict:
    """Extract key fields per method for structured log events."""
    summary = {}
    aerials = params.get("aerials", [])
    if aerials:
        summary["aerial_count"] = len(aerials)
    if method == "explode_bom" and result:
        summary["node_count"] = sum(len(t) for t in result) if isinstance(result, list) else 0
    elif method in ("generate_book", "print_book"):
        summary["sections"] = list(params.get("sections", {}).keys()) if params.get("sections") else []
        if isinstance(result, dict):
            summary["drawings_found"] = result.get("drawings_found", 0)
            summary["drawings_missing"] = result.get("drawings_missing", 0)
    elif method in ("get_mrp_data", "get_production_orders_data") and result:
        items = result.get("items", []) if isinstance(result, dict) else result
        summary["row_count"] = len(items) if isinstance(items, list) else 0
    elif method == "print_document":
        summary["printer"] = params.get("printer_name", "")
        summary["copies"] = params.get("copies", 1)
    elif method == "search":
        summary["query"] = params.get("query", "")[:50]
        summary["result_count"] = len(result) if isinstance(result, list) else 0
    return summary


def format_response(request_id: int, result: Any | None = None, error: dict[str, Any] | None = None) -> str:
    """Format a JSON-RPC response using orjson (fast) or json (fallback)."""
    response = {"id": request_id}
    if error:
        response["error"] = error
    else:
        response["result"] = result
    if _USE_ORJSON:
        return orjson.dumps(response).decode("utf-8")
    return json.dumps(response, separators=(",", ":"))


def process_line(handler: IPCHandler, line: str) -> str:
    """
    Process a single JSON-RPC request line.

    Args:
        handler: The IPC handler.
        line: The JSON request line.

    Returns:
        A JSON response line.
    """
    try:
        request = json.loads(line.strip())
    except json.JSONDecodeError as e:
        return format_response(0, error={"code": -32700, "message": f"Parse error: {str(e)}"})

    request_id = request.get("id", 0)
    method = request.get("method")
    params = request.get("params", {})

    # Propagate request ID for downstream logging
    from book_builder.logging_context import set_request_id

    set_request_id(str(request_id))

    t0 = time.perf_counter()
    error_info = None
    result = None

    try:
        if not method:
            return format_response(request_id, error={"code": -32600, "message": "Missing method"})

        result = handler.handle_request(method, params)
        return format_response(request_id, result=result)

    except KeyError as e:
        error_info = {"type": "KeyError", "msg": str(e)}
        return format_response(request_id, error={"code": -32601, "message": f"Method not found: {str(e)}"})
    except NotImplementedError as e:
        error_info = {"type": "NotImplementedError", "msg": str(e)}
        return format_response(request_id, error={"code": -32000, "message": str(e)})
    except Exception as e:
        error_info = {"type": type(e).__name__, "msg": str(e)}
        return format_response(request_id, error={"code": -1, "message": f"Internal error: {str(e)}"})
    finally:
        if method:
            duration_ms = round((time.perf_counter() - t0) * 1000, 1)
            event = {
                "event": "ipc_request",
                "method": method,
                "id": request_id,
                "duration_ms": duration_ms,
            }
            if error_info:
                event["error"] = error_info

            # High-cardinality enrichment fields
            if result is not None and not error_info:
                try:
                    event["result_size"] = len(orjson.dumps(result)) if _USE_ORJSON else len(json.dumps(result))
                except (TypeError, ValueError):
                    pass

            aerials = params.get("aerials") or params.get("aerial")
            if aerials:
                event["aerial_ids"] = aerials if isinstance(aerials, list) else [aerials]

            part = params.get("part_number") or params.get("part_numbers")
            if part:
                event["part_numbers"] = part if isinstance(part, list) else [part]

            try:
                event["override_count"] = len(handler.db.list_overrides())
            except Exception:
                pass

            try:
                last_load = getattr(handler.snapshot, "_last_load_time", None)
                if last_load:
                    event["snapshot_age_seconds"] = round(time.time() - last_load, 1)
            except Exception:
                pass

            event.update(_summarize(method, params, result if not error_info else None))
            logger.info(json.dumps(event))


def main():
    """Main loop: read requests from stdin, write responses to stdout."""
    import logging

    logging.basicConfig(
        level=logging.INFO,
        format="%(message)s",
        stream=sys.stderr,
    )

    data_path = os.environ.get("PCMRP_DATA_PATH")
    db_path = os.environ.get("OVERRIDE_DB_PATH", "data/overrides.db")
    snapshot_db_path = os.environ.get("SNAPSHOT_DB_PATH")
    db_connection_string = os.environ.get("DB_CONNECTION_STRING")
    handler = IPCHandler(
        pcmrp_data_path=data_path,
        db_path=db_path,
        snapshot_db_path=snapshot_db_path,
        db_connection_string=db_connection_string,
    )

    try:
        for line in sys.stdin:
            if not line.strip():
                continue
            response = process_line(handler, line)
            # Always emit JSON-RPC responses as UTF-8 bytes so Windows code pages
            # cannot corrupt non-ASCII payloads (for example em dashes in text).
            sys.stdout.buffer.write(response.encode("utf-8"))
            sys.stdout.buffer.write(b"\n")
            sys.stdout.buffer.flush()
    except KeyboardInterrupt:
        sys.exit(0)
    except Exception as e:
        print(json.dumps({"error": {"code": -1, "message": str(e)}}), file=sys.stderr)
        sys.exit(1)
    finally:
        handler.close()


if __name__ == "__main__":
    main()
