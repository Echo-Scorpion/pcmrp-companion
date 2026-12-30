"""One write transaction per command, serialized with source, rollout and employee changes."""

import json
from dataclasses import dataclass
from datetime import UTC
from decimal import Decimal
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from book_builder.bridge_assertions import Actor

from .api_contract import DocumentNotFound
from .dispatch_demand import reconcile
from .dispatch_domain import WorkLedger
from .dispatch_values import (
    DispatchConflict,
    DispatchEmployee,
    DispatchEvent,
    DispatchPreview,
    DispatchReceipt,
    DispatchSnapshot,
    decimal_text,
    fingerprint,
)
from .store import StoreConflict


@dataclass(frozen=True)
class WriteIdentity:
    actor: Actor
    command_id: UUID
    digest: str


def employees(db):
    """Only enabled people in the rollout. Supervisors need no user-management grant to assign work."""
    rows = db.execute(
        "WITH rules AS (SELECT mode,members FROM companion_service.system_changes WHERE system_id='dispatch' "
        "ORDER BY revision DESC LIMIT 1) "
        "SELECT p.sid,coalesce(nullif(c.display_name,''),nullif(p.account_name,''),p.sid) AS name "
        "FROM companion_service.principals p LEFT JOIN companion_service.employee_credentials c ON c.sid=p.sid "
        "CROSS JOIN rules WHERE p.enabled AND rules.mode<>'off' "
        "AND (p.role='Administrator' OR rules.mode='everyone' OR p.sid=ANY(rules.members)) "
        "ORDER BY name,p.sid"
    )
    return tuple(DispatchEmployee(**row) for row in rows)


def employee(db, sid):
    row = db.execute(
        "SELECT p.sid,coalesce(nullif(c.display_name,''),nullif(p.account_name,''),p.sid) AS name "
        "FROM companion_service.principals p LEFT JOIN companion_service.employee_credentials c ON c.sid=p.sid "
        "WHERE p.sid=%s AND p.enabled",
        (sid,),
    ).fetchone()
    return DispatchEmployee(**row)


def _crew(db, sids):
    chosen = tuple(person for person in employees(db) if person.sid in sids)
    if set(sids) != {person.sid for person in chosen}:
        raise DispatchConflict("dispatch_staff")
    return chosen


def clock(db):
    return db.execute("SELECT clock_timestamp() AS at").fetchone()["at"].astimezone(UTC)


def running_job(db, sid):
    row = db.execute(
        "SELECT job_id FROM companion_service.dispatch_current WHERE %s=ANY(active_sids) LIMIT 1", (sid,)
    ).fetchone()
    return row["job_id"] if row else None


def receipt(db, context, command_id, supervisor, digest=None):
    row = db.execute(
        "SELECT e.job_id,e.version,e.occurred_at,e.input_sha256,e.action->>'kind' AS kind,c.assigned_sids "
        "FROM companion_service.dispatch_events e JOIN companion_service.dispatch_current c ON e.job_id=c.job_id "
        "WHERE e.actor_sid=%s AND e.command_id=%s",
        (context.actor_sid, command_id),
    ).fetchone()
    if not row:
        return None
    if not supervisor and context.actor_sid not in row["assigned_sids"]:
        raise DocumentNotFound
    if digest is not None and row["input_sha256"] != digest:
        raise DispatchConflict("changed_command")
    return DispatchReceipt(
        context=context,
        job_id=row["job_id"],
        version=str(row["version"]),
        at=row["occurred_at"].astimezone(UTC),
        kind=row["kind"],
    )


def _claims(db, source):
    if source.demand.reference:
        if db.execute(
            "SELECT 1 FROM companion_service.dispatch_jobs WHERE demand_id=%s", (source.demand.demand_id,)
        ).fetchone():
            raise DispatchConflict("dispatch_demand")
        return Decimal(0), None

    # Do not filter by open ordinal. Closing a sibling can renumber the entire group.
    rows = db.execute(
        "SELECT job_id,generation_id,demand_id,quantity,snapshot#>'{source,demand}' AS demand,"
        "snapshot#>>'{source,unit}' AS unit,snapshot#>>'{source,captured_at}' AS captured_at,"
        "snapshot->'shipment' AS shipment,progress->>'status' AS status,progress->>'finished_at' AS finished_at "
        "FROM companion_service.dispatch_current "
        "WHERE part_number=%s AND upper(snapshot#>>'{source,demand,sales_order}')=upper(%s) "
        "ORDER BY released_at,job_id",
        (source.part_number, source.demand.sales_order),
    )
    return reconcile(source, list(rows))


def preview(db, context, source):
    """Bind source facts, outstanding claims and shipment evidence to the release confirmation."""
    prior, shipment = _claims(db, source)
    if prior + Decimal(source.quantity) > Decimal(source.demand.quantity):
        raise DispatchConflict("dispatch_demand")
    if (
        source.packet
        and db.execute(
            "SELECT 1 FROM companion_service.dispatch_jobs WHERE packet_id=%s AND part_number=%s",
            (source.packet.job_id, source.part_number),
        ).fetchone()
    ):
        raise DispatchConflict("dispatch_packet")
    already = decimal_text(prior)
    return DispatchPreview(
        context=context,
        source=source,
        already_released=already,
        shipment=shipment,
        preview_id=fingerprint(
            [source.model_dump(mode="json"), already, shipment.model_dump(mode="json") if shipment else None]
        ),
    )


def _append(db, context, identity, employee_name, job_id, ledger, action, at):
    view = ledger.progress(at)
    db.execute(
        "INSERT INTO companion_service.dispatch_events "
        "(job_id,version,occurred_at,actor_sid,actor_name,assertion_id,command_id,input_sha256,action,progress,"
        "assigned_sids,active_sids) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            job_id,
            ledger.version,
            at,
            identity.actor.sid,
            employee_name,
            identity.actor.assertion_id,
            identity.command_id,
            identity.digest,
            Jsonb(action),
            Jsonb(view.model_dump(mode="json")),
            sorted(ledger.assigned),
            sorted(ledger.active),
        ),
    )
    return DispatchReceipt(context=context, job_id=job_id, version=str(ledger.version), kind=action["kind"], at=at)


def release(db, context, identity, command, source):
    reviewed = preview(db, context, source)
    if reviewed.preview_id != command.preview_id:
        raise DispatchConflict("dispatch_changed")
    if command.confirmed_shipments != (reviewed.shipment.job_ids if reviewed.shipment else ()):
        raise DispatchConflict("dispatch_reconcile")
    lines = {line.line_id for line in source.components}
    if any(not lines.issuperset(step.line_ids) for step in command.route.operations):
        raise DispatchConflict("dispatch_bom")
    at = clock(db)
    ledger = WorkLedger(source.quantity, command.route, at)
    supervisor = employee(db, identity.actor.sid)
    snapshot = DispatchSnapshot(
        source=source,
        route=command.route,
        released_by=supervisor,
        employees=_crew(db, ledger.assigned),
        shipment=reviewed.shipment,
    )
    job_id = "WO-" + uuid4().hex[:16].upper()
    db.execute(
        "INSERT INTO companion_service.dispatch_jobs "
        "(job_id,demand_id,part_number,quantity,required_on,released_at,generation_id,packet_id,snapshot) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            job_id,
            source.demand.demand_id,
            source.part_number,
            Decimal(source.quantity),
            source.required_on,
            at,
            source.generation_id,
            command.selection.packet_id,
            Jsonb(snapshot.model_dump(mode="json")),
        ),
    )
    return _append(db, context, identity, supervisor.name, job_id, ledger, {"kind": "release"}, at)


def load_job(db, job_id, sid, supervisor, expected_version=None):
    row = db.execute(
        "SELECT snapshot,released_at,version,assigned_sids,active_sids,progress FROM companion_service.dispatch_current "
        "WHERE job_id=%s",
        (job_id,),
    ).fetchone()
    if not row or (not supervisor and sid not in row["assigned_sids"]):
        raise DocumentNotFound
    if expected_version and str(row["version"]) != expected_version:
        raise DispatchConflict("dispatch_changed")
    snapshot = DispatchSnapshot.model_validate_json(json.dumps(row["snapshot"]))
    journal = db.execute(
        "SELECT version,actor_sid,actor_name,occurred_at,action FROM companion_service.dispatch_events "
        "WHERE job_id=%s AND version>1 AND version<=%s ORDER BY version",
        (job_id, row["version"]),
    )
    return snapshot, restore_ledger(row, snapshot.route, journal)


def restore_ledger(row, route, journal):
    """Replay just the events pinned by this read's current version."""
    events = (
        DispatchEvent.model_validate_json(
            json.dumps(
                {
                    "version": str(item["version"]),
                    "actor": {"sid": item["actor_sid"], "name": item["actor_name"]},
                    "at": item["occurred_at"].astimezone(UTC).isoformat(),
                    "action": item["action"],
                }
            )
        )
        for item in journal
    )
    ledger = WorkLedger.restore(
        row["snapshot"]["source"]["quantity"], route, row["released_at"].astimezone(UTC), events
    )
    if (
        ledger.version != row["version"]
        or ledger.active != set(row["active_sids"])
        or ledger.assigned != set(row["assigned_sids"])
    ):
        raise StoreConflict("Released work does not match its event journal")
    return ledger


def change(db, context, identity, command, supervisor):
    actor, action = identity.actor, command.action
    _, ledger = load_job(db, command.job_id, actor.sid, supervisor, command.expected_version)
    if action.kind in ("start", "resume") and running_job(db, actor.sid):
        raise DispatchConflict("dispatch_overlap")
    if action.kind == "assign":
        _crew(db, action.worker_sids)
    person = employee(db, actor.sid)
    at = clock(db)
    ledger.record(person, at, action, supervise=supervisor)
    return _append(db, context, identity, person.name, command.job_id, ledger, action.model_dump(mode="json"), at)
