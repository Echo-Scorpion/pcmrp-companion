"""Archived sync-status contract for shared classifications, using synthetic stores only."""

import ast
from copy import copy
from itertools import product
from types import MethodType, SimpleNamespace

from tests.retired_function import retired_functions, retired_source

REVISION = "787247d98aefebe9c505d134e409b890fb6c2532"
MAIN = "python/book_builder/main.py"


def _status_handler():
    methods = retired_functions(
        REVISION,
        MAIN,
        "handle_request",
        "handle_get_sync_status",
        "_get_last_sync_error",
        "_resolve_sync_frequency_minutes",
        "_get_queue_health",
        "handle_reconnect_database",
        "_try_connect_postgres",
        owner="IPCHandler",
    )
    handler = SimpleNamespace(
        _offline=False,
        _sync_scheduler=None,
        _pending_pg_migration_message=None,
        _bind_runtime_inventory_sources=lambda: None,
    )
    for name, function in vars(methods).items():
        setattr(handler, name, MethodType(function, handler))

    # Use the public method names registered in this revision without running
    # the constructor, which opens databases and starts background work.
    (ipc,) = [n for n in retired_source(REVISION, MAIN).body if isinstance(n, ast.ClassDef) and n.name == "IPCHandler"]
    (init,) = [n for n in ipc.body if isinstance(n, ast.FunctionDef) and n.name == "__init__"]
    (registry,) = [
        n.value for n in init.body if isinstance(n, ast.Assign) and ast.unparse(n.targets[0]) == "self.handlers"
    ]
    handler.handlers = {
        key.value: getattr(handler, target.attr)
        for key, target in zip(registry.keys, registry.values, strict=True)
        if isinstance(key, ast.Constant) and key.value in {"get_sync_status", "reconnect_database"}
    }
    return handler


def _store(host, overrides, inventory):
    return SimpleNamespace(
        get_config={"db_host": host}.get,
        get_sync_log=lambda limit: [],
        get_pending_overrides=lambda: [{} for _ in range(overrides)],
        execute=lambda query: [{"cnt": inventory if "inventory_transactions" in query else 0}],
    )


def test_archived_sync_status_distinguishes_local_choice_from_shared_fallback_across_queue_counts():
    handler = _status_handler()
    for host, explicit, overrides, inventory in product(("", "fixture.invalid"), (False, True), (0, 2), (0, 3)):
        handler._explicit_shared_database = explicit
        handler._local_db = handler.db = _store(host, overrides, inventory)
        result = handler.handle_request("get_sync_status", {})
        assert result["pending_count"] == overrides
        assert result["queue_health"] == {"pending_count": inventory, "failed_count": 0}
        assert result["using_local_policy_fallback"] is (bool(host) or explicit), (host, explicit, overrides, inventory)

        if host or explicit:
            # Even equal-valued stores have distinct identities. A connected
            # shared backend must not inherit the fallback warning.
            handler.db = copy(handler._local_db)
            assert handler.db == handler._local_db and handler.db is not handler._local_db
            assert handler.handle_request("get_sync_status", {})["using_local_policy_fallback"] is False


def test_archived_sync_status_follows_a_failed_reconnect_and_recovery_even_with_empty_local_queues():
    handler = _status_handler()
    handler._explicit_shared_database = False
    handler._local_db = _store("fixture.invalid", 0, 0)
    shared = handler.db = _store("", 2, 3)
    attempts = []

    def connect(_connection):
        attempts.append(True)
        if len(attempts) == 1:
            raise ConnectionError("Synthetic shared store unavailable")
        handler.db = shared
        return True

    # The archive handles the failure and selects its local fallback. Only
    # this in-process stub can be called at the connection boundary.
    handler._connect_postgres_backend = connect
    assert handler.handle_request("get_sync_status", {})["using_local_policy_fallback"] is False
    for connected, backend, store, overrides, inventory in (
        (False, "sqlite", handler._local_db, 0, 0),
        (True, "postgresql", shared, 2, 3),
    ):
        outcome = handler.handle_request("reconnect_database", {})
        assert outcome["connected"] is connected and outcome["backend"] == backend
        assert handler.db is store
        status = handler.handle_request("get_sync_status", {})
        assert status["using_local_policy_fallback"] is (not connected)
        assert status["pending_count"] == overrides
        assert status["queue_health"] == {"pending_count": inventory, "failed_count": 0}
    assert len(attempts) == 2
