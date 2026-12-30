"""Check legacy prototype decisions separately from the current make and buy planner."""

from itertools import product

import pytest

from tests.retired_function import retired_model

POLICY = "194bf9bb7d4ecfe686fbb776072b8da5749d3722"
PACKET = "63eb4d8ebfb2ed4436b8ff21abad23293c6f37c4"
VENDORS = "8d86613e0f699336a4a4e79c79e58f3e55ad7b30"
INVENTORY = "414e4e8d85e7206d1362a9d3247561b259fb7597"
QUEUE = "d5876e1199e4da55ae62beab1f014545f22f171d"


def _buyer(commit, name):
    queue = retired_model(commit, "shortage_triage")
    return retired_model(commit, name, imports={"book_builder.shortage_triage": queue})


def test_legacy_cost_exceptions_require_reasons_above_the_price_limit_or_at_the_due_limit():
    api = _buyer(VENDORS, "vendor_decisions")
    expected = 0
    for change, hours, why, decision in product(
        (-5001, -5000, 0, 5000, 5001),
        (None, 0, 24, 25),
        ("  ", " Reviewed "),
        ("approve", "defer", "reject", "escalate"),
    ):
        api._SIMULATED_VENDOR_DATA["P"] = {
            "last_cost": 7000,
            "quoted_cost": 7000 + change,
            "due_date_risk_hours": hours,
        }
        payload = {"actor": "Examiner", "part_number": "P", "rationale": why, "decision_type": decision}
        result = api.record_purchasing_decision(payload)
        reason_needed = abs(change) > 5000 or (hours is not None and hours <= 24)
        if reason_needed and not why.strip():
            assert result["action_outcome"] == "blocked" and result["code"] == "RATIONALE_REQUIRED"
        else:
            assert result["action_outcome"] == "applied"
            assert result["audit_record"].get("rationale", "") == why.strip()
            expected += 1
        assert len(api.get_audit_history()) == expected


def test_policy_edits_touch_exactly_the_named_part_and_only_accepted_values_report_a_recalculation():
    api = _buyer(POLICY, "replenishment_policy")
    # The old engine simulated recalculation with a receipt. There was no worker.
    primary = {"part_number": "P"}
    edit = dict(primary, actor="Reviewer", effective_date="2090-01-01")
    for field in ("min", "max", "reorder_point", "safety_stock"):
        for bad in (-1, 2.5, "three"):
            rejection = api.update_replenishment_policy(dict(edit, updates={field: bad}))
            assert rejection["action_outcome"] == "failed"
            assert [r["field"] for r in rejection["field_errors"]] == [field]
            assert "recalculation" not in rejection
    for key, value in (
        ("actor", "  "),
        ("effective_date", "bad"),
        ("effective_date", "2000-01-01"),
        ("trust_state_override", "degraded"),
        ("trust_state_override", "stale"),
    ):
        result = api.update_replenishment_policy(edit | {key: value, "updates": {"min": 1}})
        assert result["action_outcome"] in ("blocked", "failed")
        assert "recalculation" not in result
    assert not api.get_policy_history(primary)["history"]
    for i in (0, 3, 8):
        updated = api.update_replenishment_policy(dict(edit, updates={"min": i}, reason=" Refresh "))
        assert updated["action_outcome"] == "applied"
        assert updated["audit_record"]["after"] == {"min": i}
        assert updated["audit_record"]["reason"] == "Refresh"
        assert updated["recalculation"]["status"] == "triggered"
    history = api.get_policy_history(primary)["history"]
    assert len(history) == 3
    assert {row["after"]["min"] for row in history} == {0, 3, 8}
    assert not api.get_policy_history({"part_number": "Q"})["history"]


def test_old_priority_is_monotone_across_quantity_lead_and_due_date_caps():
    api = retired_model(QUEUE, "shortage_triage")
    for due, qty, lead in product((-2, 0, 3, 15, 30, 60), (-1, 0, 10, 50, 100, 200, 201), (0, 6, 30, 60, 61)):
        score = api.compute_risk_score(due, qty, lead)
        urgency = 50 * (30 - min(30, max(0, due))) / 30
        size = 30 * min(qty, 200) / 200
        cost = 20 * min(lead, 60) / 60
        assert score == pytest.approx(0 if qty <= 0 else round(urgency + size + cost, 1))
        assert 0 <= score <= 100
        assert api.compute_risk_score(due + 1, qty, lead) <= score
        assert api.compute_risk_score(due, qty + 1, lead) >= score
        assert api.compute_risk_score(due, qty, lead + 1) >= score


def test_filtering_aerial_progress_keeps_identical_parts_separate_and_never_invents_an_order():
    api = retired_model(INVENTORY, "inventory_context")
    api._SIMULATED_PROGRESS = {
        "S": [
            {"aerial": air, "part_number": "SEAL", "stage": "pending", "qty_required": need, "qty_complete": 0}
            for air, need in (("A", 3), ("B", 7))
        ]
    }
    for missing in ({}, {"order_id": ""}, {"aerial": "A"}):
        result = api.get_part_progress(missing)
        assert result["parts"] == [] and result["error"] == "order_id is required"
    for aerial, expected in ((None, [3, 7]), ("A", [3]), ("B", [7]), ("X", [])):
        progress = api.get_part_progress({"order_id": "S", "aerial": aerial})
        assert [x["qty_required"] for x in progress["parts"]] == expected
    for word in ("powder coat", "powdercoat", "powder-coat"):
        for change in (str.lower, str.upper, str.title):
            assert api.classify_finish_status(change("Paint and " + word)) == "powdercoat"


def test_readiness_distinguishes_missing_inputs_from_a_stale_source_with_all_documents():
    api = retired_model(PACKET, "packet_readiness")
    kinds = ("routing", "drawings", "bom_notes", "revision_metadata")
    for state in ("fresh", "aging", "stale", "degraded", "conflicted"):
        for flags in product((False, True), repeat=4):
            pack = {k: [{"id": k}] for k, ok in zip(kinds, flags, strict=True) if ok}
            result = api.evaluate_packet_readiness(
                {"working_set": [{"id": "A"}], "trust_state": state}, artifact_lookup=lambda _, data=pack: data
            )
            trusted = state in ("fresh", "aging")
            assert result["fail_closed"] is (not trusted)
            assert result["completeness_pct"] == sum(flags) * 25
            assert result["gate"] == ("Ready" if all(flags) and trusted else "Blocked")
            assert bool(result["validated_artifact_manifest"]) == (all(flags) and trusted)
            for kind in kinds:
                line = result["checks"][kind]
                assert line["passed"] == (kind in pack)
                if kind not in pack:
                    assert line["reason_code"] and line["remediation_text"]


def test_counting_artifacts_was_not_proof_that_each_job_had_one():
    api = retired_model(PACKET, "packet_readiness")
    jobs = [{"id": "A"}, {"id": "B"}]
    duplicated = {k: [{"job": "A"}, {"job": "A"}] for k in ("routing", "drawings", "bom_notes", "revision_metadata")}
    result = api.evaluate_packet_readiness(
        {"working_set": jobs, "trust_state": "fresh"}, artifact_lookup=lambda _: duplicated
    )
    assert result["gate"] == "Ready"
    assert {doc["job"] for part in duplicated.values() for doc in part} == {"A"}
    assert {entry["id"] for entry in jobs} == {"A", "B"}
