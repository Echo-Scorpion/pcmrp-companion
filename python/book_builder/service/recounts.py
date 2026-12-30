"""Employee recount cases compared to a published Inventory generation without posting stock."""

from decimal import Decimal
from uuid import UUID

from psycopg.types.json import Jsonb

from book_builder.bridge_assertions import Rejected

from .api_contract import ContextChanged, parse_body
from .count_position import decimal_text, receipt_changes
from .inventory import PartQuery
from .recount_schema import verify_recounts
from .recount_values import (
    CaptureMovement,
    CountCase,
    CountObservation,
    CountReviewQuery,
    CountReviews,
    ReceiptComparison,
    RecountCommand,
    RecountResult,
)
from .store import Forbidden, ServiceStore, StoreConflict, authorize
from .users import authorize_permission


def _same_basis(row, query):
    return row["generation_id"] == query.generation_id and str(row["policy_revision"]) == query.policy_revision


def _current(state, query):
    return state["active_generation"] == query.generation_id and str(state["policy_revision"]) == query.policy_revision


def _conflict(reason):
    return 409, {"error": reason}


def _result(context, identity, command, case_id):
    return 200, RecountResult(
        contract="companion-v1",
        context=context,
        case_id=str(case_id),
        command_id=str(identity),
        status="requested" if command.operation == "request" else "observed",
    ).model_dump(mode="json")


def _replay(connection, context, identity, command):
    row = connection.execute(
        "SELECT request,coalesce(case_id,id) AS original FROM companion_service.inventory_recounts "
        "WHERE actor_sid=%s AND command_id=%s",
        (context.actor_sid, identity),
    ).fetchone()
    if row is None:
        return None
    if row["request"] != command.model_dump(mode="json"):
        return _conflict("changed_command")
    return _result(context, identity, command, row["original"])


def _record(connection, context, identity, command, position):
    balance = position["areas"].get(command.area)
    if balance is None:
        return _conflict("count_unavailable")
    pending = connection.execute(
        "SELECT r.id FROM companion_service.inventory_recounts r "
        "WHERE r.case_id IS NULL AND r.actor_sid=%s AND r.part_number=%s AND r.area=%s AND NOT EXISTS ("
        "SELECT 1 FROM companion_service.inventory_recounts o WHERE o.case_id=r.id)",
        (context.actor_sid, command.part_number, command.area),
    ).fetchone()
    original = None
    if command.operation == "request":
        if pending:
            return _conflict("count_already_open")
    else:
        if not pending or str(pending["id"]) != command.case_id:
            return _conflict("count_unavailable")
        if balance != command.expected_balance:
            return _conflict("stale_inventory")
        original = pending["id"]
    row = connection.execute(
        "INSERT INTO companion_service.inventory_recounts "
        "(actor_sid,command_id,request,generation_id,part_number,area,balance,position,case_id) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id",
        (
            context.actor_sid,
            identity,
            Jsonb(command.model_dump(mode="json")),
            command.generation_id,
            command.part_number,
            command.area,
            balance,
            Jsonb(position if original is None else {}),
            original,
        ),
    ).fetchone()
    return _result(context, identity, command, original or row["id"])


def _observation(row):
    if not row["observed"]:
        return None
    command = row["observed"]
    return CountObservation(
        recorded_at=row["observed_at"],
        generation_id=command["generation_id"],
        policy_revision=command["policy_revision"],
        balance=row["observed_balance"],
        quantity=command["quantity"],
        variance=decimal_text(Decimal(command["quantity"]) - Decimal(row["observed_balance"])),
    )


def _case(row, query, position, buying):
    changes, complete = receipt_changes(row["position"], position) if buying else ([], None)
    movements = row["movements"] or []
    return CountCase(
        case_id=str(row["id"]),
        requested_at=row["recorded_at"],
        mine=row["actor_sid"] == query.expected_context.actor_sid,
        area=row["area"],
        reason=row["request"]["reason"],
        generation_id=row["generation_id"],
        policy_revision=row["request"]["policy_revision"],
        opening_balance=row["balance"],
        current_balance=position["areas"].get(row["area"]),
        changed=not _same_basis(row["request"], query),
        movements=tuple(CaptureMovement(**{**m, "change": decimal_text(m["change"])}) for m in movements[:20]),
        more_movements=len(movements) > 20,
        receipts=tuple(ReceiptComparison(**change) for change in changes),
        receipts_complete=complete,
        observation=_observation(row),
    )


def _list(connection, actor, role, query, position):
    try:
        authorize_permission(connection, actor, "purchasing")
        buying = True
    except Forbidden:
        buying = False
    # Compare only observations published after this case. The source ledger
    # tracks Stores, area 2 and on-order here. It cannot identify the cause.
    rows = connection.execute(
        """
        WITH requests AS (
            SELECT r.*,o.request AS observed,o.balance AS observed_balance,o.recorded_at AS observed_at,
                   coalesce(o.id,r.id) AS activity
            FROM companion_service.inventory_recounts r
            LEFT JOIN companion_service.inventory_recounts o ON o.case_id=r.id
            WHERE r.case_id IS NULL AND r.part_number=%s AND (r.actor_sid=%s OR %s)
            ORDER BY (o.id IS NULL AND r.actor_sid=%s) DESC,activity DESC LIMIT 21
        )
        SELECT r.*,(SELECT jsonb_agg(to_jsonb(m) - 'cursor' ORDER BY m.cursor DESC,m.field) FROM (
            SELECT g.cursor,g.generation_id,g.captured_at,s.field,
                   (s.new_value::numeric - s.old_value::numeric)::text AS change
            FROM companion_service.source_observations s
            JOIN companion_service.source_generations g USING (generation_id)
            WHERE s.part_number=r.part_number AND g.cursor>opening.cursor
              AND s.field IN ('onhand','area2qty','onorder')
            ORDER BY g.cursor DESC,s.field LIMIT 21
        ) m) AS movements
        FROM requests r JOIN companion_service.source_generations opening USING (generation_id)
        ORDER BY (r.observed IS NULL AND r.actor_sid=%s) DESC,r.activity DESC
        """,
        (query.part_number, actor.sid, role == "Administrator", actor.sid, actor.sid),
    ).fetchall()
    return 200, CountReviews(
        contract="companion-v1",
        context=query.expected_context,
        part_number=query.part_number,
        generation_id=query.generation_id,
        policy_revision=query.policy_revision,
        areas=position["areas"],
        cases=tuple(_case(row, query, position, buying) for row in rows[:20]),
        more_cases=len(rows) > 20,
    ).model_dump(mode="json")


class Recounts:
    def __init__(self, database, *, source_instance, position):
        self.store = ServiceStore(database, source_instance=source_instance)
        self.position = position

    def execute(self, actor, context, request):
        write = request.path == "/inventory/recount"
        query = parse_body(request.body, RecountCommand if write else CountReviewQuery)
        if query.expected_context != context:
            raise ContextChanged
        identity = UUID(request.command_id) if write else None
        if write and not identity.int:
            raise Rejected("request_command")
        with self.store.transaction() as connection:
            state, _ = self.store.authorized_state(connection, actor)
            if not connection.execute(
                "SELECT to_regclass('companion_service.recount_schema') AS name"
            ).fetchone()["name"]:
                raise StoreConflict("Count reviews require the service schema upgrade")
            verify_recounts(connection)
            if write and (prior := _replay(connection, context, identity, query)):
                return prior
            if not _current(state, query):
                return _conflict("stale_inventory")

        # Do not hold a lease during a view read. Recheck the signed actor and
        # basis after it returns, under publication's own lock for all writes.
        page = self.position(actor, PartQuery(part_number=query.part_number))
        with self.store.transaction(write=write) as connection:
            state = self.store.state(connection, lock=write)
            role = authorize(connection, actor)
            if write and (prior := _replay(connection, context, identity, query)):
                return prior
            if not _current(state, query) or not _same_basis(page, query):
                return _conflict("stale_inventory")
            if write:
                return _record(connection, context, identity, query, page["result"])
            return _list(connection, actor, role, query, page["result"])
