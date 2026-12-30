"""Only terminal journal evidence can clear a lost receipt reminder."""

from uuid import uuid4

import pytest

from book_builder.service.purchase_repository import receipt_rejection


def _claim(**changes):
    return {
        "command_id": uuid4(),
        "operation": "receive_po",
        "sent_revision": 9,
        "result_revision": 10,
        "result_status": "partial",
        "outcome": "conflict",
        "evidence": "conflict",
        **changes,
    }


@pytest.mark.parametrize(
    "outcome", ["conflict", "unavailable", "approval_currency", "approval_total_unknown", "above_approval_limit"]
)
def test_only_explicit_no_ops_have_a_rejection_receipt(outcome):
    claim = _claim(outcome=outcome, evidence=outcome, operation="accept_receipt")
    assert receipt_rejection(claim).model_dump(mode="json") == {
        "command_id": str(claim["command_id"]),
        "operation": "accept_receipt",
        "revision": "10",
        "outcome": outcome,
    }


@pytest.mark.parametrize(
    "changes",
    [
        {"result_revision": None},
        {"result_revision": 12},
        {"result_status": "uncertain"},
        {"result_status": "sending"},
        {"operation": "verify"},
        {"operation": "issue_po"},
        {"evidence": "unknown"},
        {"evidence": None},
        {"outcome": "unavailable"},
        {"outcome": "unknown", "evidence": "unknown"},
        {"outcome": "verified", "evidence": "verified"},
    ],
)
def test_missing_ambiguous_or_verified_evidence_never_implies_a_rejection(changes):
    assert receipt_rejection(None) is None
    assert receipt_rejection(_claim(**changes)) is None
