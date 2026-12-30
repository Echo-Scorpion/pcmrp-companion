"""Only matched lot issues in one owner-retained export can identify jobs."""

import json

import pytest
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

from book_builder.service.lot_trace import compare_lot, parse_lot_export, retain_lot_export
from book_builder.service.store import Forbidden, StoreConflict


def trace(generation_id="a" * 64):
    identity = {"part_number": "COMP", "lot": "Batch-7", "receipt_id": "R1", "unit": "EA"}
    return {
        "generation_id": generation_id,
        "part_number": "COMP",
        "source_reference": "Reviewed trace sheet 102",
        "receipts": [
            {**identity, "receiver": "000123", "po_number": "000516", "item_number": "0001", "quantity": "5", "state": "accepted"}
        ],
        "issues": [
            {**identity, "issue_id": f"I{i}", "job": f"WO-{i}", "parent": f"ROOT-{i}", "quantity": "2", "state": "issued"}
            for i in (1, 2)
        ],
    }


def compare(facts, lot="Batch-7"):
    return compare_lot(parse_lot_export(json.dumps(facts).encode()), lot)


def test_exact_trace_links_two_issues_and_never_promotes_a_part_or_date_match():
    facts = trace()
    facts["issues"].append({**facts["issues"][0], "issue_id": "I3", "job": "OTHER", "receipt_id": None})
    result = compare(facts)
    assert [row.job for row in result.confirmed] == ["WO-1", "WO-2"]
    assert [gap.issue_id for gap in result.gaps] == ["I3"]
    assert not compare(facts, "batch-7").confirmed
    assert not compare(facts, "Batch-70").receipts


@pytest.mark.parametrize(
    "change",
    [
        {"receipt_id": "another-receipt"},
        {"lot": None},
        {"lot": "Batch-8"},
        {"unit": "BOX"},
        {"state": "reversed"},
        {"quantity": "6"},
        {"issue_id": "I2"},
    ],
)
def test_unknown_reversed_ambiguous_or_excess_issue_is_never_confirmed(change):
    facts = trace()
    facts["issues"][0].update(change)
    result = compare(facts)
    assert all(row.job != "WO-1" for row in result.confirmed)
    assert result.gaps
    if "quantity" in change or "issue_id" in change:
        assert not result.confirmed


def test_held_duplicate_or_wrong_part_is_not_evidence_of_consumption():
    facts = trace()
    facts["receipts"][0]["state"] = "held"
    assert not compare(facts).confirmed
    facts = trace()
    facts["receipts"] *= 2
    assert not compare(facts).confirmed
    facts = trace()
    facts["issues"][0]["part_number"] = "OTHER"
    with pytest.raises(ValueError):
        compare(facts)


def test_signed_lot_search_uses_only_enrolled_source_evidence_and_purchasing_access(operations, signing_key, policies):  # noqa: F811
    _, _, _, owner = policies
    _, page = call(operations, signing_key, "/inventory/query", {})
    query = {
        "generation_id": page["generation_id"],
        "policy_revision": page["policy_revision"],
        "expected_context": context(operations),
        "part_number": "COMP",
        "lot": "Batch-7",
    }
    path = "/inventory/lot-trace"
    status, reply = call(operations, signing_key, path, query)
    assert status == 200 and reply["trace"] is None
    payload = json.dumps(trace(query["generation_id"])).encode()
    assert retain_lot_export(owner, payload)
    assert not retain_lot_export(owner, payload)
    with pytest.raises(StoreConflict):
        retain_lot_export(owner, payload.replace(b"WO-1", b"WO-7"))
    status, reply = call(operations, signing_key, path, query)
    assert status == 200 and len(reply["trace"]["confirmed"]) == 2
    assert reply["generation_id"] == query["generation_id"] and reply["context"] == query["expected_context"]
    operator_query = {**query, "expected_context": context(operations, sid=OPERATOR.sid)}
    assert call(operations, signing_key, path, operator_query, sid=OPERATOR.sid)[0] == 200
    owner.execute("UPDATE companion_service.principals SET purchasing=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        call(operations, signing_key, path, operator_query, sid=OPERATOR.sid)
    assert call(operations, signing_key, path, {**query, "generation_id": "c" * 64}) == (409, {"error": "stale_inventory"})
