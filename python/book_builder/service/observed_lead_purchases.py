"""Measure only issued lines and verified stock movements from the purchase journal."""

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, localcontext
from itertools import groupby

from psycopg.types.json import Jsonb

from .observed_lead_calculation import Sample, day, days_between, decimal_quantity, lot_size, on_time, quantity_text
from .observed_lead_values import LeadBasis, LeadObservation
from .purchase_operations import RECEIVING
from .receipt_review_values import INSPECTION_AREAS

# A delayed verification confirms the original sending revision. It must not
# restart a lead clock. Unissued drafts and blanket headers have no issued revision.
_PURCHASES = """
    WITH issued AS (
        SELECT order_id, po_number, status, issued_revision, count(*) OVER (PARTITION BY po_number) AS po_count
        FROM companion_service.purchase_current WHERE issued_revision IS NOT NULL
    )
    SELECT c.order_id, c.status AS current_status, c.po_number, c.po_count, c.issued_revision,
           o.created_at, r.revision, r.action, r.recorded_at, sent.recorded_at AS sent_at,
           sent.action AS sent_action,
           CASE WHEN r.action IN ('issue_po','amend_po') THEN r.document END AS document,
           r.evidence->'confirmation' AS confirmation, r.intent->'receipt' AS receipt,
           r.evidence->>'receiver_number' AS receiver
    FROM issued c
    JOIN companion_service.purchase_orders o USING (order_id)
    JOIN companion_service.purchase_revisions r USING (order_id)
    LEFT JOIN companion_service.purchase_revisions sent
      ON sent.order_id=r.order_id AND sent.revision=(r.intent->>'revision')::bigint
      AND sent.status='sending' AND sent.intent->>'operation_id'=r.intent->>'operation_id'
    WHERE (r.action IN ('approve','acknowledge')
           OR (r.evidence->>'status'='verified' AND r.intent->>'operation'=r.action
               AND r.evidence->>'po_number'=c.po_number AND r.po_number=c.po_number))
      AND (%s::jsonb IS NULL OR EXISTS (
          SELECT 1 FROM companion_service.purchase_revisions v
          WHERE v.order_id=c.order_id AND v.revision=v.issued_revision
          AND v.document->'lines' @> %s::jsonb AND v.document->>'supplier_id'=%s))
    ORDER BY c.order_id, r.revision
"""


def purchase_samples(connection, today, basis=None):
    match = Jsonb([{"part_number": basis.part_number}]) if basis else None
    rows = connection.execute(_PURCHASES, (match, match, basis.supplier_id if basis else None))
    for _, history in groupby(rows, key=lambda row: row["order_id"]):
        yield from order_samples(list(history), today)


@dataclass
class _Lot:
    arrived: date
    quantity: Decimal
    held: Decimal


def _movements(events, quantity, start, today):
    # A correction edits the original physical count. A return consumes held
    # stock without reopening supply. A transfer from Hold never adds a receipt.
    lots = {}
    available = []
    returned = corrected = Decimal(0)
    for event in events:
        receipt, receiver, operation = event["receipt"], event["receiver"], event["action"]
        when = day(receipt.get("received_date"))
        if not when or (start and when < start) or when > today:
            return {}, "invalid_dates"
        amount = decimal_quantity(receipt.get("stock_quantity"))
        if amount is None or not receiver:
            return {}, "invalid_receipts"
        if operation == "receive_po":
            if receiver in lots or receipt.get("area") not in {"Stores", "Hold"}:
                return {}, "invalid_receipts"
            held = amount if receipt["area"] == "Hold" else Decimal(0)
            lots[receiver] = _Lot(when, amount, held)
            if not held:
                available.append((when, amount))
            continue
        original = lots.get(receiver)
        if (
            not original
            or receipt.get("receiver_number") != receiver
            or original.held < amount
            or receipt.get("area") != INSPECTION_AREAS.get(operation)
        ):
            return {}, "invalid_receipts"
        if when < original.arrived:
            return {}, "invalid_dates"
        original.held -= amount
        if operation == "accept_receipt":
            available.append((when, amount))
        elif operation == "reject_receipt":
            returned += amount
        elif operation == "correct_receipt":
            original.quantity -= amount
            corrected += amount
    received = sum((lot.quantity for lot in lots.values()), Decimal(0))
    held = sum((lot.held for lot in lots.values()), Decimal(0))
    usable = sum((amount for _, amount in available), Decimal(0))
    if received != held + usable + returned or (quantity is not None and received > quantity):
        return {}, "invalid_receipts"
    arrivals = [lot.arrived for lot in lots.values() if lot.quantity]
    releases = [when for when, _ in available]
    return {
        "arrived": quantity_text(received),
        "usable": quantity_text(usable),
        "held": quantity_text(held),
        "returned": quantity_text(returned),
        "corrected": quantity_text(corrected),
        "outstanding": quantity_text(quantity - received) if quantity is not None else None,
        "short": quantity_text(quantity - usable) if quantity is not None else None,
        "first_arrival": min(arrivals, default=None),
        "full_arrival": max(arrivals) if quantity == received else None,
        "first_available": min(releases, default=None),
        "full_usable": max(releases) if quantity == usable else None,
    }, None


def _promise(confirmation, line_id):
    # A split promises coverage by its last date. A receipt does not identify a split.
    splits = [item["promised_date"] for item in confirmation.get("split_promises") or () if item["line_id"] == line_id]
    if splits:
        return day(max(splits))
    for line in confirmation.get("lines", ()):
        if line["line_id"] == line_id:
            return day(line["promised_date"])
    return day(confirmation.get("promised_date"))


def _line_promises(confirmations, line_id, first_issue, applicable_issue, arrived):
    first = promised = None
    for record in confirmations:
        if record["revision"] <= first_issue:
            continue
        confirmation = record["confirmation"]
        # A receipt may be recorded days after the goods arrived.
        acknowledged = day(confirmation.get("acknowledged_on"))
        if arrived and acknowledged and acknowledged > arrived:
            continue
        value = _promise(confirmation, line_id)
        first = first or value
        if record["revision"] > applicable_issue:
            promised = value
    return first, promised


def _terms(document, line):
    return (
        document.get("release_of"),
        document.get("supplier_id"),
        document.get("ship_to"),
        line.get("part_number"),
        line.get("stock_unit"),
        line.get("purchase_unit"),
        decimal_quantity(line.get("stock_quantity")),
        decimal_quantity(line.get("units_per_purchase")),
    )


def order_samples(history, today):
    """Accumulate amendments and corrections once per persistent line ID."""
    issues = defaultdict(list)
    receipts = defaultdict(list)
    confirmations = []
    receipt_cutoffs = {}
    approval = None
    for row in history:
        action = row["action"]
        if action == "approve":
            approval = day(row["recorded_at"])
        elif action in {"issue_po", "amend_po"}:
            document = row["document"]
            if document.get("blanket"):
                continue
            approved = day(row["sent_at"]) if row["sent_action"] == "approve_issue" else approval
            for line in document["lines"]:
                issues[line["line_id"]].append((row, approved, line))
            approval = None
        elif action == "acknowledge" and row["confirmation"]:
            confirmations.append(row)
        elif action in RECEIVING and row["receipt"]:
            line_id = row["receipt"]["line_id"]
            receipts[line_id].append(row)
            if action == "receive_po" and issues.get(line_id):
                # The journal is in revision order. Only another physical receipt can
                # move this line's cutoff, including after a correction reopened it.
                receipt_cutoffs[line_id] = (len(confirmations), issues[line_id][-1][0]["revision"])

    for line_id, versions in issues.items():
        original, approved, _ = versions[0]
        last, _, line = versions[-1]
        document = last["document"]
        opened = day(last["created_at"])
        start = day(original["sent_at"])
        quantity = decimal_quantity(line.get("stock_quantity"))
        pack = decimal_quantity(line.get("purchase_quantity"))
        ratio = decimal_quantity(line.get("units_per_purchase"))
        basis = LeadBasis(
            kind="buy",
            part_number=line.get("part_number") or "",
            supplier_id=document.get("supplier_id"),
            site=document.get("ship_to") or None,
            unit=line.get("stock_unit"),
            revision=None,
            lot=lot_size(quantity),
        )
        reasons = []
        if not start:
            reasons.append("missing_start")
        elif start > today or (opened and opened > start) or (approved and approved > start):
            reasons.append("invalid_dates")
        if not basis.part_number or not basis.supplier_id or not basis.site or not last["po_number"]:
            reasons.append("missing_identity")
        if last["po_count"] != 1:
            reasons.append("duplicate")
        if not quantity or not pack:
            reasons.append("invalid_quantity")
        if not basis.unit or not line.get("purchase_unit") or not ratio:
            reasons.append("unknown_unit")
        elif pack and quantity:
            with localcontext() as ctx:
                ctx.prec = 48
                if ratio * pack != quantity:
                    reasons.append("unit_mismatch")
        # An amendment can add a line, but a resized, moved or removed line
        # cannot establish how long the current quantity took from one start.
        if any(_terms(item["document"], previous) != _terms(document, line) for item, _, previous in versions[:-1]):
            reasons.append("changed_terms")
        if last["revision"] != last["issued_revision"]:
            reasons.append("removed")
        status = last["current_status"]
        if status == "cancelled":
            reasons.append("cancelled")
        if status in {"sending", "uncertain"}:
            reasons.append("unverified")
        movement, invalid = _movements(receipts[line_id], quantity, start, today)
        if invalid:
            reasons.append(invalid)
        arrived = movement.get("full_arrival")
        completed = movement.get("full_usable")
        requested = day(line.get("expected_date"))
        # An open balance follows the latest schedule. Once fully received,
        # later changes for other lines cannot rewrite this delivery's score.
        applicable, issued = confirmations, last["revision"]
        if arrived:
            count, issued = receipt_cutoffs.get(line_id, (0, issued))
            applicable = confirmations[:count]
        first, promised = _line_promises(applicable, line_id, original["revision"], issued, arrived)
        due = promised or requested
        comparable = not reasons
        if movement and not completed:
            if decimal_quantity(movement["held"]):
                reasons.append("held")
            if decimal_quantity(movement["returned"]):
                reasons.append("returned")
            if decimal_quantity(movement["outstanding"]):
                reasons.append("short" if status in {"received", "cancelled"} or "removed" in reasons else "open")
        agreement = document.get("release_of")
        observation = LeadObservation(
            reference=last["po_number"] or "",
            source="release" if agreement else "order",
            order_id=str(last["order_id"]),
            agreement_id=agreement,
            opened=opened,
            approved=approved,
            start=start,
            requested=requested,
            first_promised=first,
            promised=promised,
            opened_to_receipt_days=days_between(opened, arrived),
            first_arrival_days=days_between(start, movement.get("first_arrival")),
            first_days=days_between(start, movement.get("first_available")),
            arrival_days=days_between(start, arrived),
            clearance_days=days_between(arrived, completed),
            full_days=days_between(start, completed),
            quantity=quantity_text(quantity),
            purchase_quantity=quantity_text(pack),
            purchase_unit=line.get("purchase_unit"),
            units_per_purchase=quantity_text(ratio),
            on_time=on_time(start, arrived, promised) if comparable else None,
            first_on_time=on_time(start, arrived, first) if comparable else None,
            overdue=bool("open" in reasons and due and due < today),
            exclusions=tuple(dict.fromkeys(reasons)),
            **movement,
        )
        yield Sample(basis, observation, document.get("supplier_name"))
