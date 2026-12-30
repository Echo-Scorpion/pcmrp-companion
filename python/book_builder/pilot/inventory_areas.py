"""Inventory Areas for an explicitly enrolled synthetic pilot only."""

from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from psycopg.types.json import Jsonb
from pydantic import Field, ValidationError, field_validator, model_validator

from .api_contract import ContextChanged, Model, Revision, ServiceContext
from .area_movements import PART, Area, AreaBalances, MovementConflict, Position, Quantity, opening_balances, quantity
from .policy import Actor, Forbidden, InvalidRequest
from .schema import InstanceMismatch, RuntimeDatabase, area_digest, migration_digest

Role = Literal["Operator", "Administrator"]
Status = Literal[
    "transferred",
    "counted",
    "matched",
    "adjusted",
    "dismissed",
    "stale_revision",
    "insufficient_stock",
    "area_limit",
    "count_pending",
    "count_conflict",
    "unknown_count",
]
APPLIED = {"transferred", "counted", "matched", "adjusted", "dismissed"}
PAGE_SIZE = 2  # Two complete before/after records, even with fully escaped reasons, fit the 8 KiB pilot envelope.


class ReasonedOperation(Model):
    reason: Annotated[str, Field(min_length=1, max_length=96)]

    @field_validator("reason")
    @classmethod
    def meaningful(cls, value):
        if not value.isprintable() or value.strip() != value or not value:
            raise ValueError("A reason is required")
        return value


class Transfer(ReasonedOperation):
    action: Literal["transfer"]
    source: Area
    destination: Area
    quantity: Quantity

    @model_validator(mode="after")
    def valid_transfer(self):
        if self.source == self.destination or not Decimal(self.quantity):
            raise ValueError("Transfer a positive quantity between different Inventory Areas")
        return self


class RecordCount(ReasonedOperation):
    action: Literal["count"]
    area: Area
    quantity: Quantity


class ReviewCount(ReasonedOperation):
    action: Literal["approve", "dismiss"]
    count_id: Annotated[str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]


class PendingCount(Model):
    count_id: str
    revision: Revision
    actor_sid: str
    at: str
    area: Area
    reason: str
    expected: Quantity
    counted: Quantity
    variance: str
    proposed: Position


Operation = Annotated[Transfer | RecordCount | ReviewCount, Field(discriminator="action")]


class AreaIntent(Model):
    expected_revision: Revision
    part_number: Literal["PILOT-STOCK-1"]
    operation: Operation

    @field_validator("expected_revision")
    @classmethod
    def revision_range(cls, value):
        if int(value) > 0x7FFFFFFFFFFFFFFF:
            raise ValueError("Revision exceeds supported range")
        return value


class AreaCommand(AreaIntent):
    expected_context: ServiceContext

    @field_validator("operation")
    @classmethod
    def require_review_target(cls, operation):
        # Validate new commands separately from AreaEntry. Earlier journals
        # may contain nil targets on unknown_count or stale_revision declines.
        if isinstance(operation, ReviewCount) and not UUID(operation.count_id).int:
            raise ValueError("A nonzero count identity is required")
        return operation


class AreaEntry(AreaIntent):
    command_id: str
    assertion_id: str
    actor_sid: str
    role: Role
    at: str
    revision: Revision
    status: Status
    before: Position
    after: Position

    @field_validator("command_id", "assertion_id")
    @classmethod
    def canonical_identity(cls, value):
        identity = UUID(value)
        if not identity.int or str(identity) != value:
            raise ValueError("Invalid Inventory Area audit identity")
        return value

    @field_validator("at")
    @classmethod
    def canonical_timestamp(cls, value):
        # The journal writer uses datetime.now(UTC).isoformat(). Reject
        # ambiguous local times and alternate encodings during full replay.
        instant = datetime.fromisoformat(value)
        if instant.tzinfo != UTC or instant.isoformat() != value:
            raise ValueError("Invalid Inventory Area audit time")
        return value


class AreaView(Model):
    contract: Literal["pilot-v2"]
    context: ServiceContext
    role: Role
    part_number: Literal["PILOT-STOCK-1"]
    revision: Revision
    position: Position
    entries_checked: str
    history: Annotated[list[AreaEntry], Field(max_length=PAGE_SIZE)]
    next_before: Revision | None
    count: PendingCount | None


class AreaOutcome(Model):
    contract: Literal["pilot-v2"]
    context: ServiceContext
    status: Status | Literal["changed_command"]
    entry: AreaEntry | None


@dataclass(frozen=True)
class _State:
    revision: str
    position: Position
    count: PendingCount | None


def _apply(current: _State, command: AreaIntent, actor_sid: str, command_id: str, at: str):
    before, pending = current.position, current.count
    operation = command.operation
    if command.expected_revision != current.revision:
        return "stale_revision", before, pending
    balances = AreaBalances.from_position(before)
    if isinstance(operation, Transfer):
        units = Decimal(operation.quantity)
        try:
            moved = balances.move({operation.source: -units, operation.destination: units})
        except MovementConflict as conflict:
            return str(conflict), before, pending
        return "transferred", moved.position(), pending
    if isinstance(operation, RecordCount):
        if pending:
            return "count_pending", before, pending
        expected = balances.by_slot()[operation.area]
        difference = Decimal(operation.quantity) - expected
        if not difference:
            return "matched", before, None
        return (
            "counted",
            before,
            PendingCount(
                count_id=command_id,
                revision=str(int(current.revision) + 1),
                actor_sid=actor_sid,
                at=at,
                area=operation.area,
                reason=operation.reason,
                expected=quantity(expected),
                counted=operation.quantity,
                variance=quantity(difference),
                proposed=balances.move({operation.area: difference}).position(),
            ),
        )
    if not pending or operation.count_id != pending.count_id:
        return "unknown_count", before, pending
    if actor_sid == pending.actor_sid:
        raise Forbidden("Count approval requires another person")
    if operation.action == "dismiss":
        return "dismissed", before, None
    if pending.revision != current.revision:
        return "count_conflict", before, pending
    # Apply only the saved proposal. No new area, quantity or expected
    # balance may be supplied at approval.
    moved = balances.move({pending.area: Decimal(pending.variance)}).position()
    if moved != pending.proposed:
        raise InstanceMismatch("Count result differs from its reviewed proposal")
    return "adjusted", moved, None


def _advance(current, intent, actor_sid, command_id, at):
    status, after, pending = _apply(current, intent, actor_sid, command_id, at)
    revision = str(int(current.revision) + 1) if status in APPLIED else current.revision
    return status, _State(revision, after, pending)


def _enrollment(connection, actor):
    instance = connection.execute(
        "SELECT migration_sha256 FROM pilot.instance WHERE singleton AND synthetic"
    ).fetchone()
    if instance and instance["migration_sha256"] == migration_digest():
        raise KeyError("Inventory Areas are not enrolled")
    if not instance or instance["migration_sha256"] != area_digest():
        raise InstanceMismatch("Inventory Areas require an enrolled synthetic trial")
    row = connection.execute(
        "SELECT t.*, p.role, p.enabled FROM pilot.area_trial t "
        "LEFT JOIN pilot.principals p ON p.sid = %s WHERE t.singleton",
        (actor.sid,),
    ).fetchone()
    if not row or row["fixture"] != "PILOT-STOCK-1/v1":
        raise InstanceMismatch("Synthetic Inventory Area enrollment differs")
    if row["enabled"] and (
        (actor.sid == row["stockroom_sid"] and row["role"] == "Operator")
        or (actor.sid == row["administrator_sid"] and row["role"] == "Administrator")
    ):
        return row
    raise Forbidden("Inventory Area access is not authorized")


def _role_for(operation):
    return "Administrator" if isinstance(operation, ReviewCount) else "Operator"


def _reconcile(connection, trial, before=None):
    """Rebuild this one-part pilot from its fixed opening and immutable intents.

    A torn restore or changed retained outcome must stop reads and writes. No
    second balance table is maintained, and only a bounded page goes on wire.
    """
    state = _State("1", opening_balances().position(), None)
    history = deque(maxlen=PAGE_SIZE)
    checked = 0
    with connection.cursor(name="area_reconciliation") as cursor:
        cursor.itersize = 64
        cursor.execute("SELECT ordinal, entry, pending_count FROM pilot.area_journal ORDER BY ordinal")
        for row in cursor:
            checked += 1
            try:
                entry = AreaEntry.model_validate(row["entry"])
            except ValidationError as error:
                raise InstanceMismatch("Invalid Inventory Area entry") from error
            expected_actor = trial["administrator_sid"] if entry.role == "Administrator" else trial["stockroom_sid"]
            if (
                checked != row["ordinal"]
                or entry.role != _role_for(entry.operation)
                or entry.actor_sid != expected_actor
            ):
                raise InstanceMismatch("Inventory Area sequence or authorization differs")
            status, result = _advance(state, entry, entry.actor_sid, entry.command_id, entry.at)
            if (
                status != entry.status
                or entry.before != state.position
                or entry.after != result.position
                or entry.revision != result.revision
                or row["pending_count"] != (result.count.model_dump() if result.count else None)
            ):
                raise InstanceMismatch("Inventory Area movement does not reconcile")
            state = result
            if before is None or checked < before:
                history.appendleft(entry)
    if trial["last_entry"] != checked:
        raise InstanceMismatch("Inventory Area journal differs from its last committed entry")
    return state, list(history)


def _connect(database):
    if not isinstance(database, RuntimeDatabase):
        raise InstanceMismatch("Inventory Areas require a synthetic pilot database")
    return database.connect()


def read_areas(database: RuntimeDatabase, actor: Actor, *, before: int | None = None) -> AreaView:
    with _connect(database) as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        trial = _enrollment(connection, actor)
        if before is not None and not 1 < before <= trial["last_entry"]:
            raise KeyError("Unknown history page")
        state, history = _reconcile(connection, trial, before)
        first = (before or (trial["last_entry"] + 1)) - len(history)
        return AreaView(
            contract="pilot-v2",
            context=ServiceContext(instance_id=str(database.instance_id), actor_sid=actor.sid),
            role=trial["role"],
            part_number=PART,
            revision=state.revision,
            position=state.position,
            entries_checked=str(trial["last_entry"]),
            history=history,
            next_before=str(first) if first > 1 else None,
            count=state.count,
        )


def _outcome(context, entry):
    outcome = AreaOutcome(
        contract="pilot-v2", context=context, status=entry.status if entry else "changed_command", entry=entry
    )
    return (200 if outcome.status in APPLIED else 409), outcome.model_dump()


def post_command(database: RuntimeDatabase, actor: Actor, command_id: UUID, command: AreaCommand):
    if not command_id.int:
        raise InvalidRequest("A nonzero command identity is required")
    context = ServiceContext(instance_id=str(database.instance_id), actor_sid=actor.sid)
    if command.expected_context != context:
        raise ContextChanged
    with _connect(database) as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        connection.execute("SET LOCAL synchronous_commit=on")
        # Use the pilot's grant-change lock before authorizing, including on retry.
        if not connection.execute("SELECT singleton FROM pilot.state WHERE singleton FOR UPDATE").fetchone():
            raise InstanceMismatch("Pilot state is missing")
        trial = _enrollment(connection, actor)
        if trial["role"] != _role_for(command.operation):
            raise Forbidden("The current role cannot perform this Inventory Area operation")
        current, _ = _reconcile(connection, trial)
        saved = connection.execute("SELECT entry FROM pilot.area_journal WHERE command_id=%s", (command_id,)).fetchone()
        if saved:
            entry = AreaEntry.model_validate(saved["entry"])
            if (
                entry.actor_sid != actor.sid
                or entry.operation != command.operation
                or entry.expected_revision != command.expected_revision
            ):
                return _outcome(context, None)
            return _outcome(context, entry)
        at = datetime.now(UTC).isoformat()
        status, result = _advance(current, command, actor.sid, str(command_id), at)
        entry = AreaEntry(
            command_id=str(command_id),
            assertion_id=str(actor.assertion_id),
            actor_sid=actor.sid,
            role=trial["role"],
            at=at,
            part_number=PART,
            expected_revision=command.expected_revision,
            revision=result.revision,
            status=status,
            operation=command.operation,
            before=current.position,
            after=result.position,
        )
        connection.execute(
            "INSERT INTO pilot.area_journal VALUES (%s, %s, %s, %s)",
            (
                trial["last_entry"] + 1,
                command_id,
                Jsonb(entry.model_dump()),
                Jsonb(result.count.model_dump()) if result.count else None,
            ),
        )
        connection.execute("UPDATE pilot.area_trial SET last_entry=last_entry+1 WHERE singleton")
        return _outcome(context, entry)
