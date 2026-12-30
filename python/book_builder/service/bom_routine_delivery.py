"""Deliver explicit, immutable existing-BOM approvals when the enrolled company is available."""

import asyncio
import json
import logging
from uuid import uuid5

import psycopg
from psycopg.types.json import Jsonb

from book_builder.bridge_assertions import Actor
from pcmrp.production_planning import planning_as_of_date

from .api_contract import ServiceContext
from .bom_direct_release import ReleaseContention, _result, parent_lock, production_scope_notice, release
from .bom_revision_history import RevisionLabels
from .bom_workspace import REVIEW, BomProblem, event, is_superseded, last_event, revision
from .bom_workspace_values import ReviewBom
from .store import Forbidden, StoreConflict

log = logging.getLogger(__name__)


def request_delivery(db, editor, actor, q):
    """Caller holds the approval transaction or is explicitly sending a previous approval."""
    writer = editor.release_writer
    if not hasattr(writer, "routine_company") or q.serial_scope:
        return
    number, series, version = q.parent_part_number, q.source_revision, q.expected_revision
    company = writer.routine_company(number)
    if not company or not parent_lock(db, number):
        return
    approval = last_event(db, number, series, version, REVIEW)
    submitted = last_event(db, number, series, version, ("submit",))
    if (
        not approval
        or approval["action"] != "approve"
        or not submitted
        or (q.submission_id is not None and str(submitted["event_id"]) != q.submission_id)
        or approval["details"]["effective_date"] != q.effective_date.isoformat()
        or approval["details"]["serial_scope"] != q.serial_scope
        or is_superseded(db, number, series, version)
        or production_scope_notice(db, number, series, version, q.serial_scope, "existing_bom")
    ):
        return
    saved = revision(db, number, series, version)
    if not saved or saved["source_fingerprint"] != q.source_fingerprint:
        return
    approved_id = str(approval["event_id"])
    existing = db.execute(
        "SELECT details FROM companion_service.bom_workspace_events WHERE parent_part_number=%s AND action='routine_requested' "
        "AND details->>'approval_id'=%s",
        (number, approved_id),
    ).fetchone()
    if existing:
        if existing["details"]["company"] != company:
            raise BomProblem(409, "bom_release_unavailable")
        return company, approved_id
    target = company.split(":", 1)[0]
    operation = uuid5(editor.store.database.instance_id, f"{target}:{approved_id}")
    event(
        db,
        actor,
        number,
        series,
        version,
        "routine_requested",
        "approved",
        {
            "reason": "Scheduled the approved BOM for delivery to pc/MRP",
            "company": company,
            "approval_id": approved_id,
            "submission_id": str(submitted["event_id"]),
            "effective_date": q.effective_date.isoformat(),
            "source_fingerprint": q.source_fingerprint,
            "operation_id": str(operation),
        },
    )
    return company, approved_id


def accept_explicit_send(db, editor, actor, q, key, digest):
    """Reserve the original command before scheduling a previously approved BOM."""
    binding = request_delivery(db, editor, actor, q)
    if not binding:
        return None, None
    company, approval = binding
    number, series, version = q.parent_part_number, q.source_revision, q.expected_revision
    operation = uuid5(editor.store.database.instance_id, f"{company.split(':', 1)[0]}:{approval}")
    label = RevisionLabels(db, [number]).current(number, series, version)
    receipt = _result(q, operation, "queued", label)
    inserted = db.execute(
        "INSERT INTO companion_service.bom_workspace_commands(actor_sid,command_id,input_sha256,receipt) "
        "VALUES(%s,%s,%s,%s) ON CONFLICT (actor_sid,command_id) DO NOTHING RETURNING command_id",
        (actor.sid, key, digest, Jsonb(receipt)),
    ).fetchone()
    if not inserted:
        old = db.execute(
            "SELECT input_sha256,receipt FROM companion_service.bom_workspace_commands WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, key),
        ).fetchone()
        if old["input_sha256"] != digest or old["receipt"].get("operation_id") != str(operation):
            raise BomProblem(409, "changed_command")
    return binding, receipt


def delivery_state(db, entry):
    if entry["status"] != "approved":
        return None
    row = db.execute(
        """
        SELECT last.action,last.details->>'outcome' AS outcome
        FROM companion_service.bom_workspace_events r
        LEFT JOIN LATERAL (
          SELECT action,details FROM companion_service.bom_workspace_events
          WHERE parent_part_number=r.parent_part_number AND details->>'operation_id'=r.details->>'operation_id'
            AND action IN ('release_result','routine_attention')
          ORDER BY saved_at DESC,event_id DESC LIMIT 1
        ) last ON true
        WHERE r.parent_part_number=%s AND r.source_revision=%s AND r.revision=%s
          AND r.action='routine_requested' AND r.details->>'submission_id'=%s
        ORDER BY r.saved_at DESC LIMIT 1
        """,
        (entry["parent_part_number"], entry["source_revision"], entry["revision"], entry["submission_id"]),
    ).fetchone()
    if not row:
        return None
    if row["action"] == "routine_attention" or row["outcome"] in ("conflict", "readback_mismatch"):
        return "attention"
    return "checking" if row["outcome"] == "not_confirmed" else "waiting"


def next_delivery(db, company, now):
    # Each attempt receives a durable retry time. Sort untouched approvals ahead of retries.
    return db.execute(
        """
        SELECT r.* FROM companion_service.bom_workspace_events r
        CROSS JOIN LATERAL (
          SELECT COALESCE(max(e.saved_at),r.saved_at) AS attempted_at,count(*) AS attempts
          FROM companion_service.bom_workspace_events e WHERE e.parent_part_number=r.parent_part_number
            AND e.details->>'operation_id'=r.details->>'operation_id' AND e.action='routine_attempt'
        ) a
        WHERE r.action='routine_requested' AND r.details->>'company'=%s AND r.details->>'effective_date'<=%s
          AND a.attempted_at + make_interval(secs => LEAST(300,5*power(2,LEAST(6,a.attempts))))
            <= coalesce(%s::timestamptz,clock_timestamp())
          AND NOT EXISTS (
            SELECT 1 FROM companion_service.bom_workspace_events e WHERE e.parent_part_number=r.parent_part_number
              AND e.details->>'operation_id'=r.details->>'operation_id'
              AND (e.action='routine_attention' OR (e.action='release_result'
                AND e.details->>'outcome' IN ('verified','conflict','readback_mismatch')))
          )
        ORDER BY a.attempted_at,r.saved_at,r.event_id LIMIT 1
        """,
        (company, planning_as_of_date(), now),
    ).fetchone()


def deliver_one(editor, *, now=None):
    writer = editor.release_writer
    company = writer.routine_company() if hasattr(writer, "routine_company") else None
    if not company:
        return False
    with editor.store.transaction(write=True) as db:
        job = next_delivery(db, company, now)
        if not job:
            return False
        data = job["details"]
        parent, series, version = job["parent_part_number"], job["source_revision"], job["revision"]
        if not parent_lock(db, parent):
            return False
        actor = Actor(job["actor_sid"], job["event_id"])
        operation = data["operation_id"]

        def record(connection, action, reason):
            event(
                connection,
                actor,
                parent,
                series,
                version,
                action,
                "approved",
                {"operation_id": operation, "reason": reason, "approval_id": data["approval_id"]},
            )

        record(db, "routine_attempt", "Checking the approved BOM for delivery")
    q = ReviewBom.model_validate_json(
        json.dumps(
            {
                "action": "release",
                "parent_part_number": parent,
                "source_revision": series,
                "expected_revision": version,
                "source_fingerprint": data["source_fingerprint"],
                "effective_date": data["effective_date"],
                "serial_scope": "",
                "submission_id": data["submission_id"],
                "reason": "Deliver approved BOM to pc/MRP",
            }
        )
    )
    context = ServiceContext(instance_id=str(editor.store.database.instance_id), actor_sid=actor.sid)
    from .bom_editor import _digest

    try:
        release(
            editor,
            actor,
            context,
            q,
            job["event_id"],
            _digest(q.model_dump(mode="json")),
            routine=(data["company"], data["approval_id"]),
        )
    except ReleaseContention:
        pass
    except (BomProblem, Forbidden) as exc:
        if isinstance(exc, BomProblem) and exc.code == "bom_release_unavailable":
            return True
        with editor.store.transaction(write=True) as db:
            record(db, "routine_attention", "The source, approval or release permission changed. Review this ECN.")
    return True


async def run_delivery(editor, stop):
    while not stop.is_set():
        try:
            did_work = await asyncio.to_thread(deliver_one, editor)
        except (OSError, psycopg.Error, StoreConflict, TimeoutError):
            log.warning("Routine BOM delivery will retry after a service interruption.")
            did_work = False
        try:
            await asyncio.wait_for(stop.wait(), timeout=1 if did_work else 5)
        except TimeoutError:
            pass
