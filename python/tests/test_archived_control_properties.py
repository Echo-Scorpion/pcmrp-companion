"""Finite models for the old sidecar. No service, user data or installer is involved."""

import ast
from itertools import product
from statistics import quantiles
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from tests.retired_function import retired_functions, retired_model, retired_source

METRICS = "f05fead73550a7f32949fb7b80ed4f24272562ea"
ROUTER = "5fd5aa511d4d23a96a0aee836d227573c97f2012"
EDITS = "21c6bb1b2de56d1a89dfa69b2185690cdffd3403"
UPDATES = "d0fd42f64e40ff4f361c8153ab3d2921219a128c"
OFFLINE = "dcd5ae4d75da73a1da22295612ca54b1d80ba8e8"
ROUTES = "2261037bfe90364a4f130debf216c85ac4245a07"


def test_table_measurements_keep_only_new_samples_when_the_ring_wraps():
    module = retired_model(METRICS, "table_performance")
    for kind, limit, after in product(module.TelemetryKind, (2, 3, 19), (2, 5, 29)):
        engine = module.TelemetryStore(max_entries=limit)
        config = {"kind": kind.value}
        for value in (101, 100, 99):
            engine.record_telemetry(dict(config, value_ms=value))
        assert engine.set_baseline_ipc(config)["sample_count"] == min(3, limit)
        assert engine.evaluate_regression(config)["reason"] == "no_current_data"
        recent = [100 + (i * 71) % 121 for i in range(after)]
        for value in recent:
            engine.record_telemetry(dict(config, value_ms=value))
        report = engine.evaluate_regression(config)
        expected = quantiles(recent[-limit:], n=100, method="inclusive")[94]
        reference = quantiles([101, 100, 99][-limit:], n=100, method="inclusive")[94]
        assert report["baseline_p95_ms"] == pytest.approx(reference)
        assert report["current_p95_ms"] == pytest.approx(expected)
        assert report["regression_detected"] == (expected > 1.15 * reference)
        assert engine.get_telemetry_summary(config)["count"] == min(limit, 3 + after)
        engine.clear_telemetry({})
        assert engine.evaluate_regression(config)["reason"] == "no_baseline"
        assert engine.get_telemetry_summary(config)["count"] == 0
    with pytest.raises(ValueError):
        engine.get_telemetry_summary({"kind": "other"})


def test_a_second_metric_baseline_could_hide_a_first_metric_regression():
    # The single shared offset was wrong for two interleaved measurement series.
    engine = retired_model(METRICS, "table_performance").TelemetryStore()
    render = {"kind": "render_time"}
    search = {"kind": "search_latency"}
    for key in (render, search):
        engine.record_telemetry(dict(key, value_ms=20))
    engine.set_baseline_ipc(render)
    engine.record_telemetry(dict(render, value_ms=80))
    assert engine.evaluate_regression(render)["regression_detected"]
    engine.set_baseline_ipc(search)
    assert engine.evaluate_regression(render)["reason"] == "no_current_data"


def test_each_subset_of_retired_routes_reported_exactly_the_missing_pages():
    api = retired_model(ROUTES, "runtime_readiness")
    paths = (
        "/",
        "/production/schedule",
        "/production/orders",
        "/production/work-orders",
        "/purchasing/mrp",
        "/inventory",
        "/engineering/drawings",
        "/sales/orders",
        "/production/book-builder",
    )
    for flags in product((False, True), repeat=len(paths)):
        excluded = {path for path, off in zip(paths, flags, strict=True) if off}
        report = api.get_route_continuity({"exclude_routes": sorted(excluded)})
        assert len(report["routes"]) == report["total_required"] == 9
        assert {row["path"] for row in report["routes"]} == set(paths)
        assert {row["path"] for row in report["routes"] if row["status"] == "missing"} == excluded
        assert report["all_present"] == (not excluded)
        assert report["action_outcome"] == ("blocked" if excluded else "verified")
        assert report["trust_state"] == ("degraded" if excluded else "fresh")
    for name, approved in (("get_parts", True), ("GetParts", False), ("two__words", False)):
        api.CORE_IPC_METHODS = [name]
        status = api.get_ipc_contract_compliance({})
        assert status["compliant"] is approved
        assert status["action_outcome"] == ("verified" if approved else "blocked")


def test_repeated_offline_checks_raise_one_alert_per_threshold_and_never_replay_an_edit():
    for state in ("offline", "degraded"):
        clock = SimpleNamespace(time=Mock(return_value=10000))
        model = retired_model(OFFLINE, "offline_state", imports={"time": clock})
        engine = model.OfflineStateEngine()
        engine.transition(state, "test")
        role = next(key for key, actions in model._POLICY_MATRIX.items() if "bounded_replan_apply" in actions)
        action = "bounded_replan_apply"
        assert engine.is_action_allowed("query_inventory", role)
        assert not engine.is_action_allowed(action, role)
        assert engine.get_degraded_action_policy({"role": role})["actions"][0]["outcome"] == "queued"
        first, second = [engine.queue_action(action, role, {"value": v})["id"] for v in (2, 5)]
        expected = []
        for elapsed, level in ((1799, None), (1800, "amber"), (7199, "amber"), (7200, "red")):
            clock.time.return_value = 10000 + elapsed
            if elapsed in (1800, 7200):
                expected.append((state, level, elapsed))
            for _ in range(3):
                result = engine.get_system_state({})
                assert result["escalation"] == level
                assert result["recovery_plan_required"] is (level == "red")
                assert [
                    (e["state"], e["level"], e["duration_seconds"]) for e in engine.get_escalation_events()
                ] == expected
        with pytest.raises(ValueError):
            engine.execute_queued_action({"action_id": first})
        engine.discard_queued_action({"action_id": second})
        with pytest.raises(ValueError):
            engine.transition("healthy")
        assert engine.confirm_recovery({"confirmed_by": "Tester"})["queued_actions_pending"] == 1
        (one,) = engine.get_queued_actions({})["actions"]
        assert (one["id"], one["status"]) == (first, "pending_review")
        assert engine.execute_queued_action({"action_id": first})["executed"]
        for key in (first, second):
            with pytest.raises(ValueError):
                engine.execute_queued_action({"action_id": key})
        assert not engine.get_queued_actions({})["actions"]


def test_old_update_model_defers_critical_work_and_reverts_any_failed_check():
    model = retired_model(UPDATES, "safe_updates")
    names = ("sidecar_ping", "db_connectivity", "route_rendering", "core_ipc_roundtrip")
    for prior, *flags in product((False, True), repeat=5):
        plan = model.SafeUpdateManager(current_version="1.0")
        plan.set_release_critical_active(prior)
        plan.notify_update_available("1.1")
        plan.set_release_critical_active(True)
        approval = {"actor": "Tester", "decision": "approve"}
        with pytest.raises(ValueError):
            plan.acknowledge_update(approval)
        assert plan.get_update_status({})["status"] == "deferred"
        plan.set_release_critical_active(False)
        assert plan.acknowledge_update(approval)["status"] == "installing"
        plan._health_check_overrides = dict(zip(names, flags, strict=True))
        result = plan.run_health_checks({})
        assert result["overall"] == ("pass" if all(flags) else "fail")
        assert result["status"] == ("completed" if all(flags) else "rolled_back")
        assert plan.get_update_status({})["current_version"] == ("1.1" if all(flags) else "1.0")
        if not all(flags):
            failed = [name for name, passed in zip(names, flags, strict=True) if not passed]
            assert plan.get_rollback_report({})["failed_health_checks"] == failed
        with pytest.raises(ValueError):
            plan.run_health_checks({})


def test_the_dispatcher_actually_renewed_the_selected_edit_lease():
    source = "python/book_builder/main.py"
    # Read just the handler identities from the original constructor. Never initialize it.
    table = {}
    for literal in ast.walk(retired_source(ROUTER, source)):
        if not isinstance(literal, ast.Dict):
            continue
        for key, target in zip(literal.keys, literal.values, strict=True):
            if (
                isinstance(key, ast.Constant)
                and key.value in ("acquire_edit_lock", "heartbeat_edit_lock", "release_edit_lock")
                and isinstance(target, ast.Attribute)
            ):
                assert key.value not in table
                table[key.value] = target.attr
    assert len(table) == 3
    backend = retired_model(ROUTER, "concurrent_edits")
    backend._record_store["part"] = {"version": 1, "fields": {"qty": 2}}
    api = retired_functions(ROUTER, source, *table.values(), imports={"book_builder.concurrent_edits": backend})

    def call(name, **args):
        return getattr(api, table[name])(None, args)

    locks = [call("acquire_edit_lock", record_id="part", editor_id=who)["lock_id"] for who in ("A", "B")]
    assert locks[0] != locks[1]
    assert call("heartbeat_edit_lock", lock_id=locks[0])["renewed"]
    assert "last_heartbeat" not in backend._lock_store[locks[1]]
    call("release_edit_lock", lock_id=locks[0])
    assert call("heartbeat_edit_lock", lock_id=locks[0])["error"]["code"] == "LOCK_NOT_FOUND"
    assert call("heartbeat_edit_lock", lock_id=locks[1])["renewed"]


def test_resolving_a_stale_edit_applies_the_explicit_choice_exactly_once():
    for strategy, qty in (("accept_mine", 3), ("accept_theirs", 2), ("merge", 7)):
        api = retired_model(EDITS, "concurrent_edits")
        row = {"version": 1, "fields": {"qty": 1, "unit": "EA"}}
        api._record_store["part"] = row
        edit = {
            "record_id": "part",
            "editor_id": "A",
            "expected_version": 1,
            "changes": {"qty": 2},
            "correlation_id": "operation",
            "idempotency_key": "a",
        }
        receipt = api.commit_edit(edit)
        assert receipt == api.commit_edit(edit)
        assert row["version"] == 2
        conflict = api.commit_edit(dict(edit, editor_id="B", changes={"qty": 3}, idempotency_key="b"))
        assert conflict["action_outcome"] == "conflicted" and row["fields"]["qty"] == 2
        proposal = dict(
            edit,
            editor_id="B",
            conflict_id=conflict["conflict_id"],
            strategy=strategy,
            field_resolutions=[{"field_name": "qty", "resolved_value": 7}],
            idempotency_key="resolve",
        )
        saved = api.resolve_conflict(proposal)
        assert api.resolve_conflict(proposal) == saved
        assert row["fields"] == {"qty": qty, "unit": "EA"}
        assert row["version"] == 3
        assert saved["audit_record"]["before_state"]["qty"] == 2
        assert saved["audit_record"]["after_state"] == row["fields"]
