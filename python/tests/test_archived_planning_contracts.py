"""Reproduce old planning decisions and an initialization counterexample without starting a service."""

import ast
import threading
from functools import partial
from itertools import product
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from tests.retired_function import retired_functions, retired_source

GOVERNANCE = "3558fa83626600bbd6db13f82980a62df8739cc8"


def test_the_original_shared_initialization_lock_could_block_a_cold_tracker():
    # Starting a real blocked thread would leave it behind. Use the same
    # non-recursive lock, but report a second acquisition instead of waiting.
    common = retired_source(GOVERNANCE, "python/book_builder/common.py")
    (declaration,) = [
        item.value
        for item in common.body
        if isinstance(item, ast.Assign)
        and any(isinstance(target, ast.Name) and target.id == "init_lock" for target in item.targets)
    ]
    assert ast.unparse(declaration) == "threading.Lock()"
    entry = retired_functions(
        GOVERNANCE,
        "python/book_builder/exception_lifecycle.py",
        "_get_tracker",
    )._get_tracker
    storage = retired_functions(GOVERNANCE, "python/book_builder/exceptions.py", "_get_store")._get_store

    class SharedLock:
        def __init__(self):
            self.lock = threading.Lock()
            self.attempts = 0

        def __enter__(self):
            self.attempts += 1
            if not self.lock.acquire(blocking=False):
                raise RuntimeError("same thread requested the same lock twice")

        def __exit__(self, *args):
            self.lock.release()

    marker = object()
    for warm in (False, True):
        shared = SharedLock()
        build = Mock(side_effect=lambda store: SimpleNamespace(store=store))
        new_store = Mock(return_value=marker)
        entry.__globals__.update(_tracker=None, _get_store=storage, LifecycleTracker=build, init_lock=shared)
        storage.__globals__.update(_store=marker if warm else None, ExceptionStore=new_store, init_lock=shared)
        if warm:
            first = entry()
            assert first.store is marker and entry() is first
            assert shared.attempts == 1
            build.assert_called_once_with(marker)
        else:
            with pytest.raises(RuntimeError, match="same lock twice"):
                entry()
            assert shared.attempts == 2
            build.assert_not_called()
        assert not shared.lock.locked()
        new_store.assert_not_called()


def test_task_lead_days_override_the_part_even_when_the_order_needs_zero_days():
    resolve = retired_functions(
        GOVERNANCE, "python/book_builder/schedule_generator.py", "resolve_lead_time"
    ).resolve_lead_time
    resolve.__globals__["GLOBAL_DEFAULT_LEAD_DAYS"] = 5
    for task, part, group, supplied in product((None, 0, 6), (None, 0, 7), (0, 8), (0, 9)):
        values = [v for v in (task, part, group or None, supplied or None, 5) if v is not None]
        db = SimpleNamespace(
            get_task_lead_override=Mock(return_value=None if task is None else {"lead_days": task}),
            get_part_lead_override=Mock(return_value=part),
            list_part_types=Mock(return_value=[{"name": "PRESS", "default_lead_time_days": group}]),
        )
        assert resolve(db, "PIN", supplied, "PRESS", task_id=17) == values[0]
        db.get_task_lead_override.assert_called_once_with(17)
        if task is not None:
            db.get_part_lead_override.assert_not_called()
        elif part is not None:
            db.list_part_types.assert_not_called()


def test_an_archived_batch_only_executes_after_both_freeze_and_policy_allow_it():
    perform = Mock(return_value={"done": True})
    api = retired_functions(
        GOVERNANCE,
        "python/book_builder/main.py",
        "handle_execute_batch_resolution",
        "_check_policy",
        owner="IPCHandler",
        imports={"book_builder.mismatch_resolution": SimpleNamespace(execute_batch_resolution=perform)},
    )
    for frozen, blocked, explanation in product((False, True), repeat=3):
        perform.reset_mock()
        policy = Mock(
            return_value={
                "action_outcome": "blocked" if blocked else "allowed",
                "policy_reasons": [{"message": "Ask an approver"}] if explanation else [],
            }
        )
        handler = SimpleNamespace(
            _policy_engine=SimpleNamespace(evaluate_policy=policy),
            _check_freeze=Mock(side_effect=RuntimeError("Frozen") if frozen else None),
        )
        handler._check_policy = partial(api._check_policy, handler)
        params = {"actor": "planner", "correlation_id": "example"}
        if frozen or blocked:
            reason = "Frozen" if frozen else ("Ask an approver" if explanation else "Blocked by policy check")
            with pytest.raises(RuntimeError, match=reason):
                api.handle_execute_batch_resolution(handler, params)
            perform.assert_not_called()
        else:
            assert api.handle_execute_batch_resolution(handler, params) == {"done": True}
            perform.assert_called_once_with(params)
        handler._check_freeze.assert_called_once_with("execute_batch_resolution", params)
        assert policy.call_count == int(not frozen)
        if not frozen:
            request = policy.call_args[0][0]
            assert (request["action"], request["actor"], request["correlation_id"]) == (
                "execute_batch_resolution",
                "planner",
                "example",
            )
