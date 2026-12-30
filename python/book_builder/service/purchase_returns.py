"""Track a supplier response and a replacement independently of receipt and AP accounting."""

from datetime import date
from decimal import Decimal, localcontext
from uuid import uuid4

from psycopg.types.json import Jsonb

from .purchase_repository import append_order, current_version, document_of, receipts, replacement_allocations
from .purchase_terms import quantity_text
from .purchase_values import (
    REPLACEMENT_MATCH_LIMIT,
    AllocatedPortion,
    PurchaseConflict,
    PurchaseDocument,
    ReplacementDelivery,
    ReplacementMatch,
    ReplacementMatches,
    ReturnedLine,
)
from .quote_values import purchase_amounts
from .receipt_review_values import INSPECTION_AREAS
from .supplier_responses import agreement_due, allocation_amount, response_amount

_REVIEW_LIMIT = 15


def _original_terms(order, debit):
    return next(
        (
            item.terms
            for item in order.receipts
            if item.operation == "receive_po"
            and item.receiver_number == debit.receiver_number
            and item.line_id == debit.line_id
        ),
        None,
    )


def match_replacement(order, debit, proof, events, po_reference, *, allocation_reference=None):
    """Match a separate Receiver to the agreement using the terms frozen at each arrival."""
    original = _original_terms(order, debit)
    shipment = [event for event in events if event.receiver_number == proof.receiver_number]
    if (
        not original
        or not shipment
        or debit.replacement_open_quantity is None
        or proof.po_number == order.po_number
        or proof.receiver_number in {debit.receiver_number, debit.debit_number}
    ):
        raise PurchaseConflict("invalid_replacement_delivery")
    arrival = shipment[0]
    terms = arrival.terms
    reference = allocation_reference or (debit.credit and debit.credit.reference)
    if (
        arrival.operation != "receive_po"
        or arrival.area not in {"Stores", "Hold"}
        or (arrival.area == "Stores" and len(shipment) != 1)
        or any(
            item.area != INSPECTION_AREAS.get(item.operation)
            or item.line_id != arrival.line_id
            or item.packing_slip != arrival.packing_slip
            or item.received_date < arrival.received_date
            for item in shipment[1:]
        )
        or not terms
        or arrival.packing_slip != proof.packing_slip
        or arrival.received_date < debit.received_date
        or arrival.recorded_at <= debit.recorded_at
        or terms.supplier_id != original.supplier_id
        or terms.part_number != original.part_number
        or terms.stock_unit != original.stock_unit
        or Decimal(terms.price) != 0
        or not reference
        or reference not in (po_reference, terms.reference)
    ):
        raise PurchaseConflict("invalid_replacement_delivery")
    quantity = Decimal(arrival.stock_quantity)
    if arrival.area == "Hold":
        # Only final dispositions can be linked. Count releases, excluding corrections and returns.
        if sum(Decimal(event.stock_quantity) for event in shipment[1:]) != quantity:
            raise PurchaseConflict("replacement_on_hold")
        quantity = sum(Decimal(event.stock_quantity) for event in shipment if event.operation == "accept_receipt")
    if quantity <= 0:
        raise PurchaseConflict("invalid_replacement_delivery")
    due = agreement_due(debit, reference)
    if due <= 0 or (not allocation_reference and quantity > due):
        raise PurchaseConflict("excess_replacement")
    return quantity_text(quantity.normalize())


def _recent_receivers(connection, order, debit, reference):
    """Use the part index to shortlist arrivals. Final eligibility belongs to the link check."""
    terms = _original_terms(order, debit)
    if not terms or not reference or debit.replacement_open_quantity is None or agreement_due(debit, reference) <= 0:
        return []
    return connection.execute(
        """SELECT r.po_number, r.evidence->>'receiver_number' AS receiver_number,
                  r.intent#>>'{receipt,packing_slip}' AS packing_slip
           FROM companion_service.purchase_revisions r
           WHERE r.action='receive_po' AND r.evidence->>'status'='verified'
             AND r.po_number ~ '^[0-9]{6}$' AND r.evidence->>'receiver_number' ~ '^[0-9]{6}$'
             AND r.po_number<>%s AND r.recorded_at>%s AND r.document->>'supplier_id'=%s
             AND (r.document->'lines') @> %s
             AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.document->'lines') line
                 WHERE line->>'line_id'=r.intent#>>'{receipt,line_id}'
                   AND line->>'part_number'=%s AND (line#>>'{offer,price}')::numeric=0
                   AND %s IN (r.document->>'reference',line#>>'{offer,reference}'))
           ORDER BY r.recorded_at DESC,r.order_id DESC,r.revision DESC LIMIT %s""",
        (
            order.po_number,
            debit.recorded_at,
            terms.supplier_id,
            Jsonb([{"part_number": terms.part_number, "stock_unit": terms.stock_unit}]),
            terms.part_number,
            reference,
            _REVIEW_LIMIT + 1,
        ),
    ).fetchall()


class _DeliveryReview:
    """One snapshot per lookup. Each save starts a fresh review under the purchase write lock."""

    def __init__(self, connection, proofs):
        self.connection = connection
        self.events = {}
        self.sources = {}
        keys = [{"po": proof.po_number, "number": proof.receiver_number} for proof in proofs]
        self.allocations = replacement_allocations(connection, keys)
        rows = connection.execute(
            """WITH requested AS (
                   SELECT DISTINCT po,number FROM jsonb_to_recordset(%s) AS x(po text, number text)
               )
               SELECT k.po,k.number,
                      count(*) OVER (PARTITION BY k.po,k.number) AS arrivals,
                      r.order_id,r.revision AS posted_revision,r.document->>'reference' AS reference,
                      r.intent#>>'{receipt,received_date}' AS received_date,
                      latest.revision,latest.recorded_at,latest.status,latest.replacement_for
               FROM requested k
               CROSS JOIN LATERAL (
                   SELECT order_id,revision,document,intent FROM companion_service.purchase_revisions
                   WHERE po_number=k.po AND action='receive_po' AND evidence->>'status'='verified'
                     AND evidence->>'receiver_number'=k.number LIMIT 2
               ) r
               CROSS JOIN LATERAL (
                   SELECT revision,recorded_at,status,document->>'replacement_for' AS replacement_for
                   FROM companion_service.purchase_revisions WHERE order_id=r.order_id
                   ORDER BY revision DESC LIMIT 1
               ) latest""",
            (Jsonb(keys),),
        )
        for row in rows:
            self.sources[row["po"], row["number"]] = row

    def evidence(self, order, debit, proof, reference=None):
        row = self.sources.get((proof.po_number, proof.receiver_number))
        if not row or row["arrivals"] != 1 or debit.replacement_open_quantity is None:
            raise PurchaseConflict("invalid_replacement_delivery")
        assignments = self.allocations.get((proof.po_number, proof.receiver_number), [])
        # A legacy link consumes its entire delivery. For explicit portions, the
        # immutable order and revision identify a claim, even when two portions
        # of the same agreement happen to have the same quantity.
        if assignments and (
            not reference
            or any(not prior["reference"] or not prior.get("allocation_revision") for prior in assignments)
            or len({(item["order_id"], item["allocation_revision"]) for item in assignments}) != len(assignments)
        ):
            raise PurchaseConflict("replacement_already_linked")
        if row["status"] in {"sending", "uncertain"} or row["replacement_for"]:
            raise PurchaseConflict("invalid_replacement_delivery")
        source_id = row["order_id"]
        if source_id not in self.events:
            numbers = [item["number"] for item in self.sources.values() if item["order_id"] == source_id]
            self.events[source_id] = receipts(self.connection, row, receiver_numbers=numbers)
        quantity = match_replacement(
            order, debit, proof, self.events[source_id], row["reference"], allocation_reference=reference
        )
        unassigned = Decimal(quantity) - sum(Decimal(item["stock_quantity"]) for item in assignments)
        if unassigned <= 0:
            raise PurchaseConflict("replacement_already_linked")
        return proof.model_dump(mode="json") | {
            "order_id": str(source_id),
            "posted_revision": str(row["posted_revision"]),
            "stock_quantity": quantity_text(unassigned.normalize()),
            "received_date": row["received_date"],
            **({"accepted_quantity": quantity, "agreement_reference": reference} if reference else {}),
        }


def _return_entry(order, debit_number):
    if not order.po_number or order.pending_operation:
        raise PurchaseConflict("invalid_return")
    found = [entry for entry in order.receipts if entry.debit_number == debit_number]
    if len(found) != 1 or found[0].operation != "reject_receipt":
        raise PurchaseConflict("invalid_return")
    return found[0]


def replacement_matches(connection, order, lookup):
    if lookup.expected_revision != order.revision:
        raise PurchaseConflict("stale_order")
    debit = _return_entry(order, lookup.debit_number)
    reference = lookup.allocation_reference or (debit.credit and debit.credit.reference)
    rows = [lookup.delivery] if lookup.delivery else _recent_receivers(connection, order, debit, reference)
    limited = len(rows) > _REVIEW_LIMIT
    proofs = [ReplacementDelivery.model_validate(row) for row in rows[:_REVIEW_LIMIT]]
    matches = []
    if proofs:
        review = _DeliveryReview(connection, proofs)
        for proof in proofs:
            try:
                evidence = review.evidence(order, debit, proof, lookup.allocation_reference)
            except PurchaseConflict:
                continue
            if len(matches) == REPLACEMENT_MATCH_LIMIT:
                limited = True
                break
            matches.append(
                ReplacementMatch(
                    **proof.model_dump(),
                    stock_quantity=evidence["stock_quantity"],
                    accepted_quantity=evidence.get("accepted_quantity"),
                    allocations=tuple(
                        AllocatedPortion.model_validate(item)
                        for item in review.allocations.get((proof.po_number, proof.receiver_number), [])
                    ),
                    received_date=date.fromisoformat(evidence["received_date"]),
                )
            )
    return ReplacementMatches(
        debit_number=lookup.debit_number,
        allocation_reference=lookup.allocation_reference,
        deliveries=tuple(matches),
        limited=limited,
    )


def _replacement(order, source, debit):
    """Draft from the frozen issued terms. Submission still checks the current supplier reply."""
    line = next((item for item in source.lines if item.line_id == debit.line_id), None)
    if not line:
        raise PurchaseConflict("invalid_return")
    allocation_id = line.split_award.allocation_id if line.split_award else None
    if source.replacement_for and source.replacement_for.part_number == line.part_number:
        allocation_id = source.replacement_for.source_allocation_id
    basis = ReturnedLine(
        source_allocation_id=allocation_id,
        po_number=order.po_number,
        receiver_number=debit.receiver_number,
        debit_number=debit.debit_number,
        line_id=debit.line_id,
        part_number=line.part_number,
        stock_quantity=debit.stock_quantity,
        stock_unit=line.stock_unit,
    )
    with localcontext() as ctx:
        ctx.prec = 60
        count, total = purchase_amounts(line.offer, debit.stock_quantity)
        amount = format(total, "f")
        replacement = line.model_copy(
            update={
                "line_id": uuid4(),
                "split_award": None,
                "expected_date": None,
                "requested_quantity": debit.stock_quantity,
                "purchase_quantity": quantity_text(count),
                "stock_quantity": quantity_text((count * Decimal(line.units_per_purchase)).normalize()),
                "amount": amount,
            }
        )
    return PurchaseDocument(
        supplier_id=source.supplier_id,
        supplier_name=source.supplier_name,
        currency=source.currency,
        reference=f"Replace PO {order.po_number} debit {debit.debit_number}",
        copy_of=order.order_id,
        replacement_for=basis,
        terms=source.terms,
        ship_to=source.ship_to,
        total=amount,
        lines=(replacement,),
    )


def follow_up_return(connection, actor, previous, order, command, key, digest):
    debit = _return_entry(order, command.debit_number)
    evidence = {"debit_number": debit.debit_number}
    reason = f"Debit {debit.debit_number}"
    if command.action in {"replace", "redraft_replacement"}:
        if debit.replacement_open_quantity is not None:
            raise PurchaseConflict("replacement_agreed")
        if command.action == "redraft_replacement":
            if not debit.replacement_draft_cancelled:
                raise PurchaseConflict("replacement_active")
        elif debit.replacement_order_id:
            return current_version(connection, debit.replacement_order_id)
        # Both links are journaled atomically with the same lock used for receipt commands.
        source = document_of(current_version(connection, order.order_id, order.issued_revision))
        draft = append_order(
            connection,
            actor,
            None,
            document=_replacement(order, source, debit),
            status="draft",
            action="replacement",
            reason=reason,
            key=key,
            digest=digest,
        )
        evidence["replacement_order_id"] = str(draft["order_id"])
        append_order(
            connection,
            actor,
            previous,
            document=order.document,
            status=order.status,
            action="replace",
            reason=reason + f" · Draft {draft['order_id']}",
            evidence=evidence,
        )
        return draft
    if command.action == "link_replacement":
        proof = command.replacement_delivery
        allocation = command.allocation
        link = _DeliveryReview(connection, [proof]).evidence(
            order, debit, proof, allocation.reference if allocation else None
        )
        if allocation:
            link["stock_quantity"] = allocation_amount(debit, allocation, link["stock_quantity"])
        evidence["replacement_delivery"] = link
        reason += f" · PO {link['po_number']} · Receiver {link['receiver_number']} · {link['stock_quantity']}"
    else:
        amount = response_amount(debit, command)
        if command.credit.resolution == "replacement_agreement" and debit.replacement_order_id:
            paid = current_version(connection, debit.replacement_order_id)
            # Cancelling the outstanding balance never erases an earlier paid arrival.
            if not paid or paid["status"] != "cancelled" or (paid["issued_revision"] and receipts(connection, paid)):
                raise PurchaseConflict("replacement_active")
        evidence["credit"] = command.credit.model_dump(mode="json")
        if command.response_quantity:
            evidence["response_quantity"] = amount
            reason += " · " + amount
        reason += " · " + command.credit.reference
    return append_order(
        connection,
        actor,
        previous,
        document=order.document,
        status=order.status,
        action=command.action,
        reason=reason,
        evidence=evidence,
        key=key,
        digest=digest,
    )
