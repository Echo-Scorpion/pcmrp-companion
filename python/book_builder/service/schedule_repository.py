"""Append-only planning decisions under the service state lock. No native write adapter."""

import json
from hashlib import sha256
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from .history_names import history_names
from .schedule_api import RestrictedBooking, ScheduleChangeResult, ScheduleConflict, ScheduleEntry, ScheduleRun
from .store import Forbidden
from .systems import employee_systems, require_system
from .users import authorize_permission

_PAGE = 40
_DETAILS = ("action", "name", "reason", "actor_sid", "recorded_at", "source_check")
_ENTRY = "scenario_id,revision," + ",".join(_DETAILS)
_REDACTED = ",".join(f"CASE WHEN visible THEN {field} END AS {field}" for field in _DETAILS)
_TRANSITIONS = {
    "save": {None, "save", "review", "withdraw"},
    "review": {"save"},
    "firm": {"review"},
}


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def _visible_grants(connection, actor, systems):
    # Initial snapshots carried a single "lead-times" marker, without a
    # distinction between buy and make. They may contain make suggestions.
    allowed = set(systems.enabled) - {"lead-times"}
    try:
        authorize_permission(connection, actor, "purchasing")
    except Forbidden:
        return allowed
    allowed.add("purchasing")
    if "lead-times" in systems.enabled:
        allowed.add("approved-buy")
        if "dispatch" in systems.supervised:
            allowed.update(("approved-make", "lead-times"))
    return allowed


def _access(connection, actor, required):
    if required:
        role = require_system(connection, actor, "planning")
        systems = employee_systems(connection, actor, role)
        if not set(required) <= _visible_grants(connection, actor, systems):
            raise Forbidden("A source for this scenario is unavailable for this employee")


def _entry(row):
    return ScheduleEntry(
        scenario_id=str(row["scenario_id"]),
        revision=str(row["revision"]),
        action=row["action"],
        name=row["name"],
        reason=row["reason"],
        actor_sid=row["actor_sid"],
        recorded_at=row["recorded_at"].isoformat(),
        source_check=row["source_check"],
    )


def display_entries(connection, entries):
    names = history_names(connection, (entry.actor_sid for entry in entries))
    return tuple(
        entry.model_copy(update={"actor_name": names[entry.actor_sid]}) if entry.actor_sid in names else entry
        for entry in entries
    )


def current_plans(connection, actor, role, offset):
    systems = employee_systems(connection, actor, role)
    allowed = sorted(_visible_grants(connection, actor, systems))
    # A supervisor can release a reservation even when a contributing system
    # is disabled. The identity is local to Planning. Suppress all details,
    # including the sort timestamp, before crossing the database boundary.
    rows = connection.execute(
        f"SELECT scenario_id,revision,visible,{_REDACTED} FROM ("
        f"SELECT {_ENTRY},needs <@ %s::text[] AS visible FROM companion_service.schedule_current"
        ") candidates WHERE visible OR (%s AND action='firm') "
        "ORDER BY visible,recorded_at DESC,scenario_id LIMIT %s OFFSET %s",
        (allowed, "planning" in systems.supervised, _PAGE + 1, offset),
    ).fetchall()
    entries = tuple(_entry(row) for row in rows[:_PAGE] if row["visible"])
    restricted = tuple(
        RestrictedBooking(scenario_id=str(row["scenario_id"]), revision=str(row["revision"]))
        for row in rows[:_PAGE]
        if not row["visible"]
    )
    return display_entries(connection, entries), restricted, len(rows) > _PAGE


def history(connection, scenario_id, offset):
    rows = connection.execute(
        f"SELECT {_ENTRY} FROM companion_service.schedule_events WHERE scenario_id=%s "
        "ORDER BY revision DESC LIMIT %s OFFSET %s",
        (UUID(scenario_id), _PAGE + 1, offset),
    ).fetchall()
    return tuple(_entry(row) for row in rows[:_PAGE]), len(rows) > _PAGE


def selected(connection, actor, scenario_id, revision=None):
    if scenario_id is None:
        return None
    row = connection.execute(
        "SELECT e.*,p.plan AS snapshot,c.revision AS latest_revision,c.needs AS current_needs "
        "FROM companion_service.schedule_current c "
        "JOIN companion_service.schedule_events e ON e.scenario_id=c.scenario_id "
        "AND e.revision=coalesce(%s::bigint,c.revision) "
        "JOIN companion_service.schedule_events p ON p.scenario_id=e.scenario_id AND p.revision=e.plan_revision "
        "WHERE c.scenario_id=%s",
        (int(revision) if revision else None, UUID(scenario_id)),
    ).fetchone()
    if not row:
        raise ScheduleConflict("stale_schedule")
    # An edit cannot erase earlier access requirements. The history is visible
    # only to someone who can see every contributing system and supplier term.
    _access(connection, actor, row["current_needs"])
    return row


def read_record(row):
    return _entry(row), ScheduleRun.model_validate_json(json.dumps(row["snapshot"]))


def reserve_load(connection, draft, *, exclude=None):
    """Anonymous busy days only. Job names and other systems' materials cannot cross this boundary."""
    centers = {c.name.casefold(): c for c in draft.calendars}
    if not centers:
        return {}, False
    rows = connection.execute(
        "SELECT booking FROM companion_service.schedule_current WHERE action='firm' "
        "AND scenario_id IS DISTINCT FROM %s::uuid AND (booking->'centers') ?| %s::text[] "
        "ORDER BY scenario_id LIMIT 501",
        (UUID(exclude) if exclude else None, list(centers)),
    ).fetchall()
    if len(rows) > 500:
        raise ScheduleConflict("schedule_limit")
    booked = {}
    different = False
    for row in rows:
        for name, load in row["booking"]["centers"].items():
            if name in centers:
                calendar = centers[name]
                different |= (
                    calendar.capacity != load["capacity"]
                    or sorted(calendar.weekdays) != load["weekdays"]
                    or sorted(calendar.closed) != load["closed"]
                )
                booked.setdefault(calendar.name, []).extend(load["days"])
    return {name: tuple(sorted(days)) for name, days in booked.items()}, different


def _booking(connection, actor, run):
    source = run.projection.sources[0]
    if source.kind not in {"sales", "job"}:
        raise ScheduleConflict("schedule_not_linked")
    require_system(connection, actor, "sales" if source.kind == "sales" else "dispatch", supervise=True)
    if any(line.action == "buy" for line in run.projection.lines):
        authorize_permission(connection, actor, "approve_purchases")
    # A released job has no sales-allocation identity in the optional feed.
    # Do not reserve the same part again through the other release interface,
    # even if the supervisor cannot read that interface's original order.
    if connection.execute(
        "SELECT 1 FROM companion_service.schedule_current WHERE action='firm' AND ("
        "booking->>'demand_id'=%s OR (booking->>'part_number'=%s AND booking->>'kind'<>%s)) LIMIT 1",
        (source.demand_id, source.part_number, source.kind),
    ).fetchone():
        raise ScheduleConflict("schedule_already_firm")
    if run.firm_restrictions:
        raise ScheduleConflict("schedule_not_linked")
    calendars = {rule.name: rule for rule in run.draft.calendars}
    centers = {}
    for line in run.projection.lines:
        if line.center and line.timing.booked:
            calendar = calendars[line.center]
            slot = centers.setdefault(
                line.center.casefold(),
                {
                    "capacity": calendar.capacity,
                    "weekdays": sorted(calendar.weekdays),
                    "closed": sorted(calendar.closed),
                    "days": [],
                },
            )
            slot["days"].extend(line.timing.booked)
    return {"demand_id": source.demand_id, "kind": source.kind, "part_number": source.part_number, "centers": centers}


def replay(connection, actor, context, command_id, change):
    row = connection.execute(
        "SELECT scenario_id,revision,action,input_sha256,needs FROM companion_service.schedule_events "
        "WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, UUID(command_id)),
    ).fetchone()
    if not row:
        return None
    if row["input_sha256"] != digest(change.model_dump(mode="json")):
        raise ScheduleConflict("changed_command")
    # The route checks Planning supervision before replay. A withdrawal
    # receipt confirms only the release of this opaque booking.
    if change.action != "withdraw":
        _access(connection, actor, row["needs"])
    return _receipt(context, row)


def _receipt(context, row):
    return ScheduleChangeResult(
        contract="companion-v1",
        context=context,
        scenario_id=str(row["scenario_id"]),
        revision=str(row["revision"]),
        action=row["action"],
    )


def withdraw(connection, actor, context, command_id, change):
    """Append under the state lock after Planning supervision is checked.

    Carry the original name and access requirements forward inside SQL. No
    linked snapshot, order, worker or center information needs to be loaded.
    """
    row = connection.execute(
        "INSERT INTO companion_service.schedule_events "
        "(scenario_id,revision,plan_revision,actor_sid,command_id,input_sha256,name,reason,action,needs) "
        "SELECT scenario_id,revision+1,plan_revision,%s,%s,%s,name,%s,'withdraw',needs "
        "FROM companion_service.schedule_current WHERE scenario_id=%s AND revision=%s AND action='firm' "
        "RETURNING scenario_id,revision,action",
        (
            actor.sid,
            UUID(command_id),
            digest(change.model_dump(mode="json")),
            change.reason,
            UUID(change.scenario_id),
            int(change.expected_revision),
        ),
    ).fetchone()
    if not row:
        raise ScheduleConflict("stale_schedule")
    return _receipt(context, row)


def target(connection, actor, change):
    row = selected(connection, actor, change.scenario_id)
    if int(change.expected_revision) != (row["revision"] if row else 0):
        raise ScheduleConflict("stale_schedule")
    if (row["action"] if row else None) not in _TRANSITIONS[change.action]:
        raise ScheduleConflict("schedule_transition")
    return row


def record(connection, actor, context, command_id, change, row, run, needs):
    scenario = UUID(change.scenario_id) if change.scenario_id else uuid4()
    revision = int(change.expected_revision) + 1
    booking = _booking(connection, actor, run) if change.action == "firm" else None
    save = change.action == "save"
    access = sorted(set(row["needs"] if row else ()) | needs)
    connection.execute(
        "INSERT INTO companion_service.schedule_events "
        "(scenario_id,revision,plan_revision,actor_sid,command_id,input_sha256,name,reason,action,needs,plan,booking,source_check) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            scenario,
            revision,
            revision if save else row["plan_revision"],
            actor.sid,
            UUID(command_id),
            digest(change.model_dump(mode="json")),
            change.name if save else row["name"],
            change.reason,
            change.action,
            access,
            Jsonb(run.model_dump(mode="json")) if save else None,
            Jsonb(booking) if booking else None,
            Jsonb(run.check.model_dump(mode="json")) if run else None,
        ),
    )
    return ScheduleChangeResult(
        contract="companion-v1",
        context=context,
        scenario_id=str(scenario),
        revision=str(revision),
        action=change.action,
    )
