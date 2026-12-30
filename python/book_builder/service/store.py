"""One enrolled service transaction boundary, shared by source and policy writes.

Installation owns schema, grants, identities and bounded connection leases.
These owners neither initialize a database nor accept a client-selected target.
"""

from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

import psycopg
from psycopg.pq import TransactionStatus

from book_builder.bridge_assertions import Actor, valid_sid


class ServiceDatabase(Protocol):
    instance_id: UUID

    def connect(self) -> AbstractContextManager[psycopg.Connection]: ...


class StoreConflict(ValueError):
    """Enrollment or transaction precondition differs; never adopt or repair."""


class Forbidden(PermissionError):
    """The admitted actor has no current server grant for the operation."""


@dataclass(frozen=True, kw_only=True)
class SignedWindows(Actor):
    """Raw Windows admission must still be permitted when a business operation begins."""

    policy_revision: int


def _grant(connection, actor: Actor, *, include_state=False):
    if not isinstance(actor, Actor) or not valid_sid(actor.sid) or not isinstance(actor.assertion_id, UUID):
        raise ValueError("Invalid admitted actor")
    # Keep the same principal and optional session check on every request.
    # Desktop-only databases need no reference to the employee session table.
    fields = "s.*,p.role,p.enabled" if include_state else "p.role,p.enabled"
    params = (actor.sid,)
    if actor.session_digest is not None:
        fields += (
            ",EXISTS (SELECT 1 FROM companion_service.live_sessions e "
            "WHERE e.sid=p.sid AND e.digest=%s) AS valid_session"
        )
        params = (actor.session_digest, actor.sid)
    elif isinstance(actor, SignedWindows):
        fields += (
            ",(SELECT revision=%s AND mode<>'required_mfa' FROM companion_service.identity_policies "
            "ORDER BY revision DESC LIMIT 1) AS valid_session"
        )
        params = (actor.policy_revision, actor.sid)
    source = (
        "companion_service.state s LEFT JOIN companion_service.principals p ON p.sid=%s WHERE s.singleton"
        if include_state
        else "companion_service.principals p WHERE p.sid=%s"
    )
    return connection.execute(f"SELECT {fields} FROM {source}", params).fetchone()


def _role(row, actor, *, write=False):
    if (actor.session_digest is not None or isinstance(actor, SignedWindows)) and (not row or not row["valid_session"]):
        raise Forbidden("Employee session expired")
    if not row or not row["enabled"] or (write and row["role"] != "Administrator"):
        raise Forbidden("Current actor is not authorized")
    return row["role"]


def authorize(connection, actor: Actor, *, write=False):
    return _role(_grant(connection, actor), actor, write=write)


class ServiceStore:
    def __init__(self, database: ServiceDatabase, *, source_instance: UUID):
        if not isinstance(source_instance, UUID) or not isinstance(database.instance_id, UUID):
            raise ValueError("Explicit service and source enrollment identities required")
        self.database = database
        self.source_instance = source_instance

    @contextmanager
    def transaction(self, *, write=False):
        with self.database.connect() as connection:
            if connection.info.transaction_status != TransactionStatus.IDLE:
                raise StoreConflict("Source operations require an idle database lease")
            with connection.transaction():
                if write:
                    connection.execute(
                        "SET TRANSACTION ISOLATION LEVEL READ COMMITTED; SET LOCAL synchronous_commit=on",
                        prepare=False,
                    )
                else:
                    connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                yield connection

    def state(self, connection, *, lock=False):
        state = connection.execute(
            "SELECT * FROM companion_service.state WHERE singleton" + (" FOR UPDATE" if lock else "")
        ).fetchone()
        return self._check_state(state)

    def authorized_state(self, connection, actor: Actor):
        """One statement for read-only operations. Writes still lock the state first."""
        row = self._check_state(_grant(connection, actor, include_state=True))
        return row, _role(row, actor)

    def _check_state(self, state):
        if (
            not state
            or state["instance_id"] != self.database.instance_id
            or state["source_instance_id"] != self.source_instance
        ):
            raise StoreConflict("Service/source enrollment does not match")
        return state
