"""Authenticated purchasing commands. The approval queue is independent from available supply."""

from hashlib import sha256
from uuid import UUID

from .api_contract import ContextChanged, parse_body
from .purchase_agreements import check_closure
from .purchase_catalog import CatalogQuery
from .purchase_delivery import for_practice
from .purchase_dispatch import DISPATCH, claim, dispatch, posting_readiness, require_current_source, support
from .purchase_freight import compare_freight, recovered_freight
from .purchase_limits import enforce_amount
from .purchase_operations import RECEIVING
from .purchase_preflight import check_native_text, validate_native_order
from .purchase_receipts import balances, check_amendment, fulfillment_state
from .purchase_repository import (
    append_order,
    check_duplicates,
    current_version,
    document_of,
    list_orders,
    order_detail,
    other_order_movements,
    prior_command,
    receipt_claim,
)
from .purchase_returns import follow_up_return, replacement_matches
from .purchase_routing import ApprovalPool, decision_assignment
from .purchase_schedule import decide, review_result, scenario
from .purchase_terms import prepare_order, verify_award, verify_seller
from .purchase_trace import purchase_trace
from .purchase_values import (
    PURCHASE_ROUTES,
    PurchaseCommand,
    PurchaseConflict,
    PurchaseDetailQuery,
    PurchaseDetailResponse,
    PurchaseListQuery,
    PurchaseListResponse,
    SavePurchaseDraft,
)
from .quote_split import save_split, split_catalog
from .receipt_reviews import review_evidence
from .store import ServiceStore
from .users import authorize_permission

REQUESTS = {path: body for path, _, body, _ in PURCHASE_ROUTES}
APPROVAL = {
    "route_approval",
    "withdraw_approval_route",
    "return",
    "approve",
    "approve_issue",
    "issue",
    "resolve_credit",
    "close_blanket",
    "reopen_blanket",
    "accept_schedule",
    "withdraw_schedule",
}


def _permission(command):
    if isinstance(command, PurchaseDetailQuery) and command.approvers_for:
        return "approve_purchases"
    if isinstance(command, PurchaseDetailQuery) and (command.replacement_lookup or command.receipt_command_id):
        return "receive_purchases"
    if isinstance(command, SavePurchaseDraft):
        return "prepare_purchases"
    if isinstance(command, PurchaseCommand):
        if command.receipt_review:
            return "prepare_purchases" if command.receipt_review.kind == "assignment" else "receive_purchases"
        if command.action in APPROVAL:
            return "approve_purchases"
        if command.action in RECEIVING or command.action in {"link_replacement", "reconcile_freight"}:
            return "receive_purchases"
        # Verification checks the original operation's grant when it loads the intent.
        if command.action != "verify":
            return "prepare_purchases"
    return "purchasing"


def _advance(connection, actor, previous, command, key, digest, catalog, capabilities, charges, comparison, assignment):
    status = previous["status"] if previous else None
    order = order_detail(connection, previous) if previous else None
    before = order.document if previous else None
    if isinstance(command, SavePurchaseDraft):
        if status not in {None, "draft"} or (before and before.change == "cancel_po"):
            raise PurchaseConflict("invalid_order_transition")
        document = prepare_order(connection, command, before, catalog=catalog)
        if order:
            check_amendment(order, document)
        check_duplicates(connection, document, command.order_id)
        return append_order(
            connection,
            actor,
            previous,
            document=document,
            status="draft",
            action="edit" if previous else "create",
            key=key,
            digest=digest,
        )
    action = command.action
    # The assignment is attached to one exact submitted revision. A status-preserving
    # note or a second linked order must never implicitly retire that assignment.
    if (
        status == "submitted"
        and previous["action"] == "route_approval"
        and action
        not in {
            "route_approval",
            "withdraw_approval_route",
            "return",
            "approve",
            "revise",
        }
    ):
        raise PurchaseConflict("approval_route_pending")
    if action in {
        "acknowledge",
        "compare_freight",
        "reconcile_freight",
        "review_receipt",
        "accept_schedule",
        "withdraw_schedule",
        "route_approval",
        "withdraw_approval_route",
    }:
        reason = command.reason
        if action == "review_receipt":
            evidence = review_evidence(order, command.receipt_review)
            if command.receipt_review.kind == "count_review":
                snapshot = other_order_movements(connection, order, command.receipt_review)
                evidence["other_orders"] = snapshot.model_dump(mode="json")
            label = {
                "inspection": "Inspection decision",
                "count_review": "Count review",
                "pickup": "Carrier pickup",
                "assignment": "Debit follow-up",
                "labels": "Box label set",
            }[command.receipt_review.kind]
            reason = f"{label} · Receiver {command.receipt_review.receiver_number}"
        elif action in {"route_approval", "withdraw_approval_route"}:
            if status != "submitted":
                raise PurchaseConflict("invalid_order_transition")
            if previous["action"] == "route_approval" and previous["evidence"]["target_sid"] == actor.sid:
                raise PurchaseConflict("approval_route_changed")
            if action == "route_approval":
                evidence = ApprovalPool.read(connection, previous, before).assign(actor.sid, command.substitute)
            elif previous["action"] == "route_approval":
                evidence = {"assignment": previous["evidence"]["assignment"]}
            else:
                raise PurchaseConflict("approval_route_changed")
        elif action in {"accept_schedule", "withdraw_schedule"}:
            evidence = decide(connection, order, command, comparison)
        elif action == "acknowledge":
            command.confirmation.check(order)
            evidence = {"confirmation": command.confirmation.model_dump(mode="json")}
        elif action == "reconcile_freight":
            evidence = recovered_freight(order, charges)
        else:
            evidence = {"invoice": compare_freight(order, command.invoice).model_dump(mode="json")}
        return append_order(
            connection,
            actor,
            previous,
            document=before,
            status=status,
            action=action,
            reason=reason,
            key=key,
            digest=digest,
            evidence=evidence,
        )
    if action in {"resolve_credit", "replace", "redraft_replacement", "link_replacement"}:
        return follow_up_return(connection, actor, previous, order, command, key, digest)
    change = {
        ("draft", "submit"): "submitted",
        ("submitted", "return"): "draft",
        ("submitted", "approve"): "approved",
        ("submitted", "revise"): "draft",
        ("approved", "revise"): "draft",
        ("draft", "cancel"): "cancelled",
        ("approved", "cancel"): "cancelled",
    }.get((status, action))
    document = before
    if action in {"close_blanket", "reopen_blanket"}:
        change = check_closure(order, action)
        if action == "reopen_blanket":
            verify_seller(document, catalog)
    elif status in {"open", "partial"} and action in {"revise", "request_cancel"}:
        if not command.reason:
            raise PurchaseConflict("change_reason_required")
        if any(line.holds for line in order.balances):
            raise PurchaseConflict("pending_inspection")
        cancelling = action == "request_cancel"
        document = before.model_copy(
            update={"change": "cancel_po" if cancelling else "amend_po", "change_reason": command.reason}
        )
        if document.change in capabilities.operations:
            check_native_text(command.reason, 4096, "invalid_native_reason")
        change = "submitted" if cancelling else "draft"
    elif not change:
        raise PurchaseConflict("invalid_order_transition")
    elif order.po_number and (action == "cancel" or (before.change == "cancel_po" and action in {"return", "revise"})):
        # Withdrawing an unissued proposal never cancels the actual PO.
        issued = current_version(connection, order.order_id, order.issued_revision)
        document = document_of(issued)
        change = fulfillment_state(balances(document, order.receipts))
    elif action in {"submit", "approve"} and document.change != "cancel_po":
        verify_award(connection, document, command.order_id, catalog)
        if not document.blanket and document.change in capabilities.operations:
            validate_native_order(document, document.change)
        if action == "approve" and document.blanket:
            change = "blanket"
        check_duplicates(connection, document, command.order_id)
    return append_order(
        connection,
        actor,
        previous,
        document=document,
        status=change,
        action=action,
        evidence=assignment,
        reason=command.reason,
        key=key,
        digest=digest,
    )


def _commit(connection, actor, command, key, path, capabilities, catalog, charges=None, compare=None):
    digest = sha256((path + "\n" + command.model_dump_json()).encode("utf-8")).hexdigest()
    prior = prior_command(connection, actor, key, digest)
    if prior:
        return current_version(connection, prior), False
    if isinstance(command, SavePurchaseDraft) and command.split_award:
        return save_split(connection, actor, command, key, digest, catalog), False
    previous = current_version(connection, command.order_id) if command.order_id is not None else None
    if command.order_id is not None and previous is None:
        raise PurchaseConflict("not_found")
    if previous is not None and str(previous["revision"]) != command.expected_revision:
        raise PurchaseConflict("stale_order")
    if isinstance(command, PurchaseCommand) and command.action in {
        "approve",
        "approve_issue",
        "issue",
        "reopen_blanket",
        "accept_schedule",
        "withdraw_schedule",
        "route_approval",
    }:
        enforce_amount(connection, actor, document_of(previous), order_id=previous["order_id"])
    # A simultaneous retry may already have committed while we were comparing
    # the plan. Resolve the journal key and expected revision before reviewing
    # the capture under the lock. A retry must never re-evaluate the decision.
    comparison = compare() if compare else None
    if isinstance(command, PurchaseCommand) and command.planning_token:
        if not comparison or comparison[1].token != command.planning_token:
            raise PurchaseConflict("planning_changed")
    assignment = None
    if isinstance(command, PurchaseCommand) and command.action in {"approve", "approve_issue", "return"}:
        assignment = decision_assignment(connection, actor, previous, document_of(previous), command)
    if isinstance(command, PurchaseCommand) and command.action in DISPATCH:
        return claim(
            connection, actor, previous, command, key, digest, capabilities, catalog, assignment=assignment
        ), True
    return _advance(
        connection, actor, previous, command, key, digest, catalog, capabilities, charges, comparison, assignment
    ), False


class ServicePurchases:
    def __init__(
        self,
        database,
        *,
        source_instance,
        supplier_lookup,
        writer=None,
        catalog=None,
        source_check_file=None,
        projection=None,
    ):
        self.catalog = catalog
        self.source_check_file = source_check_file
        self.store = ServiceStore(database, source_instance=source_instance)
        self.delivery = for_practice(writer)
        self.supplier_lookup = supplier_lookup
        self.projection = projection

    def _review(self, actor, command, request):
        if isinstance(command, PurchaseDetailQuery) and command.review:
            revision, kind = command.review_revision, command.review
        elif isinstance(command, PurchaseCommand) and command.planning_token:
            revision = command.expected_revision
            kind = {"accept_schedule": "delivery", "request_cancel": "cancel"}.get(command.action, "change")
        else:
            return None
        with self.store.transaction() as connection:
            authorize_permission(connection, actor, _permission(command))
            if (
                request.command_id
                and connection.execute(
                    "SELECT 1 FROM companion_service.purchase_revisions WHERE actor_sid=%s AND command_id=%s",
                    (actor.sid, UUID(request.command_id)),
                ).fetchone()
            ):
                return None
            row = current_version(connection, command.order_id)
            if not row or str(row["revision"]) != revision:
                raise PurchaseConflict("stale_order")
            order = order_detail(connection, row)
            query = scenario(connection, order, kind)
        # The isolated planner runs outside the service-wide write lock.
        return order, query, self.projection(actor, query) if self.projection else None

    def _catalog(self, actor, command, key):
        if not self.catalog:
            return None
        if isinstance(command, PurchaseCommand) and command.action not in {
            "submit",
            "approve",
            "approve_issue",
            "issue",
            "reopen_blanket",
        }:
            return None
        if isinstance(command, SavePurchaseDraft) and command.release_of:
            return None
        # Do not hold the service-wide write lock while looking up seller references.
        # A replay can use its journal even after the original generation is retired.
        with self.store.transaction() as connection:
            authorize_permission(connection, actor, _permission(command))
            if connection.execute(
                "SELECT 1 FROM companion_service.purchase_revisions WHERE actor_sid=%s AND command_id=%s",
                (actor.sid, key),
            ).fetchone():
                return None
            if isinstance(command, PurchaseCommand):
                row = current_version(connection, command.order_id)
                if not row or str(row["revision"]) != command.expected_revision:
                    return None
                document = document_of(row)
                if document.change == "cancel_po":
                    return None
            else:
                document = command
        if isinstance(command, SavePurchaseDraft) and command.split_award:
            return split_catalog(self.catalog, actor, command)
        if document.supplier_id.lower().startswith("manual:"):
            return None
        query = CatalogQuery(supplier_id=document.supplier_id, parts=tuple(line.part_number for line in document.lines))
        return self.catalog(actor, query)

    def _read_freight(self, actor, command, key):
        # Check the grant before reading. Recheck it and the revision under
        # the write lock afterwards. Never wait on pc/MRP inside that lock.
        with self.store.transaction() as connection:
            authorize_permission(connection, actor, "receive_purchases")
            row = connection.execute(
                """SELECT r.intent FROM companion_service.purchase_current p
                   JOIN companion_service.purchase_revisions r ON r.order_id=p.order_id
                   WHERE p.order_id=%s AND p.revision=%s AND p.status IN ('open','partial','received','cancelled')
                   AND r.action='receive_po' AND r.evidence->>'status'='verified'
                   AND r.intent->>'po_number'=p.po_number AND r.evidence->>'po_number'=p.po_number
                   AND NOT EXISTS (SELECT 1 FROM companion_service.purchase_revisions
                                   WHERE actor_sid=%s AND command_id=%s)
                   ORDER BY r.revision DESC LIMIT 1""",
                (int(command.order_id), int(command.expected_revision), actor.sid, key),
            ).fetchone()
        return self.delivery.read_freight(row["intent"]) if row else None

    def execute(self, actor, context, request):
        command = parse_body(request.body, REQUESTS[request.path])
        write = isinstance(command, (SavePurchaseDraft, PurchaseCommand))
        lookup = command.replacement_lookup if isinstance(command, PurchaseDetailQuery) else None
        if (write and command.expected_context != context) or (lookup and lookup.expected_context != context):
            raise ContextChanged
        capabilities = support(self.delivery)
        envelope = {"contract": "companion-v1", "context": context, "delivery": capabilities}
        try:
            send = False
            preview = self._review(actor, command, request)
            catalog = self._catalog(actor, command, UUID(request.command_id)) if write else None
            charges = None
            if isinstance(command, PurchaseCommand) and command.action == "reconcile_freight":
                charges = self._read_freight(actor, command, UUID(request.command_id))
            with self.store.transaction(write=write) as connection:
                state = self.store.state(connection, lock=write)
                if catalog and catalog.get("generation_id") != state["active_generation"]:
                    catalog = None
                authorize_permission(connection, actor, _permission(command))

                def comparison():
                    order, query, page = preview
                    review = review_result(order, query, page, state, self.source_check_file)
                    return query, review, page["result"]["basis"]

                if isinstance(command, PurchaseListQuery):
                    if command.include_posting_readiness:
                        envelope["posting_readiness"] = posting_readiness(
                            connection, actor, self.delivery, capabilities, self.source_check_file, state
                        )
                    page, more = list_orders(connection, command, viewer=actor)
                    result = PurchaseListResponse(**envelope, orders=page, next_before_id=more)
                    return 200, result.model_dump(mode="json")
                if isinstance(command, PurchaseDetailQuery):
                    row = current_version(connection, command.order_id, command.revision)
                    if not row:
                        return 404, {"error": "not_found"}
                    if preview and str(row["revision"]) != command.review_revision:
                        raise PurchaseConflict("stale_order")
                    if preview:
                        envelope["planning_review"] = comparison()[1]
                    if command.approvers_for:
                        if str(row["revision"]) != command.approvers_for:
                            raise PurchaseConflict("stale_order")
                        if row["status"] != "submitted":
                            raise PurchaseConflict("invalid_order_transition")
                        envelope["approval_choices"] = ApprovalPool.read(connection, row, document_of(row)).options(
                            actor.sid
                        )
                else:
                    row, send = _commit(
                        connection,
                        actor,
                        command,
                        UUID(request.command_id),
                        request.path,
                        capabilities,
                        catalog,
                        charges,
                        comparison if preview else None,
                    )
                if send:
                    # Roll back the uncommitted claim on failure. An exact command
                    # replay above is still readable after the source ages out.
                    require_current_source(self.source_check_file, state, row)
                else:
                    claim_key = command.receipt_command_id if isinstance(command, PurchaseDetailQuery) else None
                    detail = order_detail(
                        connection,
                        row,
                        historical=isinstance(command, PurchaseDetailQuery) and command.revision is not None,
                        viewer=actor,
                        claim=receipt_claim(connection, actor, row, claim_key) if claim_key else None,
                    )
                    if lookup:
                        envelope["replacement_matches"] = replacement_matches(connection, detail, lookup)
                    if isinstance(command, SavePurchaseDraft) and command.split_award:
                        # Replays may return an edited order. The paired ID stays on the create receipt.
                        created = current_version(connection, row["order_id"], 1)
                        envelope["split_order_id"] = created["evidence"]["split_order_id"]
                    if isinstance(command, PurchaseDetailQuery) and command.trace:
                        envelope["trace"] = purchase_trace(connection, detail, command.trace)
                    # Releases change the available quantity without advancing
                    # the agreement's own revision. Recheck under this read.
                    if preview and isinstance(command, PurchaseDetailQuery) and command.review == "agreement":
                        if scenario(connection, detail, "agreement") != preview[1]:
                            raise PurchaseConflict("planning_changed")
            if send:
                detail = dispatch(
                    self.store,
                    self.delivery,
                    actor,
                    row,
                    self.supplier_lookup,
                    state["active_generation"],
                    self.source_check_file,
                    reviewed_plan=preview[2] if preview else None,
                )
            result = PurchaseDetailResponse(
                **envelope, order=detail, supports_planning_review=self.projection is not None
            )
            return 200, result.model_dump(mode="json")
        except PurchaseConflict as conflict:
            return (404 if str(conflict) == "not_found" else 409), {"error": str(conflict)}
