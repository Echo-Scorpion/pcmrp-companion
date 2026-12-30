"""Bounded commit-ordered source/policy events for reconnecting service clients."""

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from .store import Actor, ServiceDatabase, ServiceStore


@dataclass(frozen=True)
class Event:
    cursor: int
    kind: Literal["source_published", "policy_changed"]
    generation_id: str | None
    policy_revision: int | None


@dataclass(frozen=True)
class EventBatch:
    cursor: int
    generation_id: str | None
    policy_revision: int | None
    events: tuple[Event, ...]
    resync: bool

    @property
    def next_cursor(self):
        """Resume after delivered events, not after a possibly newer head."""
        return self.events[-1].cursor if self.events else self.cursor


class ServiceEvents:
    def __init__(self, database: ServiceDatabase, *, source_instance: UUID):
        self._store = ServiceStore(database, source_instance=source_instance)

    def authorize(self, actor: Actor):
        """Recheck current grants before a retained event or heartbeat is sent."""
        with self._store.transaction() as connection:
            self._store.authorized_state(connection, actor)

    def read(self, actor: Actor, *, after: int | None) -> EventBatch:
        if after is not None and (type(after) is not int or not 0 <= after <= 0x7FFFFFFFFFFFFFFF):
            raise ValueError("Invalid event cursor")
        with self._store.transaction() as connection:
            state, _role = self._store.authorized_state(connection, actor)
            current = state["cursor"]
            events, resync = (), after is None or after > current
            if not resync and after < current:
                rows = connection.execute(
                    "SELECT cursor,kind,generation_id,policy_revision FROM companion_service.events "
                    "WHERE cursor>%s ORDER BY cursor LIMIT 128",
                    (after,),
                ).fetchall()
                cursors = [row["cursor"] for row in rows]
                resync = cursors != list(range(after + 1, after + 1 + len(rows))) or (
                    len(rows) < 128 and (cursors[-1] if cursors else after) != current
                )
                if not resync:
                    events = tuple(Event(**row) for row in rows)
            return EventBatch(current, state["active_generation"], state["policy_revision"], events, resync)
