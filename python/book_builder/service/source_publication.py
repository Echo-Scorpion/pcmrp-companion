"""Publish one verified generation, observation receipt and event atomically.

Internal refresh operation, not an HTTP/client command. The enrolled database
adapter owns connection identity/timeouts/privileges; the host owns protected
file lifetime. Neither enrollment nor schema creation happens here.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import Path
from uuid import UUID

from pcmrp.inventory_observations import QUANTITY_FIELDS, observed_quantity_changes
from pcmrp.source_generation import PreparedSourceGeneration

from .store import ServiceDatabase as PublicationDatabase
from .store import ServiceStore
from .store import StoreConflict as PublicationConflict


@dataclass(frozen=True)
class SourcePublication:
    generation: PreparedSourceGeneration
    prior_generation: str | None
    cursor: int
    observation_count: int


def _valid_id(value):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value) is not None


def _quantities(generation: PreparedSourceGeneration, *, sales=None):
    with generation.open_reader() as (reader, _supply):
        if sales is not None:
            sales.capture(reader)
        result = {}
        for row in reader.snapshot.conn.execute("SELECT partno, onhand, onorder, avail, area2qty FROM partmast"):
            values = {name: float(row[name] or 0) for name in QUANTITY_FIELDS}
            if not all(math.isfinite(value) for value in values.values()):
                raise PublicationConflict("Nonfinite source observation quantity")
            result[row["partno"]] = values
        return result


class SourcePublications:
    def __init__(self, database: PublicationDatabase, *, generations: Path, source_instance: UUID):
        self._store = ServiceStore(database, source_instance=source_instance)
        self._root = generations.resolve(strict=True)
        self._source_instance = source_instance

    def _publication(self, row):
        return SourcePublication(
            PreparedSourceGeneration(
                self._root / row["storage_key"].hex,
                row["generation_id"],
                row["snapshot_sha256"],
                row["receipt_sha256"],
                row["captured_at"],
            ),
            row["prior_generation"],
            row["cursor"],
            row["observation_count"],
        )

    def current(self) -> SourcePublication | None:
        with self._store.transaction() as connection:
            state = self._store.state(connection)
            if state["active_generation"] is None:
                return None
            row = connection.execute(
                "SELECT * FROM companion_service.source_generations WHERE generation_id=%s",
                (state["active_generation"],),
            ).fetchone()
            return self._publication(row)

    def retained(self, generation_id):
        if generation_id is None:
            return None
        if not _valid_id(generation_id):
            raise PublicationConflict("Invalid predecessor identity")
        with self._store.transaction() as connection:
            self._store.state(connection)
            row = connection.execute(
                "SELECT * FROM companion_service.source_generations WHERE generation_id=%s", (generation_id,)
            ).fetchone()
            if row is None:
                raise PublicationConflict("Retained predecessor is unavailable")
            return self._publication(row)

    def validate_prepared(self, generation: PreparedSourceGeneration) -> PreparedSourceGeneration:
        """Admit an enrolled descriptor before any calculation opens its files."""
        if not isinstance(generation, PreparedSourceGeneration):
            raise PublicationConflict("A prepared generation is required")
        try:
            storage_key = UUID(hex=generation.directory.name)
        except ValueError as exc:
            raise PublicationConflict("Generation storage identity is invalid") from exc
        if generation.directory.resolve(strict=True) != self._root / storage_key.hex:
            raise PublicationConflict("Generation is outside the enrolled store")
        generation = replace(generation, directory=self._root / storage_key.hex)
        metadata = generation.metadata()
        if metadata["receipt"]["instanceId"] != str(self._source_instance):
            raise PublicationConflict("Generation belongs to another source enrollment")
        return generation

    def publish(
        self,
        generation: PreparedSourceGeneration,
        *,
        expected_generation: str | None,
        expected_policy_revision: int | None = None,
    ) -> SourcePublication:
        """CAS the active pointer with its complete source-qualified history.

        Artifact verification and comparison precede the short commit lock.
        Failed commits expose none of the new state. After lost acknowledgement,
        exact retry returns the retained receipt, never repeats history or moves
        a later active pointer backwards. A competing refresh must be rebased
        explicitly against a verified predecessor; it is never auto-retried.
        A precomputed view may guard its policy basis too. That guard applies
        to a new publication, not to retrieval of an already committed receipt.
        """
        if expected_policy_revision is not None and (
            type(expected_policy_revision) is not int or not 1 <= expected_policy_revision <= 0x7FFFFFFFFFFFFFFF
        ):
            raise PublicationConflict("Invalid expected policy revision")
        generation = self.validate_prepared(generation)
        storage_key = UUID(hex=generation.directory.name)
        metadata = generation.metadata()
        previous = self.retained(expected_generation)
        if previous and datetime.fromisoformat(generation.captured_at) < datetime.fromisoformat(
            previous.generation.captured_at
        ):
            raise PublicationConflict("Capture is older than the retained predecessor")
        # First service publication establishes a baseline. It never turns a
        # legacy laptop/current snapshot into invented historical observations.
        from .sales_links import SalesRefresh

        sales = SalesRefresh(self._store) if previous else None
        changes = observed_quantity_changes(
            _quantities(previous.generation) if previous else {},
            _quantities(generation, sales=sales),
            generation.captured_at,
        )
        with self._store.transaction(write=True) as connection:
            state = self._store.state(connection, lock=True)
            retained = connection.execute(
                "SELECT * FROM companion_service.source_generations WHERE generation_id=%s", (generation.generation_id,)
            ).fetchone()
            if retained:
                replay = self._publication(retained)
                if replay.generation != generation or replay.prior_generation != expected_generation:
                    raise PublicationConflict("Publication identity already has another request")
                return replay
            if state["active_generation"] != expected_generation:
                raise PublicationConflict("Active generation changed")
            if expected_policy_revision is not None and state["policy_revision"] != expected_policy_revision:
                raise PublicationConflict("Active policy changed during refresh preparation")
            if connection.execute(
                "SELECT 1 FROM companion_service.source_generations WHERE capture_id=%s",
                (metadata["receipt"]["captureId"],),
            ).fetchone():
                raise PublicationConflict("Capture already belongs to another generation")
            cursor = state["cursor"] + 1
            connection.execute(
                "INSERT INTO companion_service.source_generations "
                "(generation_id, storage_key, capture_id, snapshot_sha256, receipt_sha256, captured_at, "
                "prior_generation, cursor, observation_count) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (
                    generation.generation_id,
                    storage_key,
                    metadata["receipt"]["captureId"],
                    generation.snapshot_sha256,
                    generation.receipt_sha256,
                    generation.captured_at,
                    expected_generation,
                    cursor,
                    len(changes),
                ),
            )
            if sales is not None:
                sales.record(connection, generation.generation_id)
            with connection.cursor() as writer:
                writer.executemany(
                    "INSERT INTO companion_service.source_observations "
                    "(generation_id,part_number,field,old_value,new_value,delta) VALUES (%s,%s,%s,%s,%s,%s)",
                    ((generation.generation_id, *row[:5]) for row in changes),
                )
            connection.execute(
                "INSERT INTO companion_service.events (cursor,kind,generation_id) VALUES (%s,'source_published',%s)",
                (cursor, generation.generation_id),
            )
            connection.execute(
                "UPDATE companion_service.state SET cursor=%s,active_generation=%s WHERE singleton",
                (cursor, generation.generation_id),
            )
            return SourcePublication(generation, expected_generation, cursor, len(changes))
