"""Named versioned classification/lead commands and coherent Inventory selection."""

import json
from collections import OrderedDict
from dataclasses import dataclass
from hashlib import sha256
from threading import Lock
from typing import Annotated, Literal
from uuid import UUID

from psycopg.types.json import Jsonb
from pydantic import Field, ValidationError

from .part_types import (
    CreatePartType,
    DeletePartType,
    UpdatePartType,
    apply_type_change,
    needs_source,
)
from .policy_rows import VERIFIED_ROW_KEY
from .policy_values import WORKFLOW_FIELDS, Identity, LeadDays, Model, Override, PartNumber, PartType, PolicyValues
from .store import Actor, ServiceDatabase, ServiceStore, StoreConflict, authorize
from .users import authorize_permission
from .workflow_schema import with_workflow_preferences

Revision = Annotated[int, Field(ge=1, le=0x7FFFFFFFFFFFFFFF)]


class Command(Model):
    command_id: UUID
    expected_revision: Revision


class Classification(Model):
    part_number: PartNumber
    ticket_type: Identity | None  # None clears only this field, retaining other overrides.


class ClassifyParts(Command):
    parts: Annotated[tuple[Classification, ...], Field(min_length=1, max_length=500)]


class SetPartLead(Command):
    part_number: PartNumber
    days: Annotated[LeadDays, Field(ge=0, le=3650)] | None  # None removes the explicit override.


class ChangeTypeDefault(Command):
    name: Identity
    days: Annotated[int, Field(ge=0, le=3650)]


@dataclass(frozen=True)
class PolicySnapshot:
    values: PolicyValues
    revision: int
    cursor: int
    generation_id: str | None


class TypeRegistry(Model):
    """Display-only definitions. No per-part assignments or lead overrides."""

    part_types: tuple[PartType, ...]
    quote_destinations: tuple[Identity, ...]
    bom_destinations: tuple[Identity, ...]


@dataclass(frozen=True)
class PolicySelection(PolicySnapshot):
    role: Literal["Administrator", "Operator"]
    quote_destinations: tuple[str, ...] = ()
    bom_destinations: tuple[str, ...] = ()
    type_registry: TypeRegistry | None = None


@dataclass(frozen=True)
class ChangeResult:
    status: Literal["applied", "stale_revision", "changed_command", "invalid_change"]
    revision: int
    cursor: int
    reason: str | None = None


def _authorize_assignment(connection, actor, parts):
    if all(part.ticket_type is not None for part in parts):
        return authorize_permission(connection, actor, "assign_part_types")
    return authorize(connection, actor, write=True)


def _authorize_change(connection, actor, command):
    if isinstance(command, ClassifyParts):
        return _authorize_assignment(connection, actor, command.parts)
    if isinstance(command, (CreatePartType, DeletePartType)) or (
        isinstance(command, UpdatePartType) and command.changes.model_fields_set <= WORKFLOW_FIELDS
    ):
        return authorize_permission(connection, actor, "manage_part_types")
    return authorize(connection, actor, write=True)


def _load_version(connection, revision, *, previous=None):
    row = connection.execute(
        f"SELECT p.payload::text AS payload, p.sha256, {VERIFIED_ROW_KEY} AS row_key "
        "FROM companion_service.policy_versions p WHERE revision=%s",
        (revision,),
    ).fetchone()
    if not row:
        raise StoreConflict("Selected policy revision is unavailable")
    # Parse PostgreSQL's JSON once, enforcing the same strict tuple contract.
    values = PolicyValues.from_revision(row["payload"], previous=previous)
    if values.digest != row["sha256"]:
        raise StoreConflict("Retained policy digest differs")
    return row["row_key"], values


def _values(connection, revision):
    return _load_version(connection, revision)[1]


def _apply(values, operation, command, source_types=frozenset()):
    # Existing nested rows are immutable, validated models. Detach only edited
    # rows, and still check cross-references and the full retained byte limit.
    payload = dict(values)
    if operation == "classify_parts":
        numbers = [row.part_number for row in command.parts]
        if len(numbers) != len(set(numbers)):
            return None, "duplicate_part"
        names = {row.name for row in values.part_types}
        if any(row.ticket_type is not None and row.ticket_type not in names for row in command.parts):
            return None, "unknown_part_type"
        overrides = {row.part_number: row for row in values.overrides}
        for row in command.parts:
            prior = overrides.get(row.part_number)
            if prior is None and row.ticket_type is None:
                continue
            fields = prior.model_dump() if prior is not None else dict.fromkeys(Override.model_fields)
            overrides[row.part_number] = Override.model_validate(fields | row.model_dump())
        payload["overrides"] = tuple(overrides[number] for number in sorted(overrides))
    elif operation == "set_part_lead":
        leads = {row.part_number: row for row in values.lead_overrides}
        if command.days is None:
            leads.pop(command.part_number, None)
        else:
            leads[command.part_number] = {"part_number": command.part_number, "lead_days": command.days}
        payload["lead_overrides"] = tuple(leads[number] for number in sorted(leads))
    elif operation == "change_type_default":
        if command.name not in {row.name for row in values.part_types}:
            return None, "unknown_part_type"
        payload["part_types"] = tuple(
            row.model_dump() | {"default_lead_time_days": command.days} if row.name == command.name else row
            for row in values.part_types
        )
    elif operation in ("create_part_type", "update_part_type", "delete_part_type"):
        payload, reason = apply_type_change(values, command, source_types)
        if reason:
            return None, reason
    else:
        raise ValueError("Unknown internal policy operation")
    try:
        return PolicyValues.model_validate(payload), None
    except ValidationError:
        # A well-formed edit can exceed retained row/byte capacity. Keep that
        # business rejection as the command's outcome, even if capacity later
        # becomes available; replay must not reinterpret the original attempt.
        return None, "policy_limit"


def _publish_values(connection, values, revision, cursor):
    encoded = values.encoded()
    connection.execute(
        "INSERT INTO companion_service.policy_versions VALUES (%s,%s,%s::jsonb,%s)",
        (revision, cursor, encoded.decode("utf-8"), sha256(encoded).hexdigest()),
    )
    connection.execute(
        "INSERT INTO companion_service.events (cursor,kind,policy_revision) VALUES (%s,'policy_changed',%s)",
        (cursor, revision),
    )
    connection.execute(
        "UPDATE companion_service.state SET policy_revision=%s,cursor=%s WHERE singleton", (revision, cursor)
    )


def _uses_pending_engineering_type(connection, command):
    """Preserve the selected type while the corresponding native write can still be in flight."""
    from .assembly_copy_reservations import copy_in_flight

    assignment = isinstance(command, ClassifyParts)
    if not assignment and not needs_source(command):
        return False
    if not connection.execute("SELECT to_regclass('companion_service.bom_workspace_events') AS workspace").fetchone()[
        "workspace"
    ]:
        return False
    numbers = [p.part_number for p in command.parts] if assignment else None
    if numbers and copy_in_flight(connection, numbers):
        return True
    wanted = {p.part_number: p.ticket_type for p in command.parts} if assignment else {}
    rows = connection.execute(
        """
        WITH intents AS (
          SELECT parent_part_number AS number,
                 CASE action WHEN 'release_queued' THEN details->>'assigned_type'
                   ELSE details->'ecn'->'proposed'->>'part_type' END AS name,
                 coalesce(details->>'operation_id',details->'ecn'->>'operation_id') AS operation
            FROM companion_service.bom_workspace_events
           WHERE action IN ('release_queued','part_ecn_queue')
             AND (%s::text[] IS NULL OR parent_part_number=ANY(%s))
             AND (action='release_queued' OR (details->'ecn'->'proposed'->>'part_type')
                       IS DISTINCT FROM (details->'ecn'->'before'->>'part_type'))
        )
        SELECT i.number,i.name FROM intents i
        LEFT JOIN LATERAL (
            SELECT coalesce(e.details->>'outcome',e.details->'ecn'->>'release_outcome') AS outcome
              FROM companion_service.bom_workspace_events e
             WHERE e.parent_part_number=i.number AND e.action IN
                   ('release_queued','release_result','part_ecn_queue','part_ecn_result','part_ecn_verify')
               AND coalesce(e.details->>'operation_id',e.details->'ecn'->>'operation_id')=i.operation
             ORDER BY e.saved_at DESC,e.event_id DESC LIMIT 1
        ) latest ON true
        WHERE coalesce(i.name,'') <> '' AND coalesce(latest.outcome,'queued') IN
              ('queued','not_confirmed','readback_mismatch')
        UNION ALL
        SELECT assigned.key AS number, assigned.value AS name
          FROM (
              SELECT DISTINCT ON (details->'summary'->>'proposal_id')
                     details->'summary'->'delivery'->>'status' AS outcome,
                     details->'assigned_types' AS assignments
                FROM companion_service.bom_workspace_events
               WHERE action IN ('copy_release','copy_verify')
                 AND (%s::text[] IS NULL OR details->'assigned_types' ?| %s::text[])
               ORDER BY details->'summary'->>'proposal_id',(details->>'sequence')::int DESC
          ) c
          CROSS JOIN LATERAL jsonb_each_text(c.assignments) AS assigned
         WHERE c.outcome IN ('not_confirmed','readback_mismatch')
           AND (%s::text[] IS NULL OR assigned.key=ANY(%s))
        """,
        (numbers, numbers, numbers, numbers, numbers, numbers),
    )
    if assignment:
        return any(wanted[row["number"]] != row["name"] for row in rows)
    return any(row["name"] == command.name for row in rows)


class PolicyService:
    def __init__(self, database: ServiceDatabase, *, source_instance: UUID, sources=None, versions_from=None):
        self._store = ServiceStore(database, source_instance=source_instance)
        self._sources = sources
        if versions_from is None:
            self._values_cache = OrderedDict()
            self._values_lock = Lock()
        else:
            # Only immutable, tuple-verified contents can cross workspaces.
            # Keep per-request transactions, source checks and grants separate.
            if versions_from._store.database is not database or versions_from._store.source_instance != source_instance:
                raise ValueError("Verified policy versions require the same enrollment")
            self._values_cache = versions_from._values_cache
            self._values_lock = versions_from._values_lock

    def upgrade_sub_assembly(self):
        """Publish a new active revision only when this enrolled registry needs the retired alias merged."""
        with self._store.transaction(write=True) as connection:
            state = self._store.state(connection, lock=True)
            revision = state["policy_revision"]
            original = self._read_values(connection, revision)
            current = original.with_canonical_sub_assembly()
            if current is not original:
                _publish_values(connection, current, revision + 1, state["cursor"] + 1)

    def _read_values(self, connection, revision):
        # The tuple receipt is evaluated in the caller's snapshot, never
        # inferred from a revision, digest, or previously admitted role.
        row = connection.execute(
            f"SELECT {VERIFIED_ROW_KEY} AS row_key FROM companion_service.policy_versions p WHERE revision=%s",
            (revision,),
        ).fetchone()
        if not row:
            raise StoreConflict("Selected policy revision is unavailable")
        with self._values_lock:
            key = revision, row["row_key"]
            if key in self._values_cache:
                self._values_cache.move_to_end(key)
                return self._values_cache[key]
            # Under READ COMMITTED verify the receipt of the actual full read.
            previous = next(reversed(self._values_cache.values()), None)
            version, values = _load_version(connection, revision, previous=previous)
            if version is not None:
                self._values_cache[revision, version] = values
                while len(self._values_cache) > 2:
                    self._values_cache.popitem(last=False)
            return values

    def read(self, actor: Actor, *, include_workflows=False, include_registry=False) -> PolicySelection:
        with self._store.transaction() as connection:
            state, role = self._store.authorized_state(connection, actor)
            values = self._read_values(connection, state["policy_revision"])
            bom_destinations = ()
            quote_destinations = ()
            registry = None
            if include_workflows or (include_registry and len(values.part_types) <= 256):
                display = with_workflow_preferences(connection, state["policy_revision"], values)
                bom_destinations = tuple(
                    row["type_name"]
                    for row in connection.execute(
                        "SELECT type_name FROM companion_service.bom_destinations ORDER BY type_name"
                    )
                )
                quote_destinations = tuple(
                    row["type_name"]
                    for row in connection.execute(
                        "SELECT type_name FROM companion_service.quote_destinations ORDER BY type_name"
                    ).fetchall()
                )
                if include_registry:
                    # Same transaction as the page. Preserve the exact stored
                    # planning policy and keep large registries on /policy.
                    candidate = TypeRegistry(
                        part_types=display.part_types,
                        quote_destinations=quote_destinations,
                        bom_destinations=bom_destinations,
                    )
                    if len(json.dumps(candidate.model_dump(mode="json"))) <= 64 * 1024:
                        registry = candidate
                if include_workflows:
                    values = display
            return PolicySelection(
                values,
                state["policy_revision"],
                state["cursor"],
                state["active_generation"],
                role,
                quote_destinations,
                bom_destinations,
                registry,
            )

    def preview_settings(self, actor, query, *, check_only=False):
        """Use the same permissions as a real edit. Keep workflow flags out of the plan digest."""
        with self._store.transaction() as connection:
            state = self._store.state(connection)
            if query.change.kind == "classify_parts":
                _authorize_assignment(connection, actor, query.change.parts)
            else:
                authorize(connection, actor, write=True)
            if state["active_generation"] != query.generation_id or str(state["policy_revision"]) != query.policy_revision:
                return None
            if check_only:
                return ()
            revision = state["policy_revision"]
            values = self._read_values(connection, revision)
            return with_workflow_preferences(connection, revision, values).part_types

    def for_refresh(self) -> PolicySnapshot:
        """Host-only calculation basis; grants no user read or command authority.

        The refresh owner checks this revision again under the publication
        lock. Client operations always use read(), with current authorization.
        """
        with self._store.transaction() as connection:
            state = self._store.state(connection)
            return PolicySnapshot(
                self._read_values(connection, state["policy_revision"]),
                state["policy_revision"],
                state["cursor"],
                state["active_generation"],
            )

    def retained_values(self, revision: int) -> PolicyValues:
        """Host-only immutable inputs for already admitted document work.

        No actor authority is granted here. Public reads still use read(),
        and the document owner authorizes admission and subsequent status.
        """
        if type(revision) is not int or not 1 <= revision <= 0x7FFFFFFFFFFFFFFF:
            raise ValueError("Invalid retained policy revision")
        with self._store.transaction() as connection:
            self._store.state(connection)
            return self._read_values(connection, revision)

    def classify(self, actor: Actor, command: ClassifyParts):
        if not isinstance(command, ClassifyParts):
            raise ValueError("Expected a classification command")
        return self._change(actor, "classify_parts", command)

    def set_lead(self, actor: Actor, command: SetPartLead):
        if not isinstance(command, SetPartLead):
            raise ValueError("Expected a part lead command")
        return self._change(actor, "set_part_lead", command)

    def change_type_default(self, actor: Actor, command: ChangeTypeDefault):
        if not isinstance(command, ChangeTypeDefault):
            raise ValueError("Expected a Part Type default command")
        return self._change(actor, "change_type_default", command)

    def create_type(self, actor: Actor, command: CreatePartType):
        if not isinstance(command, CreatePartType):
            raise ValueError("Expected a create Part Type command")
        return self._change(actor, "create_part_type", command)

    def update_type(self, actor: Actor, command: UpdatePartType):
        if not isinstance(command, UpdatePartType):
            raise ValueError("Expected an update Part Type command")
        return self._change(actor, "update_part_type", command)

    def delete_type(self, actor: Actor, command: DeletePartType):
        if not isinstance(command, DeletePartType):
            raise ValueError("Expected a delete Part Type command")
        return self._change(actor, "delete_part_type", command)

    def _source_guard(self, actor, command):
        if not needs_source(command):
            return None, frozenset()
        with self._store.transaction() as connection:
            state = self._store.state(connection)
            _authorize_change(connection, actor, command)
            retained = connection.execute(
                "SELECT 1 FROM companion_service.policy_commands WHERE actor_sid=%s AND command_id=%s",
                (actor.sid, command.command_id),
            ).fetchone()
            # A retained or stale command needs no file access. Replay is still
            # reauthorized and fingerprint-checked in the final transaction.
            if retained or state["policy_revision"] != command.expected_revision:
                return None, frozenset()
            generation_id = state["active_generation"]
        if self._sources is None or generation_id is None:
            raise StoreConflict("A verified source is required to remove or rename a Part Type")
        publication = self._sources.retained(generation_id)
        try:
            with publication.generation.open_reader() as (reader, _purchases):
                names = frozenset(
                    str(row[0] or "").strip().upper()
                    for row in reader.snapshot.conn.execute(
                        "SELECT DISTINCT coalesce(raw_parttype,parttype) FROM partmast"
                    )
                )
        except OSError as error:
            # File failure is not a disconnected HTTP peer. Authorization has
            # already run outside this block so Forbidden remains distinct.
            raise StoreConflict("Part Type source could not be opened") from error
        return generation_id, names

    def _change(self, actor, operation, command):
        command = type(command).model_validate_json(command.model_dump_json(exclude_unset=True))
        # Source verification happens without the commit lock or an occupied
        # database lease. Commit compares its generation under the same lock
        # used by publication, so a competing refresh cannot invalidate it.
        guarded_generation, source_types = self._source_guard(actor, command)
        with self._store.transaction(write=True) as connection:
            state = self._store.state(connection, lock=True)
            return self.commit_change(
                connection,
                state,
                actor,
                operation,
                command,
                guarded_generation,
                source_types,
                read_values=self._read_values,
            )

    @staticmethod
    def commit_change(
        connection,
        state,
        actor,
        operation,
        command,
        guarded_generation=None,
        source_types=frozenset(),
        *,
        read_values=_values,
    ):
        """Apply and audit one change inside a transaction holding the shared state lock."""
        request = command.model_dump(mode="json", exclude_unset=True)
        fingerprint = sha256(
            json.dumps([operation, request], sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
        role = _authorize_change(connection, actor, command)
        revision, cursor = state["policy_revision"], state["cursor"]
        retained = connection.execute(
            "SELECT * FROM companion_service.policy_commands WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, command.command_id),
        ).fetchone()
        if retained:
            if retained["fingerprint"] != fingerprint:
                return ChangeResult("changed_command", revision, cursor)
            return ChangeResult(retained["status"], retained["revision"], retained["cursor"], retained["reason"])
        values = read_values(connection, revision)
        if revision != command.expected_revision:
            result = ChangeResult("stale_revision", revision, cursor)
        elif needs_source(command) and guarded_generation != state["active_generation"]:
            result = ChangeResult("invalid_change", revision, cursor, "source_changed")
        elif _uses_pending_engineering_type(connection, command):
            result = ChangeResult("invalid_change", revision, cursor, "part_type_in_use")
        else:
            changed, reason = _apply(values, operation, command, source_types)
            if reason:
                result = ChangeResult("invalid_change", revision, cursor, reason)
            else:
                result = ChangeResult("applied", revision + 1, cursor + 1)
                _publish_values(connection, changed, result.revision, result.cursor)
        connection.execute(
            "INSERT INTO companion_service.policy_commands VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
            (
                actor.sid,
                command.command_id,
                operation,
                fingerprint,
                result.status,
                result.revision,
                result.cursor,
                result.reason,
            ),
        )
        connection.execute(
            "INSERT INTO companion_service.policy_audit (actor_sid,command_id,assertion_id,role,operation,request,"
            "before_revision,after_revision,outcome) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (
                actor.sid,
                command.command_id,
                actor.assertion_id,
                role,
                operation,
                Jsonb(request),
                revision,
                result.revision,
                result.status,
            ),
        )
        return result
