"""Return exact business references or the employee's actionable queues, never a broad text search."""

import re
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from .api_contract import ServiceContext, parse_body
from .ecn_queue_values import ReadEcnQueue
from .engineering_ecn_queue import read_ecn_queue
from .policy_values import Model
from .purchase_operations import verification_operations
from .purchase_repository import QUEUES
from .users import current_permissions


class WorkspaceLookup(Model):
    identifier: Annotated[str, StringConstraints(strip_whitespace=True, max_length=256)] = ""


class WorkspaceMatch(Model):
    kind: Literal["purchase", "quote"]
    id: str
    number: str
    description: str


class ActionCount(Model):
    queue: Literal["approval", "follow_up", "ecn_review", "ecn_send"]
    count: Annotated[int, Field(gt=0)]


class WorkspaceResult(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    matches: tuple[WorkspaceMatch, ...]
    attention: tuple[ActionCount, ...]


WORKSPACE_LOOKUP = ("/workspace/lookup", "lookupWorkspace", WorkspaceLookup, WorkspaceResult)


def _business_refs(db, identifier):
    match = re.fullmatch(r"(?:(PO|RFQ|QUOTE)\s*[-#]?\s*)?([0-9]{1,19})", identifier.upper())
    if not match:
        return
    prefix, number = match.groups()
    # A zero-padded external ID is never an unpadded internal order or RFQ ID.
    internal = int(number) if not number.startswith("0") and int(number) < 2**63 else None
    if prefix in (None, "PO"):
        rows = db.execute(
            "SELECT order_id,po_number,document->>'supplier_name' AS supplier "
            "FROM companion_service.purchase_current WHERE order_id=%s OR po_number=%s ORDER BY order_id",
            (internal, number),
        ).fetchall()
        for row in rows:
            yield WorkspaceMatch(
                kind="purchase",
                id=str(row["order_id"]),
                number=row["po_number"] or str(row["order_id"]),
                description=row["supplier"] or "Purchase order",
            )
    if prefix != "PO" and internal:
        row = db.execute(
            "SELECT request_id,lines->0->>'part_number' AS part FROM companion_service.quote_requests "
            "WHERE request_id=%s",
            (internal,),
        ).fetchone()
        if row:
            yield WorkspaceMatch(kind="quote", id=number, number=number, description=row["part"] or "Supplier quote")


def _attention(db, permissions):
    if permissions.release_boms:
        queue = read_ecn_queue(db, ReadEcnQueue(action="ecn_queue", limit=1))
        for name, key in (("ecn_review", "submitted_count"), ("ecn_send", "approved_count")):
            if queue[key]:
                yield ActionCount(queue=name, count=queue[key])
    if not permissions.purchasing:
        return
    queues = {}
    if permissions.approve_purchases:
        queues["approval"] = None
    if operations := verification_operations(permissions):
        queues["follow_up"] = operations
    for name, allowed in queues.items():
        count = db.execute(
            """SELECT count(*) AS n FROM companion_service.purchase_current
               WHERE status=ANY(%s::text[])
                 AND (%s::text[] IS NULL OR intent->>'operation'=ANY(%s::text[]))""",
            (QUEUES[name], allowed, allowed),
        ).fetchone()["n"]
        if count:
            yield ActionCount(queue=name, count=count)


def lookup_workspace(store, actor, context, request):
    query = parse_body(request.body, WorkspaceLookup)
    with store.transaction() as db:
        store.authorized_state(db, actor)
        permissions = current_permissions(db, actor)
        result = WorkspaceResult(
            contract="companion-v1",
            context=context,
            matches=tuple(_business_refs(db, query.identifier)) if query.identifier and permissions.purchasing else (),
            attention=() if query.identifier else tuple(_attention(db, permissions)),
        )
    return 200, result.model_dump(mode="json")
