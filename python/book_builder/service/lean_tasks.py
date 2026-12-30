"""Commands run under the Lean service transaction and its existing command journal."""

import json
from hashlib import sha256
from uuid import uuid4
from zoneinfo import ZoneInfo

from psycopg.types.json import Jsonb
from pydantic import TypeAdapter, ValidationError

from . import lean_instructions, sop_link_pause
from .dispatch_values import JobId
from .lean_procedures import ProcedureRecord
from .lean_task_schema import has_quick
from .lean_task_store import clock, eligible_sids, one, quick_language, with_quick
from .lean_task_values import TaskChange, deadlines
from .lean_values import LeanConflict
from .sop_access import approval_policy, check_assignment
from .systems import employee_systems

_JOB = TypeAdapter(JobId)


def _released(job):
    try:
        return _JOB.validate_python(job.upper())
    except ValidationError:
        return None


def _eligible(db, sid, job, operation, number):
    if sid not in eligible_sids(db, candidates=[sid]):
        raise LeanConflict("task_employee")
    if number is None:
        return
    if sid not in eligible_sids(db, "dispatch", [sid]):
        raise LeanConflict("task_employee")
    release = db.execute(
        "SELECT snapshot#>'{route,operations}' AS plans,progress->'operations' AS progress "
        "FROM companion_service.dispatch_current WHERE job_id=%s AND %s=ANY(assigned_sids)",
        (job, sid),
    ).fetchone()
    if not release or not lean_instructions._matches_step(release, operation, number, sid):
        raise LeanConflict("lean_operation")


def authorize_assignment(db, actor, command, role):
    """The assigning supervisor must also be able to see the numbered step on the board."""
    lean_instructions.verify_operation(db, actor, command)
    if approval_policy(db).sites:
        check_assignment(db, command.worker_sid, command.procedure_id)
    if command.operation_id is not None and "dispatch" not in employee_systems(db, actor, role).supervised:
        _eligible(db, actor.sid, command.job.upper(), command.operation, command.operation_id)


def _check_overlap(db, scope_key, worker, due):
    # The service state lock serializes this check with all assignments, cancellations
    # and handoffs. An interrupted reply is covered separately by the command journal.
    duplicate = db.execute(
        """
        SELECT 1 FROM companion_service.lean_task_plans p
        JOIN companion_service.lean_task_dates d USING(task_id)
        LEFT JOIN LATERAL (
            SELECT action,worker_sid FROM companion_service.lean_task_events
            WHERE task_id=d.task_id AND due_on=d.due_on ORDER BY event DESC LIMIT 1
        ) e ON true
        WHERE p.scope_key=%s AND coalesce(e.worker_sid,p.worker_sid)=%s
          AND d.due_at=ANY(%s::timestamptz[]) AND e.action IS DISTINCT FROM 'cancelled'
        LIMIT 1
        """,
        (scope_key, worker, due),
    ).fetchone()
    if duplicate:
        raise LeanConflict("task_duplicate")


def assign(db, actor, command):
    current = lean_instructions._latest(db, command.procedure_id, approved=True)
    if not current or command.revision != current.revision:
        raise LeanConflict("task_revision")
    operation = (command.operation or current.operation or command.station).strip()
    if current.operation and current.operation.strip().casefold() != operation.casefold():
        raise LeanConflict("lean_operation")
    number = command.operation_id
    job = command.job
    if job and _released(job):
        if number is None:
            raise LeanConflict("lean_operation")
        job = job.upper()
    _eligible(db, command.worker_sid, job, operation, number)
    check_assignment(db, command.worker_sid, command.procedure_id)
    sop_link_pause.require_current(db, command.procedure_id, command.revision)
    source_language = None
    if command.quick_complete:
        if not has_quick(db):
            raise LeanConflict("task_changed")
        content = lean_instructions._content(db, command.procedure_id, command.revision)
        if any(step.check for step in content.steps):
            raise LeanConflict("lean_check")
        source_language = content.language
    due = list(deadlines(command.schedule))
    if due[0].date() < clock(db).astimezone(due[0].tzinfo).date():
        raise LeanConflict("task_calendar")
    scope = json.dumps(
        [
            command.procedure_id,
            command.station.casefold(),
            (job or "").casefold(),
            number or operation.casefold(),
            (command.serial or "").casefold(),
        ]
    )
    # Bound the indexed key even for long multilingual station and operation names.
    scope_key = sha256(scope.encode()).hexdigest()
    _check_overlap(db, scope_key, command.worker_sid, due)
    key = "T" + uuid4().hex[:16].upper()
    # This is an internal audit reference. It never releases a Work Order.
    job = job or "AUDIT-" + key
    search = " ".join(
        filter(
            None,
            [
                key,
                current.title,
                command.procedure_id,
                command.station,
                job,
                operation,
                command.serial,
                command.instruction,
            ],
        )
    ).casefold()
    db.execute(
        """
        INSERT INTO companion_service.lean_task_plans
        (task_id,procedure_id,revision,title,station,worker_sid,schedule,job,operation,operation_id,
         serial,instruction,search_key,scope_key,actor_sid)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        (
            key,
            command.procedure_id,
            int(command.revision),
            current.title,
            command.station,
            command.worker_sid,
            Jsonb(command.schedule.model_dump(mode="json")),
            job,
            operation,
            number,
            command.serial,
            command.instruction,
            search,
            scope_key,
            actor.sid,
        ),
    )
    if source_language is not None:
        db.execute(
            "INSERT INTO companion_service.lean_task_quick(task_id,language) VALUES (%s,%s)",
            (key, source_language),
        )
    db.execute(
        "INSERT INTO companion_service.lean_task_dates(task_id,due_on,due_at) "
        "SELECT %s, day, due FROM unnest(%s::date[],%s::timestamptz[]) AS days(day,due)",
        (key, [value.date() for value in due], due),
    )
    return "saved", command.revision, key


def authorize_command(db, actor, command, role):
    """Re-check visibility before the journal can replay even an old receipt."""
    now = clock(db)
    row = one(db, actor, role, command, now)
    if isinstance(command, TaskChange) and command.action == "move" and approval_policy(db).sites:
        check_assignment(db, command.worker_sid, row["procedure_id"])
    if not isinstance(command, TaskChange):
        if row["assignee"] != actor.sid:
            raise LeanConflict("lean_missing")
        if row["operation_id"] is not None:
            _eligible(db, actor.sid, row["job"], row["operation"], row["operation_id"])
    return row | {"now": now}


def _check_open(row, command):
    if str(row["event"]) != command.expected_event or row["action"] in ("done", "cancelled"):
        raise LeanConflict("task_changed")


def _check_work(row, command):
    _check_open(row, command)
    if row["due_on"] > row["local_today"]:
        raise LeanConflict("task_early")
    if str(row["revision"]) != command.revision or str(row["current_revision"]) != command.expected_current:
        raise LeanConflict("task_revision")


def _event(db, actor, row, action, *, record_id=None, photo=None, reason=None, worker=None, quick=False):
    version = row["event"] + 1
    event = db.execute(
        "INSERT INTO companion_service.lean_task_events "
        "(task_id,due_on,event,action,worker_sid,actor_sid,record_id,photo,reason) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING recorded_at",
        (
            row["task_id"],
            row["due_on"],
            version,
            action,
            worker or row["assignee"],
            actor.sid,
            record_id,
            Jsonb(photo.model_dump(mode="json")) if photo else None,
            reason,
        ),
    ).fetchone()
    # A clock change during validation must roll back both the run and event.
    if quick:
        at = event["recorded_at"]
        if at > row["due_at"] or at.astimezone(ZoneInfo(row["schedule"]["zone"])).date() != row["due_on"]:
            raise LeanConflict("task_changed")
    return version


def start(db, actor, command, row):
    _check_work(row, command)
    if row["action"] == "started":
        raise LeanConflict("task_changed")
    if lean_instructions._held(db, row["procedure_id"], row["job"], row["operation"], row["operation_id"]):
        raise LeanConflict("lean_hold")
    sop_link_pause.require_current(db, row["procedure_id"], command.revision)
    version = _event(db, actor, row, "started")
    return "saved", version, row["task_id"]


def submit(db, actor, command, row):
    _check_work(row, command)
    if command.quick_complete:
        if quick_language(with_quick(db, [row])[0]) != command.language or command.serial != row["serial"]:
            raise LeanConflict("task_changed")
    else:
        if row["action"] != "started" or (row["serial"] and command.serial != row["serial"]):
            raise LeanConflict("task_changed")
        if not (command.answers or command.note or command.photo):
            raise LeanConflict("task_evidence")
    # Construct the run from the immutable assignment. A read receipt, free-standing
    # run, changed operation or client-supplied pass/fail can never close a deadline.
    run = ProcedureRecord(
        expected_context=command.expected_context,
        procedure_id=row["procedure_id"],
        revision=command.revision,
        expected_current=command.expected_current,
        language=command.language,
        action="run",
        job=row["job"],
        operation=row["operation"],
        operation_id=row["operation_id"],
        serial=command.serial,
        answers=command.answers,
        stopped=command.stopped,
        note=command.note,
    )
    lean_instructions.verify_operation(db, actor, run)
    outcome, revision, record_id = lean_instructions.record(db, actor, run)
    action = "failed" if outcome == "held" else "done"
    _event(db, actor, row, action, record_id=record_id, photo=command.photo, quick=command.quick_complete)
    return outcome, revision, record_id


def change(db, actor, command, row):
    _check_open(row, command)
    if command.action == "move":
        worker = command.worker_sid
        if worker == row["assignee"]:
            raise LeanConflict("task_employee")
        _eligible(db, worker, row["job"], row["operation"], row["operation_id"])
        check_assignment(db, worker, row["procedure_id"])
        _check_overlap(db, row["scope_key"], worker, [row["due_at"]])
        if row["action"] == "failed" and not row["resolved"]:
            raise LeanConflict("lean_hold")
        version = _event(db, actor, row, "moved", reason=command.reason, worker=worker)
        return "saved", version, row["task_id"]
    # A supervisor may withdraw unstarted work only. A late, failed, started or
    # completed check must remain in the audit, including after a series stops.
    if row["due_at"] <= row["now"] or row["action"] not in (None, "moved") or row["was_started"]:
        raise LeanConflict("task_changed")
    if command.action == "cancel":
        version = _event(db, actor, row, "cancelled", reason=command.reason)
        return "cancelled", version, row["task_id"]
    db.execute(
        """
        INSERT INTO companion_service.lean_task_events
        (task_id,due_on,event,action,worker_sid,actor_sid,reason)
        SELECT d.task_id,d.due_on,coalesce(e.event,0)+1,'cancelled',coalesce(e.worker_sid,%s),%s,%s
        FROM companion_service.lean_task_dates d
        LEFT JOIN LATERAL (
            SELECT event,action,worker_sid FROM companion_service.lean_task_events
            WHERE task_id=d.task_id AND due_on=d.due_on ORDER BY event DESC LIMIT 1
        ) e ON true
        WHERE d.task_id=%s AND d.due_on>=%s AND d.due_at>%s AND (e.action IS NULL OR e.action='moved')
          AND NOT EXISTS (SELECT 1 FROM companion_service.lean_task_events h
                          WHERE h.task_id=d.task_id AND h.due_on=d.due_on AND h.action='started')
        """,
        (row["worker_sid"], actor.sid, command.reason, row["task_id"], row["due_on"], row["now"]),
    )
    return "cancelled", row["event"] + 1, row["task_id"]
