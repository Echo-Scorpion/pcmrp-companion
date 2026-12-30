"""Exercise each retired approval rule with temporary, process-private SQLite rows."""

import sqlite3
from contextlib import contextmanager
from itertools import product
from types import SimpleNamespace

import pytest

from tests.retired_function import retired_functions, retired_model

HEALTH = "c9e358d76e70c8b3836c3a28eac6a020e6ab1c82"
ALERTS = "c0aac8ee6727d263b42107fe0138b28662e074a3"
HISTORY = "80a35b89e61959fd4df0ff0e5ba3f75a13979789"
BUNDLE = "8ec18e1efa44c346b690a8e5a32f5e28154234d2"
AUDIT = "4836466f8c8aba69e710862b556835e18e2a54d2"
POLICY = "0e1b3aa158a6a7b4f165e8acd19f3f5f7f00a6be"
HOLD = "293b6e7c1fde00c00fb384b69f9457ef54e0cff8"
EVIDENCE = "426a1e3a5f9da9ce78c374b370b97a5136b4ea68"


@contextmanager
def _module(commit, name, initialize=None):
    opened = []

    def connect(path):
        if initialize is None:
            assert path == ":memory:"
        connection = sqlite3.connect(":memory:")
        opened.append(connection)
        if initialize:
            initialize(connection, path)
        return connection

    sql = SimpleNamespace(connect=connect, Row=sqlite3.Row, Connection=sqlite3.Connection)
    try:
        yield retired_model(commit, name, imports={"sqlite3": sql})
    finally:
        for connection in opened:
            connection.close()


def test_operation_evidence_belongs_to_the_selected_bundle_and_each_operation_exactly_once():
    with _module(EVIDENCE, "operation_inventory") as old:
        inventory = old.OperationInventoryEngine(":memory:")
        ids = ("RC-001", "RC-002", "RC-003", "RC-004")
        base = {"actor": "Reviewer", "correlation_id": "Roll", "rule_version": "2", "trust_state": "fresh"}
        payload = dict(base, operation_id=ids[0], validation_status="pass")
        for key in ("actor", "correlation_id", "rule_version", "bundle_id"):
            with pytest.raises(ValueError):
                inventory.record_validation_evidence(dict(payload, bundle_id="sample") | {key: ""})
        for bundle, states in enumerate(product(("pass", "fail"), repeat=4)):
            target = {"bundle_id": str(bundle)}
            for key, status in zip(ids, states, strict=True):
                inventory.record_validation_evidence(dict(base, operation_id=key, validation_status=status, **target))
            inventory.record_validation_evidence(dict(payload, validation_status=states[0], **target))
            report = inventory.evaluate_evidence_completeness(target)
            missing = [key for key, status in zip(ids, states, strict=True) if status == "fail"]
            assert report["missing_operations"] == missing
            assert report["complete"] == (not missing)
            assert report["action_outcome"] == ("blocked" if missing else "applied")
        assert inventory.evaluate_evidence_completeness({"bundle_id": "other"})["missing_operations"] == list(ids)


def test_approval_tier_and_trust_choose_one_outcome_and_record_each_decision():
    with _module(POLICY, "policy_checks") as old:
        gate = old.PolicyEngine(":memory:")
        roles = {"R2": "Operations Admin", "R3": "Senior Operations Admin"}
        observed = set()
        for tier, trust, actor in product(
            ("", "R1", "R2", "R3", "other"), ("fresh", "aging", "stale", "unknown", "conflicted"), ("Reviewer", "  ")
        ):
            inputs = dict(risk_tier=tier, trust_state=trust, actor=actor, action="review")
            report = gate.evaluate_policy(inputs)
            expected = "blocked"
            if actor.strip():
                if tier == "R1":
                    expected = "applied"
                elif tier in roles and trust in {"fresh", "aging"}:
                    expected = "queued"
            assert report["action_outcome"] == expected
            assert report["requires_approval"] is (expected == "queued")
            assert bool(report["checks_failed"]) is (expected == "blocked")
            if expected == "queued":
                assert report["required_approver_role"] == roles[tier]
            observed.add(report["decision_id"])
        assert len(observed) == gate._conn.execute("SELECT COUNT(*) FROM policy_audit").fetchone()[0] == 50


def test_hold_release_checks_both_conditions_and_retains_its_original_scope():
    with _module(HOLD, "freeze_control") as old:
        gate = old.FreezeControlEngine(":memory:")
        base = {"actor": "Lead", "reason": "example"}
        for trust, approved in product(("fresh", "aging", "stale", "unknown", "conflicted"), (False, True)):
            scope = ["bench", "shelf"]
            hold = gate.apply_safety_freeze(dict(base, scope=scope))
            key = {"freeze_id": hold["freeze_id"]}
            check = dict(base, **key, trust_state=trust, approval_recorded=approved, approver="Observer")
            expected = approved and trust in ("fresh", "aging")
            assert gate.evaluate_unfreeze_eligibility(check)["eligible"] == expected
            decision = gate.apply_unfreeze(check)
            assert decision["action_outcome"] == ("applied" if expected else "blocked")
            history = gate.get_freeze_audit(key)
            assert history["count"] == 2
            by_action = {row["action"]: row for row in history["events"]}
            event = by_action["unfreeze" if expected else "unfreeze_blocked"]
            assert event["scope"] == by_action["freeze"]["scope"] == scope
            assert event["after_state"] == ("released" if expected else "active")
            assert event["correlation_id"] == decision["correlation_id"]


def test_page_limits_and_invalid_event_types_never_invent_audit_rows():
    with _module(AUDIT, "audit_lineage") as old:
        api = old.AuditLineageEngine(":memory:")
        base = {"actor": "Reviewer", "reason": "example", "action": "review", "correlation_id": "trial"}
        events = ("rc_action", "override", "schedule_change", "print_packet")
        for bad in ("other", "", "unknown"):
            with pytest.raises(ValueError):
                api.record_audit_event(dict(base, event_type=bad))
        for i, name in enumerate(events):
            api.record_audit_event(dict(base, event_type=name, before_state={"step": i}, after_state={"step": i + 1}))
        for offset, count in product(range(6), range(6)):
            page = api.query_audit_events({"offset": offset, "limit": count})
            visible = events[offset : offset + count]
            assert page["count"] == len(visible)
            assert tuple(e["event_type"] for e in page["events"]) == visible
            for event in page["events"]:
                assert event["after_state"]["step"] == event["before_state"]["step"] + 1
        assert api.verify_audit_integrity({})["events_checked"] == 4
        assert api.verify_audit_integrity({})["status"] == "valid"


def test_original_bundle_uses_inclusive_window_for_every_history_and_all_time_audit_count():
    def seed(db, name):
        if name == "audit":
            db.execute("CREATE TABLE audit_events (id INTEGER PRIMARY KEY)")
            db.executemany("INSERT INTO audit_events VALUES (?)", [(1,), (2,)])
            return
        table, column, marker = {
            "ops": ("validation_evidence", "validated_at", 100),
            "freeze": ("freeze_audit", "timestamp", 200),
            "policy": ("policy_audit", "timestamp", 300),
        }[name]
        db.execute(f"CREATE TABLE {table} ({column} TEXT, sequence INTEGER)")
        db.executemany(f"INSERT INTO {table} VALUES (?, ?)", [(f"2026-10-0{i}", marker + i) for i in range(1, 6)])

    with _module(BUNDLE, "compliance_export", seed) as exports:
        for start, end in product(range(1, 7), repeat=2):
            request = {"from_date": f"2026-10-0{start}", "to_date": f"2026-10-0{end}"}
            page = exports.export_compliance_evidence(request, "ops", "freeze", "policy", "audit")
            evidence = page["bundle_data"]
            assert set(evidence) == set(page["bundle_contents"])
            for section, marker in (
                ("release_critical_history", 100),
                ("freeze_unfreeze_rationale", 200),
                ("policy_hits", 300),
            ):
                expected = [marker + i for i in range(5, 0, -1) if start <= i <= end]
                assert [row["sequence"] for row in evidence[section]] == expected
            assert evidence["kpi_governance_status"] == {"status": "active", "events_checked": 2}


def test_missing_capability_refuses_both_promotion_steps_without_creating_an_entry():
    with _module(BUNDLE, "compliance_export") as exports:
        sql = exports.sqlite3
        api = retired_model(BUNDLE, "wave_gate", imports={"book_builder.compliance_export": exports, "sqlite3": sql})
        gate = api.WaveGateEngine(":memory:")
        before = gate.list_capabilities({})
        for step in (gate.evaluate_wave_gate_promotion, gate.apply_wave_gate_promotion):
            for missing in ({}, {"capability_id": ""}, {"capability_id": None}):
                assert step(missing)["action_outcome"] == "blocked"
                assert gate.list_capabilities({}) == before


def test_each_unhealthy_dependency_blocks_only_its_own_work_and_recovers_on_recheck():
    # Supply two memory-only results. Never contact a printer, disk or network.
    api = retired_model(HEALTH, "integration_health", imports={"os": SimpleNamespace()})
    gate = api.IntegrationHealthMonitor()
    status = {}
    api._probe = lambda kind, target: (api.IntegrationStatus(status[target]), None)
    for label in ("a", "b"):
        gate.register_integration(label, api.IntegrationType.PRINTER, label)
    gate.register_workflow_dependency("first", ["a"])
    gate.register_workflow_dependency("both", ["a", "b"])
    for a, b in product(("red", "yellow", "green"), repeat=2):
        status.update(a=a, b=b)
        assert gate.check_integration_health({})["forced_recheck"]
        for key, needs in (("first", "a"), ("both", "ab"), ("none", "")):
            result = gate.check_workflow_allowed(key)
            blocked = [k for k in needs if status[k] != "green"]
            assert result["allowed"] is (not blocked)
            assert result["blocking_integrations"] == blocked


def test_old_exception_labels_only_promote_the_two_recognized_conditions():
    detect = retired_functions(ALERTS, "python/book_builder/exception_detection.py", "_detect_policy_violations")
    for name in ("safety_violation", "policy_violation", "other", ""):
        source = [{"order_id": str(i), "violation_type": name} for i in range(4)]
        alerts = detect._detect_policy_violations(source)
        assert [row["order_id"] for row in alerts] == ["0", "1", "2", "3"]
        known = name in ("safety_violation", "policy_violation")
        for alert in alerts:
            assert alert["severity"] == ("critical" if known else "high")
            assert alert["severity_condition"] == ("safety_violation" if known else name)


def test_old_resolution_details_keep_separate_history_and_refuse_in_place_edits():
    with _module(HISTORY, "exceptions") as records:
        api = retired_model(HISTORY, "exception_lifecycle", imports={"book_builder.exceptions": records})
        store = records.ExceptionStore(":memory:")
        tracker = api.LifecycleTracker(store)
        one, two = [
            store.create({"title": title, "owner": "Tester", "severity": "high"})["exception_id"]
            for title in ("Inspect", "Measure")
        ]
        for outcome in ("failed", "partial", "successful"):
            tracker.add_resolution(one, "workaround", "Test fixture", "Reviewer", outcome)
        before = tracker.get_history(one)
        assert [r["details"]["outcome"] for r in before] == ["failed", "partial", "successful"]
        assert tracker.get_history(two) == []
        for statement in (
            "UPDATE exception_lifecycle_events SET actor = 'Other'",
            "DELETE FROM exception_lifecycle_events",
        ):
            with pytest.raises(sqlite3.IntegrityError, match="immutable"):
                store._conn.execute(statement)
            store._conn.rollback()
            assert tracker.get_history(one) == before
