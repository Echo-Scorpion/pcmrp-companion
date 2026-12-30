"""Regression checks for retiring dormant prototype application surfaces."""

from __future__ import annotations

import pytest

from book_builder.main import IPCHandler


@pytest.fixture
def handler(tmp_path) -> IPCHandler:
    instance = IPCHandler(
        pcmrp_data_path=None,
        db_path=str(tmp_path / "companion.db"),
        snapshot_db_path=str(tmp_path / "snapshot.db"),
    )
    try:
        yield instance
    finally:
        instance.db.close()
        instance.snapshot.close()


RETIRED_METHODS = (
    # Generic job and report-scheduling contracts.
    "get_pending_job_count",
    "queue_print",
    "list_jobs",
    "create_report_schedule",
    "get_report_schedules",
    "update_report_schedule",
    "deactivate_report_schedule",
    "execute_report_run",
    "get_report_run_history",
    # Prototype release readiness and end-of-day workflows.
    "evaluate_release_readiness",
    "execute_release_candidate",
    "get_eod_status",
    "get_eod_transaction_summary",
    "submit_eod_closeout",
    "check_eod_gate",
    # Prototype consistency, exception, mismatch, and release-gating workflows.
    "get_consistency_workspace",
    "pivot_consistency_scope",
    "get_decision_trace",
    "record_upstream_change",
    "assess_downstream_risk",
    "assess_downstream_risks_batch",
    "get_upstream_changes",
    "get_change_trace",
    "propagate_trust_state",
    "get_pending_mismatches",
    "execute_mismatch_resolution",
    "get_resolution_history",
    "preview_batch_resolution",
    "execute_batch_resolution",
    "create_exception",
    "reassign_exception",
    "list_exceptions",
    "set_exception_sla",
    "set_escalation_path",
    "trigger_escalation",
    "get_exception_escalation_status",
    "get_exception_history",
    "update_exception_status",
    "add_resolution_action",
    "evaluate_critical_exceptions",
    "get_decision_policy",
    "start_exception_monitoring",
    "stop_exception_monitoring",
    "evaluate_release_gate",
    "record_mismatch_rate",
    "get_mismatch_rate_history",
    "generate_evidence_pack",
    "get_evidence_pack_history",
    "export_evidence_pack",
    # Prototype governance and wave-gate catalogs.
    "list_rc_operations",
    "get_rc_operation",
    "add_rc_operation",
    "update_rc_operation",
    "record_validation_evidence",
    "evaluate_evidence_completeness",
    "query_evidence_catalog",
    "export_evidence_catalog",
    "apply_safety_freeze",
    "list_active_freezes",
    "check_freeze_enforcement",
    "evaluate_unfreeze_eligibility",
    "apply_unfreeze",
    "get_freeze_audit",
    "evaluate_policy",
    "request_approval",
    "record_approval_decision",
    "check_approval_status",
    "list_pending_approvals",
    "evaluate_policy_flags",
    "add_policy_flag",
    "list_policy_flags",
    "remove_policy_flag",
    "get_policy_audit",
    "evaluate_wave_gate_promotion",
    "apply_wave_gate_promotion",
    "list_capabilities",
    "get_capability_status",
    "get_promotion_history",
    "export_compliance_evidence",
    "get_gs1_normalization_status",
    "get_blast_radius",
    "get_kpi_dashboard",
    "get_role_summary",
)


def test_dormant_prototype_ipc_methods_are_not_exposed(handler: IPCHandler) -> None:
    for method in RETIRED_METHODS:
        assert method not in handler.handlers
        with pytest.raises(KeyError, match=f"Unknown method: {method}"):
            handler.handle_request(method, {})


def test_required_shared_support_and_print_contracts_remain_exposed(
    handler: IPCHandler,
) -> None:
    retained_methods = (
        "deliver_production_book",
        "deliver_individual_work_orders",
        "list_print_jobs",
        "get_production_document_delivery",
        "retry_production_document_job",
        "reprint_production_document_job",
        "get_snapshot_status",
        "log_error",
    )

    assert set(retained_methods) <= handler.handlers.keys()
