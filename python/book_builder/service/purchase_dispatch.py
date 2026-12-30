"""Dispatch one committed immutable PC/MRP intent. Reconciliation never calls apply."""

import json
import re
from copy import deepcopy
from datetime import UTC, datetime
from uuid import UUID, uuid5

from .purchase_delivery import REFUSALS, freight_matches, posting_destination
from .purchase_freight import shipment_freight
from .purchase_limits import enforce_amount
from .purchase_operations import RECEIVING, permission_for
from .purchase_preflight import check_native_text, validate_native_order
from .purchase_receipts import balances, fulfillment_state, validate_receipt
from .purchase_repository import (
    append_order,
    check_duplicates,
    current_version,
    document_of,
    employee_name,
    order_detail,
    receipts,
)
from .purchase_routing import verify_assignment
from .purchase_schedule import check_review_context, retire_dates
from .purchase_terms import verify_award
from .purchase_values import DeliverySupport, PurchaseConflict, PurchasePostingReadiness, ReceiptEntry
from .source_check import read_source_check
from .store import Forbidden
from .users import authorize_permission

DISPATCH = {"approve_issue", "issue", "verify", *RECEIVING}
NUMBER = re.compile(r"[0-9]{6}")


def support(delivery):
    enabled = tuple(sorted(delivery.enabled_operations()))
    return DeliverySupport(available=bool(enabled), operations=enabled)


def _intent(actor, previous, order, command, key, actor_name):
    doc = order.document
    operation = command.action if command.receipt else doc.change
    last = previous["previous_operation_id"]
    payload = {
        "operation": operation,
        "operation_id": str(
            uuid5(key, f"{command.expected_context.instance_id}:{actor.sid}:{order.order_id}:{order.revision}")
        ),
        "order_id": order.order_id,
        "revision": str(int(order.revision) + 1),
        "previous_operation_id": str(last) if last else None,
        "actor_id": actor.sid,
        "actor_name": actor_name,
        "po_number": order.po_number,
        "supplier_id": doc.supplier_id,
        "supplier_name": doc.supplier_name,
        "currency": doc.currency,
        "terms": doc.terms,
        "ship_to": doc.ship_to,
        "reference": doc.reference,
        "notes": doc.notes,
        "related_document": doc.related_document,
        "freight": doc.freight,
        "reason": command.reason if command.receipt else doc.change_reason or command.reason,
        "delivery_date": doc.delivery_date.isoformat() if doc.delivery_date else None,
        "lines": [
            {
                "line_id": str(item.line_id),
                "part_number": item.part_number,
                **({"vendor_part_number": item.catalog.vendor_part_number} if item.catalog else {}),
                "description": item.description,
                "stock_unit": item.stock_unit,
                "stock_quantity": item.stock_quantity,
                "purchase_unit": item.purchase_unit,
                "purchase_quantity": item.purchase_quantity,
                "units_per_purchase": item.units_per_purchase,
                "price": item.offer.price,
                "discount_percent": item.offer.discount_percent,
                "tax_percent": item.offer.tax_percent,
                "expected_date": item.expected_date.isoformat(),
                "request_id": item.request_id,
                "reply_revision": item.offer.revision,
            }
            for item in doc.lines
        ],
    }
    if command.receipt:
        payload["receipt"] = command.receipt.model_dump(mode="json")
        if operation == "receive_po":
            payload["freight_allocation"] = shipment_freight(order, command)
    return payload


def _authorize_fee(connection, actor, row, intent):
    if extra := intent.get("freight_allocation", {}).get("extra"):
        authorize_permission(connection, actor, "approve_purchases")
        enforce_amount(connection, actor, document_of(row), order_id=row["order_id"], extra=extra)


def claim(connection, actor, previous, command, key, digest, capabilities, catalog, *, assignment=None):
    order = order_detail(connection, previous)
    if order.document.blanket:
        raise PurchaseConflict("invalid_order_transition")
    if command.action == "verify":
        if not order.pending_operation:
            raise PurchaseConflict("invalid_order_transition")
        intent = previous["intent"]
    else:
        if command.receipt:
            validate_receipt(order, command)
        else:
            required = "submitted" if command.action == "approve_issue" else "approved"
            if order.status != required:
                raise PurchaseConflict("invalid_order_transition")
            if order.document.change != "cancel_po":
                verify_award(connection, order.document, order.order_id, catalog)
                check_duplicates(connection, order.document, order.order_id)
        intent = _intent(actor, previous, order, command, key, employee_name(connection, actor, for_delivery=True))
    authorize_permission(connection, actor, permission_for(intent["operation"]))
    if intent["operation"] not in capabilities.operations:
        raise PurchaseConflict("delivery_unavailable")
    if command.action != "verify":
        _authorize_fee(connection, actor, previous, intent)
        validate_native_order(order.document, intent["operation"])
        if not command.receipt:
            check_native_text(intent["reason"], 4096, "invalid_native_reason")
    return append_order(
        connection,
        actor,
        previous,
        document=order.document,
        status="sending",
        action=command.action,
        reason=intent["reason"],
        key=key,
        digest=digest,
        intent=intent,
        # Counts and lot authorizations are signed Companion evidence. Never
        # change the native payload or its verification request.
        evidence=(assignment or {}) | command.model_dump(mode="json", include={"slip_quantity", "inspection_revision"}),
    )


def _verified(outcome, intent):
    number = outcome.get("po_number")
    if not isinstance(number, str) or not NUMBER.fullmatch(number):
        return False
    if intent["po_number"] and intent["po_number"] != number:
        return False
    evidence = outcome.get("evidence")
    if not isinstance(evidence, dict) or not evidence:
        return False
    if receipt := intent.get("receipt"):
        if not freight_matches(intent, evidence):
            return False
        receiver = outcome.get("receiver_number")
        if not isinstance(receiver, str) or not NUMBER.fullmatch(receiver):
            return False
        if receipt.get("receiver_number") and receiver != receipt["receiver_number"]:
            return False
        if intent["operation"] == "reject_receipt":
            debit = evidence.get("debit_number")
            if not isinstance(debit, str) or not NUMBER.fullmatch(debit) or debit == receiver:
                return False
    return True


def _deliver(delivery, intent, verify):
    # A disconnect, malformed receipt or failed verification never gives permission to post again.
    try:
        method = delivery.verify if verify else delivery.deliver
        outcome = method(deepcopy(intent))
        if isinstance(outcome, dict):
            if not verify and outcome.get("status") in {"conflict", "unavailable"}:
                if outcome["status"] == "conflict" and outcome.get("reason") in REFUSALS:
                    return {"status": "conflict", "reason": outcome["reason"]}
                return {"status": outcome["status"]}
            if outcome.get("status") == "verified" and _verified(outcome, intent):
                serialized = json.dumps(outcome, allow_nan=False)
                if len(serialized) <= 65536 and "\\u0000" not in serialized:
                    return json.loads(serialized)
    except (OSError, TypeError, ValueError, RuntimeError):
        pass
    return {"status": "unknown"}


def _settle(connection, actor, prior, intent, outcome):
    operation = intent["operation"]
    document = document_of(prior)
    confirmed = outcome["status"] == "verified"
    action = outcome["status"]
    previous_receipts = receipts(connection, prior)
    if confirmed:
        action = operation
        retire_dates(connection, prior, intent)
        if operation in RECEIVING:
            entry = ReceiptEntry.model_validate_json(
                json.dumps(
                    intent["receipt"]
                    | {
                        "receiver_number": outcome["receiver_number"],
                        "actor": intent.get("actor_name") or prior["actor_name"],
                        "debit_number": outcome["evidence"].get("debit_number"),
                        "recorded_at": datetime.now(UTC).isoformat(),
                        "operation": operation,
                        "reason": intent["reason"],
                    }
                )
            )
            previous_receipts = (*previous_receipts, entry)
        status = "cancelled" if operation == "cancel_po" else fulfillment_state(balances(document, previous_receipts))
    elif action == "unknown":
        status = "uncertain"
    elif action in {"approval_route_expired", "approval_route_changed"}:
        # This explicit refusal occurs before delivery. The temporary
        # decision cannot become an independently approved order.
        status = "submitted"
    elif operation in RECEIVING:
        status = fulfillment_state(balances(document, previous_receipts))
    else:
        # A guaranteed no-op preserves the approval, never invents PO coverage.
        status = "approved"
    return append_order(
        connection,
        actor,
        prior,
        document=document,
        status=status,
        action=action,
        # The sending revision keeps the operator's original reason.
        reason=REFUSALS.get(outcome.get("reason"), "") if action == "conflict" else intent["reason"],
        intent=intent,
        evidence=outcome,
        verified_id=UUID(intent["operation_id"]) if confirmed else None,
        po_number=outcome.get("po_number"),
        issue=confirmed and operation in {"issue_po", "amend_po"},
    )


def _needs_supplier_check(row):
    return row["action"] != "verify" and row["intent"]["operation"] in {"issue_po", "amend_po"}


def _purchase_check(check_file, state):
    return read_source_check(
        check_file, state["instance_id"], state["source_instance_id"], state["active_generation"], str(state["cursor"])
    )


def posting_readiness(connection, actor, delivery, capabilities, check_file, state):
    """Report the employee's current grants within this authorized read transaction."""

    def allowed(operation):
        try:
            authorize_permission(connection, actor, permission_for(operation))
        except Forbidden:
            return False
        return True

    return PurchasePostingReadiness(
        destination=posting_destination(delivery, capabilities.operations),
        approve=allowed("issue_po"),
        receive=allowed("receive_po"),
        source_check=_purchase_check(check_file, state),
        checked_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
    )


def require_current_source(check_file, state, row):
    """Use the same successful check as Inventory, including quiet unchanged days."""
    if not _needs_supplier_check(row):
        return
    check = _purchase_check(check_file, state)
    if check.outcome not in {"unchanged", "published"} or check.overdue:
        raise PurchaseConflict("source_unverified")


def dispatch(
    store, delivery, actor, row, supplier_lookup, approved_generation, source_check_file, *, reviewed_plan=None
):
    intent = row["intent"]
    verify = row["action"] == "verify"
    assignment = (row["evidence"] or {}).get("assignment") if row["action"] == "approve_issue" else None
    permission = permission_for(intent["operation"])
    try:
        # Verify the supplier outside the service transaction, then check the
        # selected generation and the employee grant once more before posting.
        check_supplier = _needs_supplier_check(row)
        generation = supplier_lookup(actor, intent) if check_supplier else None
        with store.transaction() as connection:
            state = store.state(connection)
            authorize_permission(connection, actor, permission)
            if not verify and permission == "approve_purchases":
                if assignment:
                    verify_assignment(connection, actor, row, document_of(row), assignment["revision"])
                enforce_amount(connection, actor, document_of(row), order_id=row["order_id"])
            if not verify:
                if reviewed_plan:
                    check_review_context(reviewed_plan, state)
                _authorize_fee(connection, actor, row, intent)
            require_current_source(source_check_file, state, row)
    except PurchaseConflict as stopped:
        outcome = {"status": str(stopped)}
    except Forbidden:
        outcome = {"status": "unknown" if verify else "approval_route_changed" if assignment else "unavailable"}
    else:
        # No DB transaction or global service lock is held across the external call.
        if check_supplier and (
            not generation or generation != approved_generation or generation != state["active_generation"]
        ):
            outcome = {"status": "supplier_unavailable"}
        else:
            outcome = _deliver(delivery, intent, verify)
    # Always journal the delivery result even if a manager revoked the author's access
    # during I/O. A separate recheck precedes returning anything to the user.
    with store.transaction(write=True) as connection:
        store.state(connection, lock=True)
        current = current_version(connection, row["order_id"])
        if current["status"] in {"sending", "uncertain"} and current["intent"] == intent:
            _settle(connection, actor, current, intent, outcome)
    with store.transaction() as connection:
        store.state(connection)
        authorize_permission(connection, actor, permission)
        return order_detail(connection, current_version(connection, row["order_id"]))
