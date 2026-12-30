"""Purchase order journal. An edit, approval and a verified delivery are separate facts."""

import json
from typing import get_args

from psycopg.types.json import Jsonb

from pcmrp.search import SearchQuery

from .purchase_agreements import overview
from .purchase_freight import freight_summary
from .purchase_operations import RECEIVING, stock_transfer_number, verification_operations
from .purchase_receipts import balances
from .purchase_routing import active_route
from .purchase_schedule import accepted_schedule
from .purchase_values import (
    ApprovalAssignment,
    FreightComparison,
    OpenDebit,
    OpenReplacement,
    PurchaseConflict,
    PurchaseDocument,
    PurchaseHistoryEntry,
    PurchaseOrder,
    PurchaseSummary,
    ReceiptEntry,
    ReceiptRefusal,
    ReceiptRejection,
    SupplierConfirmation,
)
from .quote_batches import competing_picks, related_requests
from .receipt_review_values import COUNT_HISTORY_LIMIT, ReceiptReviewRecord
from .receipt_reviews import count_history, inspection_balances
from .users import current_permissions

QUEUES = {
    "all": None,
    "approval": ["submitted"],
    "receiving": ["open", "partial"],
    "drafts": ["draft"],
    "approved": ["approved"],
    "follow_up": ["sending", "uncertain"],
    "credit": None,
    "replacements": None,
    "blankets": ["blanket", "closed_blanket"],
}


def document_of(row):
    return PurchaseDocument.model_validate_json(json.dumps(row["document"]))


def current_version(connection, order_id, revision=None):
    rev = int(revision) if revision is not None else None
    return connection.execute(
        "SELECT * FROM companion_service.purchase_revisions WHERE order_id=%s AND (%s::bigint IS NULL OR revision=%s) "
        "ORDER BY revision DESC LIMIT 1",
        (int(order_id), rev, rev),
    ).fetchone()


def prior_command(connection, actor, command_id, digest):
    retained = connection.execute(
        "SELECT order_id,input_sha256 FROM companion_service.purchase_revisions WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, command_id),
    ).fetchone()
    if retained:
        if retained["input_sha256"] != digest:
            raise PurchaseConflict("changed_command")
        return retained["order_id"]
    return None


def employee_name(connection, actor, *, for_delivery=False):
    row = connection.execute(
        "SELECT COALESCE(c.display_name,p.account_name) AS name, p.role "
        "FROM companion_service.principals p LEFT JOIN companion_service.employee_credentials c ON c.sid=p.sid "
        "WHERE p.sid=%s",
        (actor.sid,),
    ).fetchone()
    return row["name"].split("\\")[-1] if row["name"] else ("" if for_delivery else row["role"])


def append_order(
    connection,
    actor,
    prior,
    *,
    document,
    status,
    action,
    reason="",
    key=None,
    digest=None,
    intent=None,
    evidence=None,
    po_number=None,
    verified_id=None,
    issue=False,
):
    if prior:
        order_id = prior["order_id"]
        revision = prior["revision"] + 1
    else:
        order_id = connection.execute(
            "INSERT INTO companion_service.purchase_orders (actor_sid) VALUES (%s) RETURNING order_id", (actor.sid,)
        ).fetchone()["order_id"]
        revision = 1
    last = prior or {}
    return connection.execute(
        """INSERT INTO companion_service.purchase_revisions
        (order_id,revision,actor_sid,actor_name,action,reason,status,document,issued_revision,po_number,
         intent,evidence,previous_operation_id,command_id,input_sha256)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
        (
            order_id,
            revision,
            actor.sid,
            employee_name(connection, actor),
            action,
            reason,
            status,
            Jsonb(document.model_dump(mode="json")),
            revision if issue else last.get("issued_revision"),
            po_number or last.get("po_number"),
            Jsonb(intent) if intent else None,
            Jsonb(evidence) if evidence else None,
            verified_id or last.get("previous_operation_id"),
            key,
            digest,
        ),
    ).fetchone()


def check_duplicates(connection, document, order_id):
    """Serialize awards with quote edits under the same short service write lock."""
    source = {(line.request_id, line.part_number) for line in document.lines}
    if document.copy_of is not None:
        copied = current_version(connection, document.copy_of)
        if not copied or copied["document"]["supplier_id"] != document.supplier_id:
            raise PurchaseConflict("changed_supplier")
        if (
            not document.replacement_for
            and not document.release_of
            and (copied["document"].get("blanket") or copied["document"].get("release_of"))
        ):
            raise PurchaseConflict("use_blanket_release")
        # One share cannot authorize a second award of both suppliers' common
        # requirement, even if the copied share itself has been cancelled.
        replacement = document.replacement_for
        original = copied["document"]
        from_split = original["lines"][0].get("split_award") or (original.get("replacement_for") or {}).get(
            "source_allocation_id"
        )
        if replacement:
            source -= {
                (line["request_id"], line["part_number"])
                for line in original["lines"]
                if line["line_id"] == str(replacement.line_id) and line["part_number"] == replacement.part_number
            }
        elif not from_split:
            source -= {(line["request_id"], line["part_number"]) for line in original["lines"]}
    if not source:
        return
    # Only edits and transitions of an existing share may ignore its paired order.
    # Allocation IDs are generated by the service and cannot be supplied by a client.
    share = document.lines[0].split_award if order_id and len(document.lines) == 1 else None
    allocation = str(share.allocation_id) if share else None
    duplicate = connection.execute(
        """SELECT 1 FROM companion_service.purchase_current p
        LEFT JOIN companion_service.purchase_revisions previous
          ON (p.order_id,p.issued_revision)=(previous.order_id,previous.revision)
        CROSS JOIN LATERAL jsonb_array_elements(
            (p.document->'lines') || COALESCE(previous.document->'lines','[]'::jsonb)
        ) AS line
        JOIN jsonb_array_elements(%s::jsonb) AS pick
          ON line->>'request_id'=pick->>0 AND line->>'part_number'=pick->>1
        WHERE p.status<>'cancelled' AND p.order_id<>%s
          AND (%s::text IS NULL OR COALESCE(
              line#>>'{split_award,allocation_id}',
              CASE WHEN p.document->>'copy_of' IS NOT NULL
                         AND p.document#>>'{replacement_for,part_number}'=line->>'part_number'
                   THEN p.document#>>'{replacement_for,source_allocation_id}' END
          ) IS DISTINCT FROM %s::text)
        LIMIT 1""",
        (Jsonb(competing_picks(connection, source)), int(order_id or "0"), allocation, allocation),
    ).fetchone()
    if duplicate:
        raise PurchaseConflict("quote_already_ordered")


def _confirmation(row):
    value = row["confirmation"]
    return SupplierConfirmation.model_validate_json(json.dumps(value)) if value else None


def _invoices(connection, row):
    # History is paged. A bill still covers its receivers after it leaves the visible activity list.
    entries = connection.execute(
        """SELECT evidence->'invoice' AS bill FROM companion_service.purchase_revisions
        WHERE order_id=%s AND revision<=%s AND action='compare_freight' ORDER BY revision""",
        (row["order_id"], row["revision"]),
    )
    active = {}
    for entry in entries:
        bill = FreightComparison.model_validate_json(json.dumps(entry["bill"]))
        if bill.supersedes:
            del active[bill.supersedes]
        active[bill.revision] = bill
    return tuple(active.values())


def _history(item):
    return PurchaseHistoryEntry(
        assignment=ApprovalAssignment.model_validate_json(json.dumps(item["assignment"]))
        if item["assignment"]
        else None,
        invoice=FreightComparison.model_validate_json(json.dumps(item["invoice"])) if item["invoice"] else None,
        confirmation=_confirmation(item),
        revision=str(item["revision"]),
        action=item["action"],
        status=item["status"],
        reason=item["reason"],
        actor=item["actor_name"],
        recorded_at=item["recorded_at"],
    )


def receipt_claim(connection, actor, row, command_id):
    # A verifier can be a different employee. Only the original sending revision
    # ties the caller's command to the operation preserved across verifications.
    return connection.execute(
        """SELECT s.command_id, s.intent->>'operation_id' AS operation_id, s.action AS operation,
                  s.revision AS sent_revision, d.revision AS result_revision, d.status AS result_status,
                  d.action AS outcome, d.evidence->>'status' AS evidence
           FROM companion_service.purchase_revisions s
           LEFT JOIN companion_service.purchase_revisions d
             ON d.order_id=s.order_id AND d.revision=s.revision+1 AND d.revision<=%s AND d.intent=s.intent
           WHERE s.actor_sid=%s AND s.command_id=%s AND s.order_id=%s AND s.revision<=%s
             AND s.status='sending' AND s.intent ? 'receipt' AND s.action=s.intent->>'operation'
             AND s.intent->>'operation_id' IS NOT NULL""",
        (row["revision"], actor.sid, command_id, row["order_id"], row["revision"]),
    ).fetchone()


def replacement_allocations(connection, keys, *, as_of=None):
    """Trace all claims on each verified Receiver across the original orders."""
    if not keys:
        return {}
    rows = connection.execute(
        """SELECT d.order_id,d.po_number,d.revision,d.evidence->>'debit_number' AS debit,
                  d.evidence->'replacement_delivery' AS delivery
           FROM companion_service.purchase_revisions d
           JOIN (SELECT DISTINCT po,number FROM jsonb_to_recordset(%s) AS k(po text,number text)) requested
             ON d.evidence#>>'{replacement_delivery,po_number}'=requested.po
            AND d.evidence#>>'{replacement_delivery,receiver_number}'=requested.number
           WHERE d.action='link_replacement' AND (%s::timestamptz IS NULL OR d.recorded_at<=%s)
           ORDER BY d.recorded_at,d.order_id,d.revision""",
        (Jsonb(keys), as_of, as_of),
    )
    result = {}
    for item in rows:
        link = item["delivery"]
        result.setdefault((link["po_number"], link["receiver_number"]), []).append(
            dict(
                allocation_revision=str(item["revision"]),
                order_id=str(item["order_id"]),
                po_number=item["po_number"],
                debit_number=item["debit"],
                reference=link.get("agreement_reference"),
                stock_quantity=link["stock_quantity"],
            )
        )
    return result


def receipt_rejection(claim):
    # Only the immediate result of the original send can prove a no-op. A
    # later verification, missing receiver or newer order is never a refusal.
    if (
        not claim
        or claim["operation"] not in RECEIVING
        or claim["result_revision"] != claim["sent_revision"] + 1
        or claim["result_status"] not in {"open", "partial"}
        or claim["outcome"] not in get_args(ReceiptRefusal)
        or claim["outcome"] != claim["evidence"]
    ):
        return None
    return ReceiptRejection(
        command_id=claim["command_id"],
        operation=claim["operation"],
        revision=str(claim["result_revision"]),
        outcome=claim["outcome"],
    )


def receipts(connection, row, *, historical=False, receiver_numbers=None, claim=None):
    records = connection.execute(
        """SELECT COALESCE(NULLIF(intent->>'actor_name',''),actor_name) AS actor_name,
           recorded_at,reason,intent->'receipt' AS receipt,action,revision::text AS posted_revision,
           intent->>'operation_id' AS operation_id,
           CASE WHEN r.intent ? 'receipt' THEN (
               SELECT original.evidence FROM companion_service.purchase_revisions original
               WHERE original.order_id=r.order_id AND original.action=r.action AND original.status='sending'
                 AND original.revision<r.revision AND original.intent->>'operation_id'=r.intent->>'operation_id'
           ) END AS review_basis,
           evidence#>>'{evidence,freight_charged}' AS freight_charged,
           intent#>>'{freight_allocation,extra}' AS extra_freight,
           CASE WHEN intent->>'operation'='receive_po' THEN (
               SELECT jsonb_build_object(
                   'issued_revision',issued_revision::text,
                   'supplier_id',document->>'supplier_id','supplier_name',document->>'supplier_name',
                   'part_number',line->>'part_number','description',line->>'description',
                   'stock_unit',line->>'stock_unit','purchase_unit',line->>'purchase_unit',
                   'units_per_purchase',line->>'units_per_purchase','expected_date',line->>'expected_date',
                   'price',line#>>'{offer,price}','currency',line#>>'{offer,currency}',
                   'price_basis',line#>>'{offer,price_basis}','reference',line#>>'{offer,reference}',
                   'discount_percent',line#>>'{offer,discount_percent}',
                   'tax_percent',line#>>'{offer,tax_percent}',
                   'order_at_receipt',jsonb_build_object(
                       'total',document->>'total','related_document',document->>'related_document',
                       'freight',document->>'freight','freight_override',document->>'freight_override',
                       'freight_review',document->'freight_review','lot_charge',document->>'lot_charge',
                       'tax',document->>'tax','delivered_total',document->>'delivered_total'))
               FROM jsonb_array_elements(document->'lines') AS line
               WHERE line->>'line_id'=intent#>>'{receipt,line_id}'
           ) END AS terms,
           CASE WHEN action IN ('replace','resolve_credit','link_replacement') THEN evidence END AS follow_up,
           CASE WHEN action='replace' THEN EXISTS (
               SELECT 1 FROM companion_service.purchase_revisions draft
               WHERE draft.order_id=(r.evidence->>'replacement_order_id')::bigint
                 AND draft.status='cancelled' AND draft.issued_revision IS NULL
                 AND (NOT %s OR draft.recorded_at<=%s)
           ) END AS draft_cancelled,
           intent->>'operation' AS operation, evidence->>'receiver_number' AS number,
           CASE WHEN intent->>'operation'='accept_receipt'
                AND intent#>>'{receipt,receiver_number}'=evidence->>'receiver_number'
                THEN evidence#>>'{evidence,transfer_number}' END AS transfer_number,
           CASE WHEN intent->>'operation'='reject_receipt' THEN evidence->'evidence'->>'debit_number' END AS debit_number
        FROM companion_service.purchase_revisions r WHERE order_id=%s AND revision<=%s
        AND (%s::text[] IS NULL OR evidence->>'receiver_number'=ANY(%s::text[]))
        AND ((intent ? 'receipt' AND evidence->>'status'='verified')
             OR action IN ('replace','resolve_credit','link_replacement'))
        ORDER BY revision""",
        (historical, row["recorded_at"], row["order_id"], row["revision"], receiver_numbers, receiver_numbers),
    ).fetchall()
    if any(entry["operation"] == "receive_po" and entry["freight_charged"] is None for entry in records):
        recovered = connection.execute(
            """SELECT evidence->'receiver_freight' AS charges FROM companion_service.purchase_revisions
               WHERE order_id=%s AND revision<=%s AND action='reconcile_freight' ORDER BY revision DESC LIMIT 1""",
            (row["order_id"], row["revision"]),
        ).fetchone()
        if recovered:
            for entry in records:
                if entry["operation"] == "receive_po" and entry["freight_charged"] is None:
                    entry["freight_charged"] = recovered["charges"].get(entry["number"])
    keys = [
        {"po": link["po_number"], "number": link["receiver_number"]}
        for item in records
        if item["action"] == "link_replacement"
        and (link := item["follow_up"]["replacement_delivery"]).get("accepted_quantity")
    ]
    allocations = replacement_allocations(connection, keys, as_of=row["recorded_at"] if historical else None)
    follow_ups = {}
    for entry in records:
        if not (info := entry["follow_up"]):
            continue
        follow = follow_ups.setdefault(info["debit_number"], {})
        if entry["action"] == "link_replacement":
            link = info["replacement_delivery"]
            if link.get("accepted_quantity"):
                link = link | {
                    "allocation_revision": entry["posted_revision"],
                    "allocations": allocations[link["po_number"], link["receiver_number"]],
                }
            follow.setdefault("replacement_deliveries", []).append(
                link | {"linked_by": entry["actor_name"], "linked_at": entry["recorded_at"].isoformat()}
            )
        elif entry["action"] == "replace":
            if earlier := follow.get("replacement_order_id"):
                follow.setdefault("prior_replacement_order_ids", []).append(earlier)
            follow["replacement_order_id"] = info["replacement_order_id"]
            follow["replacement_draft_cancelled"] = entry["draft_cancelled"]
        elif "response_quantity" in info:
            follow.setdefault("responses", []).append(
                info["credit"]
                | {
                    "stock_quantity": info["response_quantity"],
                    "revision": entry["posted_revision"],
                    "actor": entry["actor_name"],
                    "recorded_at": entry["recorded_at"].isoformat(),
                }
            )
        else:
            follow["credit"] = info["credit"]
    return tuple(
        ReceiptEntry.model_validate_json(
            json.dumps(
                entry["receipt"]
                | {
                    "receiver_number": entry["number"],
                    "slip_quantity": (entry["review_basis"] or {}).get("slip_quantity"),
                    "inspection_revision": (entry["review_basis"] or {}).get("inspection_revision"),
                    "transfer_number": stock_transfer_number(entry["transfer_number"]),
                    "freight_charged": entry["freight_charged"],
                    "extra_freight": entry["extra_freight"],
                    "command_id": (
                        str(claim["command_id"]) if claim and entry["operation_id"] == claim["operation_id"] else None
                    ),
                    "posted_revision": entry["posted_revision"],
                    "terms": entry["terms"],
                    "debit_number": entry["debit_number"],
                    **follow_ups.get(entry["debit_number"], {}),
                    "operation": entry["operation"],
                    "recorded_at": entry["recorded_at"].isoformat(),
                    "actor": entry["actor_name"],
                    "reason": entry["reason"],
                }
            )
        )
        for entry in records
        if entry["receipt"]
    )


def agreement_usage(connection, order_id, agreement, exclude=None):
    def releases():
        rows = connection.execute(
            """SELECT p.*,issued.document AS posted FROM companion_service.purchase_current p
               LEFT JOIN companion_service.purchase_revisions issued
               ON (p.order_id,p.issued_revision)=(issued.order_id,issued.revision)
               WHERE p.document->>'release_of'=%s AND p.order_id<>%s""",
            (str(order_id), int(exclude or 0)),
        )
        for item in rows:
            posted = document_of({"document": item["posted"]}) if item["posted"] else None
            entries = receipts(connection, item) if posted and item["status"] == "cancelled" else ()
            yield item["status"], document_of(item), posted, entries

    return overview(agreement, releases())


def active_agreement(connection, order_id, expected=None):
    row = current_version(connection, order_id)
    if not row or row["status"] != "blanket":
        raise PurchaseConflict("blanket_closed")
    if expected is not None and str(row["revision"]) != expected:
        raise PurchaseConflict("stale_order")
    return document_of(row)


def _superseded_holds(connection, row, events, historical):
    """Preflight known costing events on this part across POs in one indexed lookup.

    The native writer still checks all pc/MRP activity, posting status, cost
    and physical counts while locked, including receipts outside Companion.
    """
    processed = {event.receiver_number for event in events if event.operation != "receive_po"}
    held = [
        dict(part=event.terms.part_number, number=event.receiver_number, arrival=event.received_date.isoformat())
        for event in events
        if event.operation == "receive_po"
        and event.area == "Hold"
        and event.terms
        and event.receiver_number not in processed
    ]
    if not held:
        return frozenset()
    records = connection.execute(
        """SELECT h.number FROM jsonb_to_recordset(%s) AS h(part text, number text, arrival text)
        WHERE EXISTS (
            SELECT 1 FROM companion_service.purchase_revisions r
            WHERE (r.document->'lines') @> jsonb_build_array(jsonb_build_object('part_number',h.part))
            AND r.action IN ('receive_po','reject_receipt') AND r.evidence->>'status'='verified'
            AND (NOT %s OR r.recorded_at<=%s)
            AND (r.intent#>>'{receipt,received_date}' > h.arrival OR
                 CASE WHEN r.action='reject_receipt' THEN r.evidence#>>'{evidence,debit_number}'
                      ELSE r.evidence->>'receiver_number' END > h.number OR
                 (r.order_id<>%s AND r.evidence->>'receiver_number'=h.number))
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.document->'lines') l
                        WHERE l->>'line_id'=r.intent#>>'{receipt,line_id}' AND l->>'part_number'=h.part)
        )""",
        (Jsonb(held), historical, row["recorded_at"], row["order_id"]),
    )
    return {item["number"] for item in records}


def other_order_movements(connection, order, review):
    # The posted revision and Receiver were checked against this PO by review_evidence.
    # Read the issued part from the original arrival, never from a proposed amendment
    # or an identifier provided by the person filing the referral.
    arrival = next(item for item in order.receipts if item.posted_revision == review.posted_revision)
    part = arrival.terms.part_number
    rows = connection.execute(
        """WITH related AS (
            SELECT r.order_id::text AS order_id, r.po_number, r.revision::text AS posted_revision,
                   r.recorded_at, r.action AS operation, r.evidence->>'status' AS status,
                   r.evidence->>'receiver_number' AS receiver_number,
                   r.evidence#>>'{evidence,debit_number}' AS debit_number,
                   r.intent#>>'{receipt,received_date}' AS received_date,
                   r.intent#>>'{receipt,stock_quantity}' AS stock_quantity,
                   r.intent#>>'{receipt,area}' AS area,
                   line->>'stock_unit' AS stock_unit, line->>'part_number' AS part_number,
                   r.action IN ('receive_po','reject_receipt') AND (
                       r.intent#>>'{receipt,received_date}' > %(date)s OR
                       CASE WHEN r.action='reject_receipt' THEN r.evidence#>>'{evidence,debit_number}'
                            ELSE r.evidence->>'receiver_number' END > %(number)s OR
                       r.evidence->>'receiver_number'=%(number)s
                   ) AS costing_check
            FROM companion_service.purchase_revisions r
            JOIN jsonb_array_elements(r.document->'lines') line
              ON line->>'line_id'=r.intent#>>'{receipt,line_id}' AND line->>'part_number'=%(part)s
            WHERE r.order_id<>%(order)s AND (r.document->'lines') @> %(parts)s
              AND r.action IN ('receive_po','accept_receipt','reject_receipt','correct_receipt')
              AND r.evidence->>'status'='verified'
        )
        SELECT * FROM related
        WHERE costing_check OR recorded_at>%(after)s
        ORDER BY costing_check DESC NULLS LAST, recorded_at DESC, order_id, posted_revision
        LIMIT %(limit)s""",
        {
            "order": int(order.order_id),
            "part": part,
            "parts": Jsonb([{"part_number": part}]),
            "date": arrival.received_date.isoformat(),
            "number": arrival.receiver_number,
            "after": arrival.recorded_at,
            "limit": COUNT_HISTORY_LIMIT + 1,
        },
    ).fetchall()
    return count_history(order, arrival, rows)


def _receipt_reviews(connection, row):
    # Lot authorizations must outlive the 200-row activity preview, including
    # when a user opens the PO at an earlier revision.
    records = connection.execute(
        """SELECT revision,actor_name,recorded_at,evidence FROM companion_service.purchase_revisions
           WHERE order_id=%s AND revision<=%s AND action='review_receipt' ORDER BY revision""",
        (row["order_id"], row["revision"]),
    )
    return tuple(
        ReceiptReviewRecord.model_validate_json(
            json.dumps(
                item["evidence"]
                | {
                    "revision": str(item["revision"]),
                    "actor": item["actor_name"],
                    "recorded_at": item["recorded_at"].isoformat(),
                }
            )
        )
        for item in records
    )


def order_detail(connection, row, *, historical=False, claim=None, viewer=None):
    records = connection.execute(
        """SELECT revision,action,status,reason,actor_name,recorded_at,
        CASE WHEN action IN ('route_approval','withdraw_approval_route','approve','approve_issue','return')
             THEN evidence->'assignment' END AS assignment,
        CASE WHEN action='acknowledge' THEN evidence->'confirmation' END AS confirmation,
        CASE WHEN action='compare_freight' THEN evidence->'invoice' END AS invoice
        FROM companion_service.purchase_revisions WHERE order_id=%s AND revision<=%s
        ORDER BY revision DESC LIMIT 200""",
        (row["order_id"], row["revision"]),
    )
    document = document_of(row)
    events = receipts(connection, row, historical=historical, claim=claim)
    reviews = _receipt_reviews(connection, row) if events else ()
    confirmation = issued_document = None
    last = None
    split_review_lines = ()
    if row["issued_revision"]:
        # A long order history can exceed the visible journal. Anchor the last promise to this issue alone.
        last = connection.execute(
            """SELECT revision,evidence->'confirmation' AS confirmation FROM companion_service.purchase_revisions
            WHERE order_id=%s AND revision BETWEEN %s AND %s AND action='acknowledge'
            ORDER BY revision DESC LIMIT 1""",
            (row["order_id"], row["issued_revision"], row["revision"]),
        ).fetchone()
        confirmation = _confirmation(last) if last else None
        if confirmation and confirmation.split_promises:
            # Receipt corrections and later slips can cancel each other out
            # without telling us which dated portion actually arrived.
            scheduled = {p.line_id for p in confirmation.split_promises}
            changed = {
                event.line_id
                for event in events
                if event.operation in {"receive_po", "correct_receipt"}
                and (event.posted_revision is None or int(event.posted_revision) > last["revision"])
            }
            split_review_lines = tuple(sorted(scheduled & changed))
        proposing = row["status"] in {"draft", "submitted", "approved"} or (
            row["status"] in {"sending", "uncertain"} and row["intent"]["operation"] in {"amend_po", "cancel_po"}
        )
        if proposing:
            issued_document = document_of(current_version(connection, row["order_id"], row["issued_revision"]))
    return PurchaseOrder(
        approval_route=active_route(row, viewer) if not historical else None,
        freight_summary=freight_summary(
            issued_document or document, events, _invoices(connection, row) if events else ()
        )
        if row["po_number"]
        else None,
        receipt_command_id=(
            claim["command_id"]
            if claim and (row["intent"] or {}).get("operation_id") == claim["operation_id"]
            else None
        ),
        receipt_rejection=receipt_rejection(claim),
        issued_document=issued_document,
        confirmation=confirmation,
        proposal_revision=str(last["revision"]) if last else None,
        accepted_schedule=accepted_schedule(connection, row, events),
        split_review_lines=split_review_lines,
        agreement=agreement_usage(connection, row["order_id"], document) if document.blanket else None,
        order_id=str(row["order_id"]),
        revision=str(row["revision"]),
        status=row["status"],
        po_number=row["po_number"],
        issued_revision=str(row["issued_revision"]) if row["issued_revision"] else None,
        document=document,
        history=tuple(_history(item) for item in records),
        receipts=events,
        # Pending changes are review evidence. Only a verified issue changes open quantities.
        receipt_reviews=reviews,
        balances=inspection_balances(
            balances(
                issued_document or document, events, superseded=_superseded_holds(connection, row, events, historical)
            ),
            events,
            reviews,
        ),
        pending_operation=row["intent"]["operation"] if row["status"] in {"sending", "uncertain"} else None,
    )


def _summary(row, viewer):
    doc = document_of(row)
    return PurchaseSummary(
        split_award=doc.lines[0].split_award,
        open_debits=tuple(OpenDebit.model_validate_json(json.dumps(item)) for item in row["open_debits"] or ()),
        approval_route=active_route(row, viewer),
        open_replacements=tuple(OpenReplacement.model_validate(item) for item in row["open_replacements"] or ()),
        confirmation=_confirmation(row),
        delivered_total=doc.delivered_total,
        order_id=str(row["order_id"]),
        revision=str(row["revision"]),
        status=row["status"],
        po_number=row["po_number"],
        blanket=doc.blanket,
        release_of=doc.release_of,
        related_document=doc.related_document,
        supplier_id=doc.supplier_id,
        supplier_name=doc.supplier_name,
        reference=doc.reference,
        currency=doc.currency,
        total=doc.total,
        delivery_date=doc.delivery_date,
        parts=tuple(item.part_number for item in doc.lines),
        updated_by=row["actor_name"],
        updated_at=row["recorded_at"],
    )


def _other_bids(connection, request_id):
    if not request_id:
        return [], []
    number = int(request_id)
    siblings = related_requests(connection, [number]).get(number)
    if not siblings:
        return [], []
    request = connection.execute(
        "SELECT lines FROM companion_service.quote_requests WHERE request_id=%s", (number,)
    ).fetchone()
    return list(map(str, siblings)), [line["part_number"] for line in request["lines"]]


def list_orders(connection, query, *, viewer=None):
    siblings, common = _other_bids(connection, query.request_id)
    verify = None
    if query.queue == "follow_up":
        verify = verification_operations(current_permissions(connection, viewer)) if viewer else []
    params = {
        "verify": verify,
        "before": int(query.before_id) if query.before_id is not None else None,
        "states": QUEUES[query.queue],
        "credit": query.queue == "credit",
        "replacements": query.queue == "replacements",
        "missing": query.awaiting_confirmation,
        "review": query.freight_variance_only,
        "supplier": query.supplier_id,
        "request_id": query.request_id,
        "siblings": siblings,
        "requested_parts": common,
        "release_of": query.release_of,
        "part": query.part_number,
        "patterns": SearchQuery(query.search).patterns,
        "size": query.limit + 1,
    }
    rows = connection.execute(
        """SELECT p.*, latest.confirmation, due.open_replacements, pending.open_debits
        FROM companion_service.purchase_current p
        LEFT JOIN LATERAL (
            SELECT r.evidence->'confirmation' AS confirmation FROM companion_service.purchase_revisions r
            WHERE r.order_id=p.order_id AND r.revision BETWEEN p.issued_revision AND p.revision
              AND r.action='acknowledge' ORDER BY r.revision DESC LIMIT 1
        ) latest ON p.issued_revision IS NOT NULL
        LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
                    'debit_number',c.evidence->>'debit_number','receiver_number',r.evidence->>'receiver_number',
                    'reference',c.evidence#>>'{credit,reference}','part_number',line->>'part_number',
                    'stock_unit',line->>'stock_unit','open_quantity',trim_scale(remaining.qty)::text)
                    ORDER BY r.revision) AS open_replacements,
                   string_agg(concat_ws(' ',c.evidence->>'debit_number',r.evidence->>'receiver_number',
                                        c.evidence#>>'{credit,reference}'),' ') AS supplier_refs
            FROM companion_service.purchase_revisions r
            JOIN companion_service.purchase_revisions c ON c.order_id=r.order_id AND c.action='resolve_credit'
                AND c.evidence->>'debit_number'=r.evidence#>>'{evidence,debit_number}'
                AND c.evidence#>>'{credit,resolution}'='replacement_agreement'
            JOIN jsonb_array_elements(r.document->'lines') line ON line->>'line_id'=r.intent#>>'{receipt,line_id}'
            CROSS JOIN LATERAL (
                SELECT COALESCE(c.evidence->>'response_quantity', r.intent#>>'{receipt,stock_quantity}')::numeric
                    - COALESCE(sum((d.evidence#>>'{replacement_delivery,stock_quantity}')::numeric),0) AS qty
                FROM companion_service.purchase_revisions d WHERE d.order_id=r.order_id
                    AND d.action='link_replacement' AND d.evidence->>'debit_number'=c.evidence->>'debit_number'
                    AND (d.evidence#>>'{replacement_delivery,agreement_reference}' IS NULL
                         OR d.evidence#>>'{replacement_delivery,agreement_reference}'=c.evidence#>>'{credit,reference}')
            ) remaining
            WHERE %(replacements)s AND r.order_id=p.order_id AND r.action='reject_receipt'
                AND r.evidence->>'status'='verified' AND remaining.qty>0
                AND (%(part)s::text IS NULL OR line->>'part_number'=%(part)s)
        ) due ON p.issued_revision IS NOT NULL
        LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
                    'debit_number',r.evidence#>>'{evidence,debit_number}', 'receiver_number',r.evidence->>'receiver_number',
                    'part_number',line->>'part_number', 'stock_unit',line->>'stock_unit',
                    'owner',assigned.review->>'owner','due_date',assigned.review->>'due_date',
                    'open_quantity',trim_scale(remaining.qty)::text) ORDER BY r.revision) AS open_debits,
                   string_agg(concat_ws(' ',r.evidence#>>'{evidence,debit_number}',r.evidence->>'receiver_number',
                                        assigned.review->>'owner'),' ') AS debit_refs
            FROM companion_service.purchase_revisions r
            JOIN jsonb_array_elements(r.document->'lines') line ON line->>'line_id'=r.intent#>>'{receipt,line_id}'
            CROSS JOIN LATERAL (
                SELECT (r.intent#>>'{receipt,stock_quantity}')::numeric
                    - COALESCE(sum(COALESCE(c.evidence->>'response_quantity',r.intent#>>'{receipt,stock_quantity}')::numeric),0) AS qty
                FROM companion_service.purchase_revisions c WHERE c.order_id=r.order_id AND c.action='resolve_credit'
                  AND c.evidence->>'debit_number'=r.evidence#>>'{evidence,debit_number}'
            ) remaining
            LEFT JOIN LATERAL (
                SELECT a.evidence->'review' AS review FROM companion_service.purchase_revisions a
                WHERE a.order_id=r.order_id AND a.action='review_receipt'
                  AND a.evidence#>>'{review,kind}'='assignment' AND a.evidence#>>'{review,posted_revision}'=r.revision::text
                ORDER BY a.revision DESC LIMIT 1
            ) assigned ON true
            WHERE %(credit)s AND r.order_id=p.order_id AND r.action='reject_receipt'
                AND r.evidence->>'status'='verified' AND remaining.qty>0
                AND (%(part)s::text IS NULL OR line->>'part_number'=%(part)s)
        ) pending ON p.issued_revision IS NOT NULL
        LEFT JOIN LATERAL (
            SELECT string_agg(b.evidence#>>'{invoice,reference}', ' ') AS refs,
                   bool_or((b.evidence#>>'{invoice,difference}')::numeric <> 0) AS disputed
            FROM companion_service.purchase_revisions b
            WHERE b.order_id=p.order_id AND b.action='compare_freight'
            AND (%(review)s OR cardinality(%(patterns)s::text[])>0)
            AND NOT EXISTS (
                SELECT 1 FROM companion_service.purchase_revisions later WHERE later.order_id=b.order_id
                AND later.action='compare_freight' AND later.evidence#>>'{invoice,supersedes}'=b.revision::text
            )
        ) bills ON p.issued_revision IS NOT NULL
        WHERE (%(before)s::bigint IS NULL OR p.order_id<%(before)s)
        AND (%(verify)s::text[] IS NULL OR p.intent->>'operation'=ANY(%(verify)s::text[]))
        AND (NOT %(review)s OR bills.disputed)
        AND (NOT %(replacements)s OR due.open_replacements IS NOT NULL)
        AND (NOT %(missing)s OR (p.status IN ('open','partial') AND latest.confirmation IS NULL))
        AND (%(states)s::text[] IS NULL OR status=ANY(%(states)s::text[]))
        AND (NOT %(credit)s OR pending.open_debits IS NOT NULL)
        AND (%(release_of)s::text IS NULL OR document->>'release_of'=%(release_of)s)
        AND (%(supplier)s::text IS NULL OR document->>'supplier_id'=%(supplier)s)
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(document->'lines') l
            WHERE (%(part)s::text IS NULL OR l->>'part_number'=%(part)s)
            AND (%(request_id)s::text IS NULL OR l->>'request_id'=%(request_id)s OR
                 (l->>'request_id'=ANY(%(siblings)s::text[]) AND l->>'part_number'=ANY(%(requested_parts)s::text[]))))
        AND NOT EXISTS (
            SELECT 1 FROM unnest(%(patterns)s::text[]) AS terms(pattern)
            WHERE lower(concat_ws(' ',p.order_id,p.po_number,document->>'supplier_id',
                    document->>'supplier_name',document->>'related_document',document->>'reference',
                    latest.confirmation->>'tracking',latest.confirmation->>'reference',due.supplier_refs,pending.debit_refs,bills.refs)) NOT LIKE pattern
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(document->'lines') AS line
                WHERE lower(line->>'part_number') LIKE pattern OR lower(line->>'description') LIKE pattern)
        ) ORDER BY p.order_id DESC LIMIT %(size)s""",
        params,
    ).fetchall()
    page = tuple(_summary(row, viewer) for row in rows[: query.limit])
    return page, page[-1].order_id if len(rows) > query.limit else None
