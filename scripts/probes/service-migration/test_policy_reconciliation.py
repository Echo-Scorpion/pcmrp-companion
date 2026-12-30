"""Synthetic policy conflicts must not turn into an implicit migration."""

import copy

import pytest
from policy_reconciliation import compare_policy
from profile_inventory import InventoryError


def capture(source):
    return {
        "schema": "companion-policy-capture-1",
        "sourceId": source,
        "tables": {
            "overrides": [
                {
                    "part_number": "TEST-1",
                    "ticket_type": "CNC Plasma",
                    "has_print": None,
                    "print_file": None,
                    "locate": None,
                    "notes": None,
                    "is_raw_material": False,
                }
            ],
            "part_types": [
                {
                    "name": "CNC Plasma",
                    "color": "#000000",
                    "description": "Synthetic",
                    "sort_order": 1,
                    "is_work_order": True,
                    "is_builtin": False,
                    "show_in_production_orders": True,
                    "show_in_shipout": False,
                    "default_lead_time_days": 5,
                }
            ],
            "part_lead_overrides": [],
        },
    }


def test_same_counts_do_not_hide_conflict_or_choose_newer_timestamp():
    shared, local = capture("shared"), capture("laptop")
    shared["tables"]["overrides"][0]["notes"] = "Shared selection"
    local["tables"]["overrides"][0].update(notes="Local selection", updated_at="2099-01-01")
    before = copy.deepcopy((shared, local))
    result = compare_policy(shared, local)
    row = result["comparisons"][0]
    assert row["state"] == "conflict" and row["differentFields"] == ["notes"]
    assert row["sharedIdentity"] == ["shared", "overrides", "TEST-1"]
    assert row["localIdentity"] == ["laptop", "overrides", "TEST-1"]
    assert result["retainedFields"]["local"]["overrides"] == ["updated_at"]
    assert result["transferReady"] is False
    assert (shared, local) == before


def test_local_only_lead_is_preserved_without_activating_it():
    shared, local = capture("shared"), capture("laptop")
    local["tables"]["part_lead_overrides"] = [{"part_number": "TEST-1", "lead_days": 12}]
    result = compare_policy(shared, local)
    assert result["comparisons"][-1]["state"] == "local-only"
    assert result["comparisons"][-1]["sharedIdentity"] is None
    assert not result["transferReady"]


def test_unknown_named_type_is_a_finding_not_fab():
    shared, local = capture("shared"), capture("laptop")
    local["tables"]["part_types"] = []
    before = copy.deepcopy(local)
    result = compare_policy(shared, local)
    assert result["findings"]["local"] == [{"table": "overrides", "key": "TEST-1", "reason": "unknown-part-type"}]
    assert local == before


@pytest.mark.parametrize(
    "table,field,duplicate", [("overrides", "part_number", " test-1 "), ("part_types", "name", "cnc plasma")]
)
def test_ambiguous_normalized_identities_are_rejected(table, field, duplicate):
    shared, local = capture("shared"), capture("laptop")
    row = dict(local["tables"][table][0], **{field: duplicate})
    local["tables"][table].append(row)
    with pytest.raises(InventoryError, match="duplicate normalized"):
        compare_policy(shared, local)


def test_null_is_not_false_but_sqlite_and_postgres_boolean_encodings_match():
    shared, local = capture("shared"), capture("laptop")
    local["tables"]["overrides"][0].update(has_print=0, is_raw_material=0)
    result = compare_policy(shared, local)
    assert result["comparisons"][0]["differentFields"] == ["has_print"]


def test_retained_fields_change_capture_hash_without_choosing_business_values():
    shared, local = capture("shared"), capture("laptop")
    first = compare_policy(shared, local)
    local["tables"]["overrides"][0]["post_process"] = "retained historical value"
    second = compare_policy(shared, local)
    assert first["captures"]["local"] != second["captures"]["local"]
    assert first["comparisons"] == second["comparisons"]
    assert second["retainedFields"]["local"]["overrides"] == ["post_process"]


@pytest.mark.parametrize(
    "mutation,reason",
    [
        (lambda c: c["tables"].pop("part_lead_overrides"), "Every policy table"),
        (lambda c: c["tables"]["overrides"][0].pop("notes"), "omits required"),
        (lambda c: c["tables"]["overrides"][0].update(unreviewed="value"), "unclassified"),
        (lambda c: c["tables"]["overrides"][0].update(has_print=2), "boolean"),
        (lambda c: c["tables"]["part_types"][0].update(sort_order=float("nan")), "sort order"),
        (lambda c: c["tables"]["overrides"][0].update(ticket_type=[]), "text field"),
        (lambda c: c["tables"]["overrides"][0].update(updated_at=float("nan")), "finite JSON"),
        (lambda c: c.update(sourceId="shared"), "distinct source"),
    ],
)
def test_invalid_capture_fails_without_partial_comparison(mutation, reason):
    shared, local = capture("shared"), capture("laptop")
    mutation(local)
    with pytest.raises(InventoryError, match=reason):
        compare_policy(shared, local)


@pytest.mark.parametrize("days", [True, "5", None])
def test_invalid_lead_values_are_retained_as_findings(days):
    shared, local = capture("shared"), capture("laptop")
    local["tables"]["part_lead_overrides"] = [{"part_number": "TEST-1", "lead_days": days}]
    result = compare_policy(shared, local)
    assert result["findings"]["local"][0]["reason"] == "invalid-lead-days"


@pytest.mark.parametrize("days", [12, 12.0, 1.5, 0, -1])
def test_existing_numeric_lead_values_are_preserved(days):
    shared, local = capture("shared"), capture("laptop")
    shared["tables"]["part_lead_overrides"] = [{"part_number": "TEST-1", "lead_days": float(days)}]
    local["tables"]["part_lead_overrides"] = [{"part_number": "TEST-1", "lead_days": days}]
    before = copy.deepcopy((shared, local))
    result = compare_policy(shared, local)
    assert result["comparisons"][-1]["state"] == "same-business-values"
    assert not result["findings"]["local"] and not result["findings"]["shared"]
    assert (shared, local) == before


def test_boolean_lead_is_not_an_equivalent_numeric_duration():
    shared, local = capture("shared"), capture("laptop")
    shared["tables"]["part_lead_overrides"] = [{"part_number": "TEST-1", "lead_days": 1}]
    local["tables"]["part_lead_overrides"] = [{"part_number": "TEST-1", "lead_days": True}]
    result = compare_policy(shared, local)
    assert result["comparisons"][-1]["state"] == "conflict"
    assert result["findings"]["local"][0]["reason"] == "invalid-lead-days"


def test_part_type_default_retains_its_integer_contract():
    shared, local = capture("shared"), capture("laptop")
    local["tables"]["part_types"][0]["default_lead_time_days"] = 1.5
    result = compare_policy(shared, local)
    assert result["findings"]["local"][0]["reason"] == "invalid-lead-days"


def test_no_positive_override_is_not_replaced_with_a_default():
    shared, local = capture("shared"), capture("laptop")
    shared["tables"]["part_lead_overrides"] = [{"part_number": "TEST-1", "lead_days": 0}]
    local["tables"]["part_lead_overrides"] = [{"part_number": "TEST-1", "lead_days": 5}]
    result = compare_policy(shared, local)
    assert result["comparisons"][-1]["differentFields"] == ["lead_days"]
    assert not result["findings"]["shared"]


def test_row_limit_is_checked_before_comparison(monkeypatch):
    import policy_reconciliation

    monkeypatch.setattr(policy_reconciliation, "MAX_ROWS", 1)
    shared, local = capture("shared"), capture("laptop")
    local["tables"]["overrides"].append(dict(local["tables"]["overrides"][0], part_number="TEST-2"))
    with pytest.raises(InventoryError, match="row bound"):
        compare_policy(shared, local)
