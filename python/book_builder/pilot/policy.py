"""Named policy operations; callers never coordinate their own transactions."""

import json
from dataclasses import asdict, dataclass
from datetime import datetime
from hashlib import sha256
from typing import Literal
from uuid import UUID

from psycopg.types.json import Jsonb

from book_builder.bridge_assertions import Actor, valid_sid

from .schema import RuntimeDatabase


@dataclass(frozen=True)
class ChangeDefault:
    command_id: UUID
    expected_revision: int
    days: int


@dataclass(frozen=True)
class Policy:
    classification: str
    days: int
    revision: int
    cursor: int


@dataclass(frozen=True)
class ChangeResult:
    status: Literal["applied", "stale_revision", "changed_command"]
    policy: Policy


@dataclass(frozen=True)
class Event:
    cursor: int
    revision: int
    days: int


@dataclass(frozen=True)
class EventBatch:
    policy: Policy
    events: tuple[Event, ...]
    resync: bool


@dataclass(frozen=True)
class AuditRecord:
    actor_sid: str
    command_id: UUID
    assertion_id: UUID
    role: str
    old_revision: int
    new_revision: int
    old_days: int
    new_days: int
    outcome: str
    at: datetime


class Forbidden(PermissionError):
    """No current server grant for this operation."""


class InvalidRequest(ValueError):
    """Typed pilot input is invalid; values are never silently coerced."""


def _validate_actor(actor: Actor):
    if not isinstance(actor, Actor) or not valid_sid(actor.sid) or not isinstance(actor.assertion_id, UUID):
        raise InvalidRequest("Invalid admitted actor")


def _authorize(connection, actor: Actor, *, write: bool = False) -> str:
    row = connection.execute("SELECT role, enabled FROM pilot.principals WHERE sid = %s", (actor.sid,)).fetchone()
    if not row or not row["enabled"] or (write and row["role"] != "Administrator"):
        raise Forbidden("Current actor is not authorized")
    return row["role"]


def _policy(row) -> Policy:
    return Policy("PILOT_FAB", row["days"], row["revision"], row["cursor"])


class PolicyService:
    def __init__(self, database: RuntimeDatabase):
        self._database = database

    @property
    def instance_id(self) -> UUID:
        return self._database.instance_id

    def read(self, actor: Actor, *, revision: int | None = None) -> Policy:
        _validate_actor(actor)
        if revision is not None and (type(revision) is not int or not 1 <= revision <= 0x7FFFFFFFFFFFFFFF):
            raise InvalidRequest("Invalid policy revision")
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            _authorize(connection, actor)
            row = (
                connection.execute("SELECT * FROM pilot.state WHERE singleton").fetchone()
                if revision is None
                else connection.execute("SELECT * FROM pilot.versions WHERE revision = %s", (revision,)).fetchone()
            )
            if not row:
                raise InvalidRequest("Unknown policy revision")
            return _policy(row)

    def events(self, actor: Actor, *, after: int | None) -> EventBatch:
        _validate_actor(actor)
        if after is not None and (type(after) is not int or not 0 <= after <= 0x7FFFFFFFFFFFFFFF):
            raise InvalidRequest("Invalid event cursor")
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            _authorize(connection, actor)
            current = _policy(connection.execute("SELECT * FROM pilot.state WHERE singleton").fetchone())
            if after is None or after < 0 or after > current.cursor:
                return EventBatch(current, (), True)
            rows = connection.execute(
                "SELECT e.cursor, e.revision, v.days FROM pilot.events e JOIN pilot.versions v USING (revision) "
                "WHERE e.cursor > %s ORDER BY e.cursor LIMIT 128",
                (after,),
            ).fetchall()
            cursors = [row["cursor"] for row in rows]
            if cursors != list(range(after + 1, after + 1 + len(rows))) or (
                len(rows) < 128 and (cursors[-1] if cursors else after) != current.cursor
            ):
                return EventBatch(current, (), True)
            return EventBatch(current, tuple(Event(**row) for row in rows), False)

    def audit(self, actor: Actor) -> tuple[AuditRecord, ...]:
        _validate_actor(actor)
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            _authorize(connection, actor, write=True)
            return tuple(
                AuditRecord(**row)
                for row in connection.execute(
                    "SELECT * FROM pilot.audit ORDER BY at DESC, command_id LIMIT 128"
                ).fetchall()
            )

    def change(self, actor: Actor, change: ChangeDefault) -> ChangeResult:
        _validate_actor(actor)
        if (
            not isinstance(change, ChangeDefault)
            or not isinstance(change.command_id, UUID)
            or type(change.expected_revision) is not int
            or not 1 <= change.expected_revision <= 0x7FFFFFFFFFFFFFFF
            or type(change.days) is not int
            or not 0 <= change.days <= 3650
        ):
            raise InvalidRequest("Pilot default requires a command UUID, positive revision and 0 to 3650 integer days")
        fingerprint = sha256(
            json.dumps(
                ["change_default", "PILOT_FAB", change.expected_revision, change.days], separators=(",", ":")
            ).encode()
        ).hexdigest()
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            current = connection.execute("SELECT * FROM pilot.state WHERE singleton FOR UPDATE").fetchone()
            role = _authorize(connection, actor, write=True)
            command = connection.execute(
                "SELECT fingerprint, outcome FROM pilot.commands "
                "WHERE actor_sid = %s AND operation = 'change_default' AND command_id = %s",
                (actor.sid, change.command_id),
            ).fetchone()
            if command:
                if command["fingerprint"] != fingerprint:
                    return ChangeResult("changed_command", _policy(current))
                outcome = command["outcome"]
                return ChangeResult(outcome["status"], Policy(**outcome["policy"]))
            if current["revision"] != change.expected_revision:
                result = ChangeResult("stale_revision", _policy(current))
            else:
                row = connection.execute(
                    "UPDATE pilot.state SET days = %s, revision = revision + 1, cursor = cursor + 1 "
                    "WHERE singleton AND revision = %s RETURNING *",
                    (change.days, change.expected_revision),
                ).fetchone()
                result = ChangeResult("applied", _policy(row))
                connection.execute(
                    "INSERT INTO pilot.versions VALUES (%s, %s, %s)", (row["revision"], row["days"], row["cursor"])
                )
                connection.execute(
                    "INSERT INTO pilot.events VALUES (%s, %s, 'classification_default_changed')",
                    (row["cursor"], row["revision"]),
                )
            connection.execute(
                "INSERT INTO pilot.audit (actor_sid, command_id, assertion_id, role, old_revision, new_revision, "
                "old_days, new_days, outcome) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (
                    actor.sid,
                    change.command_id,
                    actor.assertion_id,
                    role,
                    current["revision"],
                    result.policy.revision,
                    current["days"],
                    result.policy.days,
                    result.status,
                ),
            )
            connection.execute(
                "INSERT INTO pilot.commands VALUES (%s, 'change_default', %s, %s, %s)",
                (actor.sid, change.command_id, fingerprint, Jsonb(asdict(result))),
            )
            return result
