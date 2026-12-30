"""Authenticated, read-only operator evidence. No command or delivery calls."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field

from .admission import CONTRACT
from .api_contract import ContextChanged, Revision, ServiceContext, parse_body
from .operator_readiness import OperatorReadinessResponse, read_readiness
from .part_trace import OperatorTraceQuery, OperatorTraceResponse
from .policy_values import Model
from .purchase_operations import Operation as PurchaseOperation
from .report_jobs import pending_document_jobs
from .report_results import ResultIdentity
from .report_work import QUEUE_CAPACITY, Operation
from .store import Forbidden
from .trace_queries import read_trace
from .users import authorize_permission

ORDER_LIMIT = 24


class OperatorQuery(Model):
    expected_context: ServiceContext


class OperatorJob(Model):
    job_id: ResultIdentity
    kind: Literal["book", "report", "individual"]
    operation: Operation
    state: Literal["queued", "running", "uncertain"]


class OperatorPosting(Model):
    order_id: Revision
    command_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    operation: PurchaseOperation
    status: Literal["sending", "uncertain"]


class OperatorRecoveryResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    documents_available: bool
    jobs: Annotated[tuple[OperatorJob, ...], Field(max_length=QUEUE_CAPACITY)]
    orders: Annotated[tuple[OperatorPosting, ...], Field(max_length=ORDER_LIMIT)]
    has_more_orders: bool


OPERATOR_ROUTES = (
    ("/operations/readiness", "readOperatorReadiness", OperatorQuery, OperatorReadinessResponse),
    ("/operations/recovery", "readOperatorRecovery", OperatorQuery, OperatorRecoveryResponse),
    ("/operations/trace", "readOperatorTrace", OperatorTraceQuery, OperatorTraceResponse),
)


def _pending_orders(connection, actor):
    try:
        authorize_permission(connection, actor, "purchasing")
    except Forbidden:
        return ()
    # A verifier can append a later revision. Its actor is not the owner of
    # the interrupted operation. Require the original, immutable sending row.
    rows = connection.execute(
        """SELECT p.order_id, p.intent->>'operation' AS operation, p.status, r.command_id
           FROM companion_service.purchase_current p
           JOIN companion_service.purchase_revisions r
             ON r.order_id=p.order_id AND r.actor_sid=%s AND r.status='sending'
            AND r.action <> 'verify' AND r.intent->>'operation_id'=p.intent->>'operation_id'
           WHERE p.status IN ('sending','uncertain') AND p.intent->>'actor_id'=%s
           ORDER BY p.order_id DESC LIMIT %s""",
        (actor.sid, actor.sid, ORDER_LIMIT + 1),
    ).fetchall()
    return tuple(
        OperatorPosting(
            order_id=str(row["order_id"]),
            operation=row["operation"],
            status=row["status"],
            command_id=row["command_id"],
        )
        for row in rows
    )


def _require_administrator(store, actor):
    with store.transaction() as connection:
        _, role = store.authorized_state(connection, actor)
        if role != "Administrator":
            raise Forbidden("Recovery evidence requires an administrator")


def execute_operator(service, actor, context, request):
    query = parse_body(request.body, OperatorTraceQuery if request.path == "/operations/trace" else OperatorQuery)
    if query.expected_context != context:
        raise ContextChanged
    store = service.users.store
    if request.path == "/operations/readiness":
        # Do not hold a database lease across file I/O. Check access on both sides.
        _require_administrator(store, actor)
        evidence = read_readiness(service.recovery_directory, context, store.source_instance)
        _require_administrator(store, actor)
        return 200, evidence.model_dump(mode="json")
    with store.transaction() as connection:
        store.authorized_state(connection, actor)
        if isinstance(query, OperatorTraceQuery):
            result = read_trace(connection, actor, context, query.part_number)
            return 200, result.model_dump(mode="json")
        orders = _pending_orders(connection, actor)
        documents_available = service.reports is not None
        jobs = pending_document_jobs(connection, actor) if documents_available else ()
        result = OperatorRecoveryResponse(
            contract=CONTRACT,
            context=context,
            documents_available=documents_available,
            jobs=tuple(OperatorJob(**row) for row in jobs),
            orders=orders[:ORDER_LIMIT],
            has_more_orders=len(orders) > ORDER_LIMIT,
        )
    return 200, result.model_dump(mode="json")
