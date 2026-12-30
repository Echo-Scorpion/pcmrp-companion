"""Read explicitly linked lots from a retained evidence set, separately from design where-used."""

from abc import ABC, abstractmethod
from collections import Counter, defaultdict
from decimal import Decimal
from hashlib import sha256

from book_builder.contract_json import read_object

from .api_contract import ContextChanged, parse_body
from .lot_trace_schema import verify_lot_trace
from .lot_trace_values import LotExport, LotTrace, LotTraceQuery, LotTraceResponse, UnconfirmedIssue
from .store import StoreConflict
from .users import authorize_permission

MAX_EXPORT_BYTES = 1024 * 1024


class DetachedExportOwner(ABC):
    """An explicit offline destination, never a service request or database role."""

    @abstractmethod
    def retain(self, evidence: LotExport, payload: bytes) -> bool: ...


def parse_lot_export(payload):
    if type(payload) is not bytes or not 0 < len(payload) <= MAX_EXPORT_BYTES:
        raise ValueError("Expected bounded trace evidence")
    read_object(payload)  # Reject duplicate JSON fields before interpreting identities.
    return LotExport.model_validate_json(payload)


def retain_lot_export(owner, payload):
    """Owner-only ingestion seam for an approved per-part export. Never exposed as a service command."""
    evidence = parse_lot_export(payload)
    if isinstance(owner, DetachedExportOwner):
        return owner.retain(evidence, payload)
    key = evidence.generation_id, evidence.part_number
    digest = sha256(payload).hexdigest()
    row = owner.execute(
        "INSERT INTO companion_service.inventory_lot_exports (generation_id,part_number,evidence,evidence_sha256) "
        "VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING evidence_sha256",
        (*key, payload, digest),
    ).fetchone()
    if row:
        return True
    retained = owner.execute(
        "SELECT 1 FROM companion_service.inventory_lot_exports "
        "WHERE generation_id=%s AND part_number=%s AND evidence_sha256=%s AND evidence=%s",
        (*key, digest, payload),
    ).fetchone()
    if not retained:
        raise StoreConflict("This part already has a different export for this capture")
    return False


def _receiver_key(row):
    return row.receiver, row.po_number, row.item_number, row.lot


def _assess_issues(export, receipts, lot):
    by_id = {row.receipt_id: row for row in receipts}
    receipt_ids = Counter(row.receipt_id for row in export.receipts)
    receiver_keys = Counter(_receiver_key(row) for row in export.receipts)
    issue_ids = Counter(row.issue_id for row in export.issues)
    quantities = defaultdict(Decimal)
    for row in export.issues:
        if row.state == "issued" and row.receipt_id in by_id and row.unit == by_id[row.receipt_id].unit:
            quantities[row.receipt_id] += Decimal(row.quantity)
    confirmed, gaps = [], []
    for row in export.issues:
        receipt = by_id.get(row.receipt_id)
        if lot is not None and row.lot != lot and receipt is None:
            continue
        if issue_ids[row.issue_id] != 1:
            reason = "duplicate_identity"
        elif row.state == "reversed":
            reason = "issue_reversed"
        elif receipt is None:
            reason = "receipt_missing"
        elif receipt_ids[row.receipt_id] != 1 or receiver_keys[_receiver_key(receipt)] != 1:
            reason = "duplicate_identity"
        elif receipt.state != "accepted":
            reason = "receipt_not_accepted"
        elif row.lot != receipt.lot:
            reason = "lot_mismatch"
        elif row.unit != receipt.unit:
            reason = "unit_mismatch"
        elif quantities[row.receipt_id] > Decimal(receipt.quantity):
            reason = "excess_quantity"
        else:
            confirmed.append(row)
            continue
        gaps.append(UnconfirmedIssue(issue_id=row.issue_id, reason=reason))
    return tuple(confirmed), tuple(gaps), quantities


def compare_lot(export, lot):
    receipts = tuple(row for row in export.receipts if row.lot == lot)
    confirmed, gaps, _ = _assess_issues(export, receipts, lot)
    return LotTrace(source_reference=export.source_reference, receipts=receipts, confirmed=confirmed, gaps=gaps)


def review_lot_export(export):
    """Assess every issue once, including records unreachable by an exact lot search."""
    confirmed, gaps, quantities = _assess_issues(export, export.receipts, None)
    blockers = {gap.reason for gap in gaps if gap.reason == "duplicate_identity"}
    ids = {row.receipt_id: row for row in export.receipts}
    if not ids:
        blockers.add("receipt_required")
    if len(ids) != len(export.receipts) or len({_receiver_key(row) for row in export.receipts}) != len(ids):
        blockers.add("duplicate_identity")
    for issue in export.issues:
        receipt = ids.get(issue.receipt_id)
        if receipt is None:
            if issue.lot is None:
                blockers.add("untraceable_issue")
            continue
        if issue.lot is not None and issue.lot != receipt.lot:
            blockers.add("lot_mismatch")
        if issue.unit != receipt.unit:
            blockers.add("unit_mismatch")
        if quantities[receipt.receipt_id] > Decimal(receipt.quantity):
            blockers.add("excess_quantity")
    return {
        "confirmed_issue_ids": [] if blockers else [row.issue_id for row in confirmed],
        "gaps": [gap.model_dump() for gap in gaps],
        "blockers": sorted(blockers),
    }


def _stored_export(connection, query):
    if not connection.execute("SELECT to_regclass('companion_service.lot_trace_schema') AS name").fetchone()["name"]:
        return None
    verify_lot_trace(connection)
    row = connection.execute(
        "SELECT evidence,evidence_sha256 FROM companion_service.inventory_lot_exports "
        "WHERE generation_id=%s AND part_number=%s",
        (query.generation_id, query.part_number),
    ).fetchone()
    if not row:
        return None
    if sha256(row["evidence"]).hexdigest() != row["evidence_sha256"]:
        raise StoreConflict("The retained lot export changed")
    try:
        return parse_lot_export(row["evidence"])
    except (ValueError, RecursionError) as error:
        raise StoreConflict("Invalid retained lot export") from error


def read_lot_trace(store, actor, context, request, *, practice=None):
    query = parse_body(request.body, LotTraceQuery)
    if query.expected_context != context:
        raise ContextChanged
    with store.transaction() as connection:
        state = store.state(connection)
        authorize_permission(connection, actor, "purchasing")
        if state["active_generation"] != query.generation_id or str(state["policy_revision"]) != query.policy_revision:
            return 409, {"error": "stale_inventory"}
        evidence = practice.lookup(query) if practice is not None else _stored_export(connection, query)
    trace = None
    if evidence is not None:
        if evidence.generation_id != query.generation_id or evidence.part_number != query.part_number:
            raise StoreConflict("The lot export is for another selection")
        trace = compare_lot(evidence, query.lot)
    return 200, LotTraceResponse(
        contract="companion-v1",
        context=context,
        generation_id=query.generation_id,
        policy_revision=query.policy_revision,
        part_number=query.part_number,
        lot=query.lot,
        trace=trace,
    ).model_dump(mode="json")
