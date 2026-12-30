"""Employee-authorized business reads. No agent can supply an actor, service destination or credential."""

from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
from time import monotonic
from uuid import UUID, uuid4

from psycopg.errors import LockNotAvailable, QueryCanceled
from pydantic import ValidationError

from book_builder.agent_protocol import MAX_SECONDS, ShopQuery
from book_builder.bridge_assertions import Actor, Rejected
from book_builder.production_catalog import PartNotFound
from pcmrp.production_planning import planning_as_of_date

from . import agent_shop
from .agent_access_records import read_records
from .agent_access_values import (
    AGENT_ROUTES,
    AgentAuditEntry,
    AgentConnect,
    AgentConnection,
    AgentRead,
    AgentReadResponse,
    AgentReceipt,
    AgentReview,
    AgentReviewQuery,
    AgentRevoke,
    AuditOperation,
    AuditOutcome,
)
from .api_contract import ContextChanged, parse_body
from .lean_values import LeanConflict
from .store import Forbidden, StoreConflict
from .systems import require_system

MAX_CALLS = 30
PER_MINUTE = 10
READ_SECONDS = 6
_ROUTES = {route: model for route, _, model, _ in AGENT_ROUTES}


class _Refusal(Exception):
    def __init__(self, outcome: AuditOutcome, status: int, reason: str):
        super().__init__(reason)
        self.outcome, self.status, self.reason = outcome, status, reason


def _changed():
    return _Refusal("changed", 409, "agent_changed")


@dataclass
class _Event:
    actor: Actor
    operation: AuditOperation = "invalid"
    connection_id: UUID | None = None
    request_id: UUID | None = None

    def record(self, connection, outcome: AuditOutcome, generation=None):
        # Neither rejected payloads nor successful answers belong in this history.
        connection.execute(
            "INSERT INTO companion_service.agent_access_audit "
            "(event_id,actor_sid,assertion_id,connection_id,request_id,operation,outcome,generation_id) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
            (
                uuid4(),
                self.actor.sid,
                self.actor.assertion_id,
                self.connection_id,
                self.request_id,
                self.operation,
                outcome,
                generation,
            ),
        )


@contextmanager
def _checked(store, event):
    """Commit refusals before reporting them. Never hold the state lock while reading Inventory."""
    refused = None
    with store.transaction(write=True) as connection:
        connection.execute("SET LOCAL lock_timeout='1500ms'")
        state = store.state(connection, lock=True)
        try:
            require_system(connection, event.actor, "agent-api")
            yield connection, state
        except (Forbidden, Rejected, ContextChanged, _Refusal) as error:
            refused = error
            if isinstance(error, _Refusal):
                outcome = error.outcome
            elif isinstance(error, Rejected):
                outcome = "invalid"
            else:
                outcome = "denied"
            event.record(connection, outcome)
    if refused is not None:
        raise refused


def _versions(connection, actor):
    return connection.execute(
        "SELECT p.access_revision, (SELECT max(revision) FROM companion_service.system_changes "
        "WHERE system_id='agent-api') AS system_revision, "
        "COALESCE((SELECT max(revision) FROM companion_service.agent_connections WHERE employee_sid=p.sid),0) "
        "AS revision FROM companion_service.principals p WHERE p.sid=%s",
        (actor.sid,),
    ).fetchone()


def _session_tag(actor):
    # Bind a managed employee to this sign-in without retaining the session identifier.
    return sha256(actor.session_digest.encode("ascii")).hexdigest() if actor.session_digest else None


def _require_current(connection, event):
    actor = event.actor
    row = connection.execute(
        "SELECT a.*, a.expires_at>clock_timestamp() AND (a.session_tag IS NOT NULL OR NOT EXISTS "
        "(SELECT 1 FROM companion_service.identity_policies i WHERE i.mode='required_mfa' "
        "AND i.recorded_at>=a.recorded_at)) AND "
        + agent_shop.LIVE_SCOPES
        + " AS live FROM companion_service.agent_connections a "
        "WHERE employee_sid=%s ORDER BY revision DESC LIMIT 1",
        (actor.sid,),
    ).fetchone()
    if (
        not row
        or row["action"] != "connect"
        or row["connection_id"] != event.connection_id
        or not row["live"]
        or row["session_tag"] != _session_tag(actor)
        or (event.operation != "connect" and event.operation not in row["scopes"])
    ):
        raise Forbidden("Connection unavailable")
    current = _versions(connection, actor)
    if any(current[field] != row[field] for field in ("access_revision", "system_revision")):
        raise Forbidden("Connection access changed")
    return row


def _review(connection, event, context, query):
    actor = event.actor
    team = query.team
    if team:
        require_system(connection, actor, "agent-api", supervise=True)
    versions = _versions(connection, actor)
    # An immutable boundary avoids skipping a person when earlier approvals
    # expire or are revoked between pages. A new rollout invalidates that boundary.
    after = UUID(query.after_connection_id) if query.after_connection_id else None
    expiry = None
    if after is not None:
        marker = connection.execute(
            "SELECT expires_at FROM companion_service.agent_connections "
            "WHERE connection_id=%s AND action='connect' AND system_revision=%s",
            (after, versions["system_revision"]),
        ).fetchone()
        if not marker:
            raise _changed()
        expiry = marker["expires_at"]
    rows = connection.execute(
        "SELECT a.connection_id, a.scopes, a.expires_at, COALESCE(p.account_name,p.sid) AS employee "
        "FROM companion_service.agent_connections a JOIN companion_service.principals p ON p.sid=a.employee_sid "
        "WHERE (%s OR a.employee_sid=%s) AND a.action='connect' AND a.expires_at>clock_timestamp() "
        "AND p.enabled AND a.access_revision=p.access_revision AND a.system_revision=%s "
        "AND " + agent_shop.LIVE_SCOPES + " "
        "AND NOT EXISTS (SELECT FROM companion_service.agent_connections n WHERE n.employee_sid=a.employee_sid "
        "AND n.revision>a.revision) AND ((a.session_tag IS NULL AND "
        "NOT EXISTS (SELECT 1 FROM companion_service.identity_policies i WHERE i.mode='required_mfa' "
        "AND i.recorded_at>=a.recorded_at)) "
        "OR EXISTS (SELECT FROM companion_service.live_sessions s WHERE s.sid=a.employee_sid "
        "AND encode(sha256(convert_to(s.digest,'UTF8')),'hex')=a.session_tag)) "
        "AND (%s::uuid IS NULL OR (a.expires_at,a.connection_id)<(%s::timestamptz,%s::uuid)) "
        "ORDER BY a.expires_at DESC,a.connection_id DESC LIMIT 21",
        (team, actor.sid, versions["system_revision"], after, expiry, after),
    ).fetchall()
    history = connection.execute(
        "SELECT a.event_id, a.operation, a.outcome, a.recorded_at, a.generation_id, "
        "COALESCE(p.account_name,a.actor_sid) AS employee FROM companion_service.agent_access_audit a "
        "LEFT JOIN companion_service.principals p ON p.sid=a.actor_sid "
        "WHERE (%s OR a.actor_sid=%s) AND a.outcome<>'started' "
        "ORDER BY a.recorded_at DESC,a.event_id LIMIT 20",
        (team, actor.sid),
    ).fetchall()
    if team:
        event.record(connection, "released")
    return AgentReview(
        context=context,
        revision=str(versions["revision"]),
        access_revision=str(versions["access_revision"]),
        system_revision=str(versions["system_revision"]),
        connections=tuple(
            AgentConnection(
                connection_id=str(row["connection_id"]),
                employee=row["employee"],
                scopes=tuple(row["scopes"]),
                expires_at=row["expires_at"].isoformat(),
            )
            for row in rows[:20]
        ),
        more_connections=len(rows) > 20,
        recent=tuple(
            AgentAuditEntry(
                event_id=str(row["event_id"]),
                employee=row["employee"],
                operation=row["operation"],
                outcome=row["outcome"],
                occurred_at=row["recorded_at"].isoformat(),
                generation_id=row["generation_id"],
            )
            for row in history
        ),
    )


def _previous(connection, actor, command_id):
    return connection.execute(
        "SELECT * FROM companion_service.agent_connections WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, command_id),
    ).fetchone()


def _connect(connection, event, command_id, change):
    actor = event.actor
    versions = _versions(connection, actor)
    scopes = sorted(change.scopes)
    agent_shop.require_scopes(connection, actor, scopes)
    if versions["system_revision"] != int(change.expected_system_revision) or versions["access_revision"] != int(
        change.expected_access_revision
    ):
        raise _changed()
    revision = int(change.expected_revision) + 1
    previous = _previous(connection, actor, command_id)
    if previous:
        if previous["action"] != "connect" or previous["revision"] != revision or previous["scopes"] != scopes:
            raise _changed()
        event.connection_id = previous["connection_id"]
        return _require_current(connection, event)
    if revision != versions["revision"] + 1:
        raise _changed()
    event.connection_id = uuid4()
    return connection.execute(
        "INSERT INTO companion_service.agent_connections "
        "(employee_sid,revision,connection_id,actor_sid,command_id,action,scopes,system_revision,access_revision,"
        "session_tag,expires_at) VALUES (%s,%s,%s,%s,%s,'connect',%s,%s,%s,%s,"
        "statement_timestamp()+make_interval(secs=>%s)) RETURNING *",
        (
            actor.sid,
            revision,
            event.connection_id,
            actor.sid,
            command_id,
            scopes,
            versions["system_revision"],
            versions["access_revision"],
            _session_tag(actor),
            MAX_SECONDS,
        ),
    ).fetchone()


def _revoke(connection, event, command_id):
    actor = event.actor
    grant = connection.execute(
        "SELECT * FROM companion_service.agent_connections WHERE connection_id=%s AND action='connect'",
        (event.connection_id,),
    ).fetchone()
    if not grant:
        raise Forbidden("Connection unavailable")
    if grant["employee_sid"] != actor.sid:
        require_system(connection, actor, "agent-api", supervise=True)
    previous = _previous(connection, actor, command_id)
    if previous:
        if previous["action"] != "revoke" or previous["connection_id"] != event.connection_id:
            raise _changed()
        return previous
    # Compare the immutable target, even for a supervisor. An old Stop cannot end a newer connection.
    if (
        connection.execute(
            "SELECT FROM companion_service.agent_connections WHERE employee_sid=%s AND revision>%s LIMIT 1",
            (grant["employee_sid"], grant["revision"]),
        ).fetchone()
        is not None
    ):
        raise _changed()
    return connection.execute(
        "INSERT INTO companion_service.agent_connections "
        "(employee_sid,revision,connection_id,actor_sid,command_id,action,scopes,system_revision,access_revision) "
        "VALUES (%s,%s,%s,%s,%s,'revoke','{}',%s,%s) RETURNING *",
        (
            grant["employee_sid"],
            grant["revision"] + 1,
            event.connection_id,
            actor.sid,
            command_id,
            grant["system_revision"],
            grant["access_revision"],
        ),
    ).fetchone()


def _reserve(connection, event):
    _require_current(connection, event)
    usage = connection.execute(
        "SELECT EXISTS (SELECT FROM companion_service.agent_access_audit "
        "WHERE actor_sid=%s AND request_id=%s AND outcome='started') AS repeated, "
        "(SELECT count(*) FROM companion_service.agent_access_audit "
        "WHERE connection_id=%s AND outcome='started') AS total, "
        "(SELECT count(*) FROM companion_service.agent_access_audit WHERE actor_sid=%s AND outcome='started' "
        "AND recorded_at>statement_timestamp()-interval '1 minute') AS recent",
        (event.actor.sid, event.request_id, event.connection_id, event.actor.sid),
    ).fetchone()
    if usage["repeated"]:
        raise _Refusal("replayed", 409, "agent_replay")
    if usage["recent"] >= PER_MINUTE or usage["total"] >= MAX_CALLS:
        raise _Refusal("limited", 503, "capacity")
    event.record(connection, "started")


def _selection(state):
    return state["active_generation"], state["policy_revision"], planning_as_of_date()


def _shop_read(store, event, context, query, deadline):
    # These bounded projections use only local SQL. Serialize against current
    # permissions, releases, holds and revocation, including a final expiry check.
    with _checked(store, event) as (connection, _):
        _require_current(connection, event)
        try:
            # A cancelled query must roll back to a savepoint so the refusal
            # can still be recorded in the surrounding service transaction.
            with connection.transaction():
                connection.execute("SET LOCAL statement_timeout='1500ms'")
                answer = agent_shop.read(connection, event.actor, context, query, deadline)
                _require_current(connection, event)
        except LeanConflict:
            raise _Refusal("not_found", 404, "not_found") from None
        except (StoreConflict, ValidationError, QueryCanceled, LockNotAvailable):
            raise _Refusal("unavailable", 503, "unavailable") from None
        if monotonic() >= deadline:
            raise _Refusal("unavailable", 503, "unavailable")
        response = AgentReadResponse(context=context, request_id=str(event.request_id), answer=answer)
        event.record(connection, "released")
    return response


def _read(store, inventory, event, context, query, selected, deadline):
    try:
        answer = read_records(inventory, event.actor, query)
    except Exception as error:
        # Recheck current authority even on a miss. Never echo source or exception details.
        with _checked(store, event) as (connection, state):
            _require_current(connection, event)
            if _selection(state) != selected:
                raise _changed() from None
            event.record(connection, "not_found" if isinstance(error, PartNotFound) else "unavailable")
        if isinstance(error, PartNotFound | Forbidden | StoreConflict):
            raise
        raise StoreConflict("Agent read unavailable") from None
    with _checked(store, event) as (connection, state):
        _require_current(connection, event)
        source = answer.source
        observed = source.generation_id, int(source.policy_revision), source.business_date.isoformat()
        if observed != selected or _selection(state) != selected:
            raise _changed()
        if monotonic() >= deadline:
            raise _Refusal("unavailable", 503, "unavailable")
        response = AgentReadResponse(context=context, request_id=str(event.request_id), answer=answer)
        event.record(connection, "released", source.generation_id)
    return response


def _parse(store, event, request):
    # Classify even a denied operation without ever recording free-form input.
    try:
        if len(request.body) > 4096:
            raise Rejected("request_body")
        body = parse_body(request.body, _ROUTES[request.path])
    except Rejected:
        with _checked(store, event):
            raise
    if isinstance(body, AgentRead):
        event.operation = body.query.tool
        event.connection_id = UUID(body.connection_id)
        event.request_id = UUID(body.request_id)
    elif isinstance(body, AgentRevoke):
        event.operation = "revoke"
        event.connection_id = UUID(body.connection_id)
    else:
        event.operation = "connect" if isinstance(body, AgentConnect) else "review"
    return body


def _execute(store, inventory, event, context, request):
    deadline = monotonic() + READ_SECONDS
    body = _parse(store, event, request)
    with _checked(store, event) as (connection, state):
        if body.expected_context != context:
            raise ContextChanged
        if isinstance(body, AgentReviewQuery):
            return _review(connection, event, context, body)
        if isinstance(body, AgentRead):
            _reserve(connection, event)
            selected = None if isinstance(body.query, ShopQuery) else _selection(state)
            expected = getattr(body.query, "generation_id", None)
            if expected is not None and expected != state["active_generation"]:
                raise _changed()
        else:
            command_id = UUID(request.command_id)
            if not command_id.int:
                raise Rejected("request_command")
            if isinstance(body, AgentConnect):
                row = _connect(connection, event, command_id, body)
            elif isinstance(body, AgentRevoke):
                row = _revoke(connection, event, command_id)
            else:
                raise Rejected("request_route")
            event.record(connection, "released")
            return AgentReceipt(
                context=context,
                connection_id=str(row["connection_id"]),
                revision=str(row["revision"]),
                expires_at=row["expires_at"].isoformat() if row["expires_at"] else None,
            )
    if isinstance(body.query, ShopQuery):
        return _shop_read(store, event, context, body.query, deadline)
    return _read(store, inventory, event, context, body.query, selected, deadline)


def execute_agent(store, inventory, actor, context, request):
    try:
        value = _execute(store, inventory, _Event(actor), context, request)
    except _Refusal as error:
        return error.status, {"error": error.reason}
    return 200, value.model_dump(mode="json")
