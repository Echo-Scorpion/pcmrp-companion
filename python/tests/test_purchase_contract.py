"""The buyer endpoints share a 409 response with the installed client."""

import json
from typing import get_args
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.api import ErrorResponse, openapi
from book_builder.service.purchase_dispatch import DISPATCH, permission_for
from book_builder.service.purchase_operations import POSTING_OPERATIONS, RECEIVING
from book_builder.service.purchase_values import (
    PurchaseAction,
    PurchaseCommand,
    PurchaseConflict,
    PurchaseDetailQuery,
    PurchaseErrorCode,
)


def test_receiving_grants_cover_only_the_declared_native_receipt_actions():
    assert RECEIVING == {"receive_po", "accept_receipt", "reject_receipt", "correct_receipt"}
    assert POSTING_OPERATIONS == RECEIVING | {"issue_po", "amend_po", "cancel_po"}
    assert set(get_args(PurchaseAction)).intersection(POSTING_OPERATIONS) == RECEIVING
    assert DISPATCH == RECEIVING | {"issue", "approve_issue", "verify"}
    for operation in POSTING_OPERATIONS:
        expected = "receive_purchases" if operation in RECEIVING else "approve_purchases"
        assert permission_for(operation) == expected


def test_receipt_recovery_is_optional_and_only_for_the_current_purchase_order():
    order = {"order_id": "12"}
    key = uuid4()
    assert "receipt_command_id" not in PurchaseDetailQuery(**order).model_dump()
    read = PurchaseDetailQuery(**order, receipt_command_id=key)
    assert read.model_dump(mode="json")["receipt_command_id"] == str(key)
    with pytest.raises(ValidationError):
        PurchaseDetailQuery(**order, revision="3", receipt_command_id=read.receipt_command_id)
    with pytest.raises(ValidationError):
        PurchaseDetailQuery(**order, receipt_command_id="unknown")


def test_purchase_conflicts_match_the_actual_http_response_type():
    contract = openapi()
    codes = set(get_args(PurchaseErrorCode))
    assert {
        "above_approval_limit",
        "approval_currency",
        "approval_total_unknown",
        "manual_supplier",
        "invalid_correction",
    } <= codes
    for path in ("/purchase-orders/save", "/purchase-orders/command"):
        conflict = contract["paths"][path]["post"]["responses"]["409"]["content"]["application/json"]["schema"]
        assert conflict == {"$ref": "#/components/schemas/ErrorResponse"}
        assert codes <= set(contract["components"]["schemas"]["ErrorResponse"]["properties"]["error"]["enum"])
    for code in codes:
        assert ErrorResponse.model_validate({"error": str(PurchaseConflict(code))}).error == code
    with pytest.raises(ValidationError):
        ErrorResponse.model_validate({"error": "unknown_vendor_state"})


def test_legacy_approval_replay_keeps_its_exact_command_bytes():
    previous = {
        "expected_context": {"instance_id": str(uuid4()), "actor_sid": "S-1-5-21-1-2-3-1001"},
        "order_id": "704",
        "expected_revision": "5",
        "action": "approve",
        "reason": "",
        "receipt": None,
        "debit_number": None,
        "credit": None,
    }
    wire = json.dumps(previous, separators=(",", ":"))
    assert PurchaseCommand.model_validate_json(wire).model_dump_json() == wire
    assert PurchaseDetailQuery(order_id="704").model_dump() == {"order_id": "704", "revision": None}
    for action in ("accept_schedule", "route_approval", "withdraw_approval_route", "withdraw_schedule"):
        with pytest.raises(ValidationError):
            PurchaseCommand.model_validate_json(json.dumps(previous | {"action": action}))
    for flag in ({"acting_for": "5"}, {"planning_token": "a" * 64}):
        with pytest.raises(ValidationError):
            PurchaseCommand.model_validate_json(json.dumps(previous | {"action": "submit"} | flag))


@pytest.mark.parametrize(
    "lookup",
    [
        {"trace": {"through": "16"}},
        {"approvers_for": "16"},
        {"review": "change", "review_revision": "16"},
    ],
)
def test_current_lookups_cannot_change_a_frozen_document_or_check_a_post(lookup):
    order = {"order_id": "704"}
    assert PurchaseDetailQuery(**order, **lookup)
    for other in (
        {"revision": "2"},
        {"receipt_command_id": uuid4()},
        {"trace": {"through": "16"}},
        {"approvers_for": "16"},
        {"review": "change", "review_revision": "16"},
    ):
        if other != lookup:
            with pytest.raises(ValidationError):
                PurchaseDetailQuery(**order, **lookup, **other)
