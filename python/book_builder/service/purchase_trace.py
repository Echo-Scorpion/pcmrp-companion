"""Read the retained purchase journal in revision order, without reinterpreting past outcomes."""

import json

from .purchase_operations import RECEIVING, stock_transfer_number
from .purchase_values import (
    ApprovalAssignment,
    PurchaseConflict,
    PurchaseTrace,
    PurchaseTraceEvent,
    ReplacementDelivery,
    TraceQuote,
)


def _quotes(document, line_id=None):
    for line in document["lines"]:
        if line_id and line["line_id"] != line_id:
            continue
        offer = line.get("offer") or {}
        if (
            not line.get("request_id")
            or not offer.get("revision")
            or offer.get("supplier_id") != document["supplier_id"]
            or offer.get("part_number") != line["part_number"]
        ):
            continue
        yield TraceQuote(
            request_id=line["request_id"],
            reply_revision=offer["revision"],
            supplier_id=offer["supplier_id"],
            part_number=line["part_number"],
            reference=offer.get("reference") or "",
            stock_quantity=line["stock_quantity"],
            stock_unit=line["stock_unit"],
        )


def _verified(row, receipt):
    intent, proof = row["intent"] or {}, row["evidence"] or {}
    action = row["action"]
    if (
        not row["po_number"]
        or not row["issued_revision"]
        or row["status"] in {"sending", "uncertain"}
        or proof.get("status") != "verified"
        or proof.get("po_number") != row["po_number"]
        or intent.get("operation") != action
    ):
        return False
    if action in {"issue_po", "amend_po"}:
        return row["issued_revision"] == row["revision"]
    if action == "cancel_po":
        return row["status"] == "cancelled"
    request = intent.get("receipt") or {}
    evidence = proof.get("evidence") or {}
    return bool(
        action in RECEIVING
        and receipt
        and receipt.posted_revision == str(row["revision"])
        and receipt.operation == action
        and receipt.receiver_number == proof.get("receiver_number")
        and str(receipt.line_id) == request.get("line_id")
        and (action == "receive_po" or request.get("receiver_number") == receipt.receiver_number)
        and (
            action != "accept_receipt"
            or (
                receipt.transfer_number
                and receipt.transfer_number == stock_transfer_number(evidence.get("transfer_number"))
            )
        )
        and (
            action != "reject_receipt"
            or (receipt.debit_number and receipt.debit_number == evidence.get("debit_number"))
        )
    )


def trace_event(row, receipt):
    action = row["action"]
    verified = _verified(row, receipt)
    physical = receipt if verified and action in RECEIVING else None
    evidence = row["evidence"] or {}
    quotes = ()
    if physical:
        quotes = tuple(_quotes(row["document"], str(physical.line_id)))
    elif action in {"create", "edit", "replacement"} or (verified and action in {"issue_po", "amend_po"}):
        quotes = tuple(_quotes(row["document"]))
    # A response belongs only to its own event. In particular, an open
    # debit on an earlier revision does not acquire a later credit.
    follow_up = evidence if action in {"replace", "resolve_credit", "link_replacement"} else {}
    delivery = follow_up.get("replacement_delivery")
    assignment = evidence.get("assignment")
    return PurchaseTraceEvent(
        revision=str(row["revision"]),
        recorded_at=row["recorded_at"],
        actor=row["actor_name"],
        action=action,
        status=row["status"],
        reason=row["reason"],
        verified=verified,
        po_number=row["po_number"],
        issued_revision=str(row["issued_revision"]) if row["issued_revision"] else None,
        quotes=quotes,
        receiver_number=physical.receiver_number if physical else None,
        debit_number=physical.debit_number if physical else follow_up.get("debit_number"),
        credit=follow_up.get("credit"),
        replacement_order_id=follow_up.get("replacement_order_id"),
        replacement_delivery=ReplacementDelivery(**{key: delivery[key] for key in ReplacementDelivery.model_fields})
        if delivery
        else None,
        assignment=ApprovalAssignment.model_validate_json(json.dumps(assignment)) if assignment else None,
    )


def purchase_trace(connection, order, query):
    if query.through != order.revision or int(query.after or 0) >= int(order.revision):
        raise PurchaseConflict("stale_order")
    # Use the indexed (order, revision) range. The quote is the frozen
    # selection, never the supplier's latest reply through a separate lookup.
    rows = connection.execute(
        """SELECT revision,action,actor_name,recorded_at,reason,status,issued_revision,po_number,
           CASE WHEN action IN ('create','edit','replacement','issue_po','amend_po','receive_po',
                                'accept_receipt','reject_receipt','correct_receipt') THEN document END AS document,
           intent,evidence FROM companion_service.purchase_revisions
           WHERE order_id=%s AND revision>%s AND revision<=%s ORDER BY revision LIMIT %s""",
        (int(order.order_id), int(query.after or 0), int(order.revision), query.limit),
    )
    by_revision = {row.posted_revision: row for row in order.receipts if row.posted_revision}
    events = tuple(trace_event(row, by_revision.get(str(row["revision"]))) for row in rows)
    if not events:
        raise PurchaseConflict("stale_order")
    last = events[-1].revision
    return PurchaseTrace(through=order.revision, events=events, next_after=last if last != order.revision else None)
