"""Server-scoped station queues, exact traveler lookup and personal labor history."""

from .dispatch_repository import clock, employee, employees, load_job, running_job
from .dispatch_values import (
    DispatchEntry,
    DispatchJob,
    DispatchLabor,
    DispatchQueue,
    DispatchQueueItem,
    DispatchStepView,
)


def _matching_steps(row, sid, center):
    for step, plan in zip(row["progress"]["operations"], row["route"]["operations"], strict=True):
        if sid and sid not in step["worker_sids"]:
            continue
        if center and center.casefold() not in plan["work_center"].casefold():
            continue
        yield step, plan


def _queue_item(row, actor_sid, sid, center):
    priority = {"active": 0, "blocked": 1, "paused": 2, "ready": 3, "waiting": 4, "finished": 5}
    step, plan = min(
        _matching_steps(row, sid, center),
        key=lambda pair: (actor_sid not in pair[0]["active_sids"], priority[pair[0]["status"]]),
    )
    return DispatchQueueItem(
        job_id=row["job_id"],
        version=str(row["version"]),
        part_number=row["part_number"],
        revision=row["revision"],
        required_on=row["required_on"],
        reference=row["reference"],
        quantity=row["quantity"],
        unit=row["unit"],
        status=row["progress"]["status"],
        operation_id=step["operation_id"],
        operation=plan["name"],
        work_center=plan["work_center"],
        operation_status=step["status"],
        remaining=step["remaining"],
        blocker=step["blocker"],
        running=actor_sid in step["active_sids"],
    )


def queue(db, context, query, supervisor):
    sid = None if query.scope == "team" else context.actor_sid
    filters, params = [], []
    if sid:
        filters.append("%s=ANY(assigned_sids)")
        params.append(sid)
    if query.state != "all":
        filters.append("(progress->>'status'='approved')=%s")
        params.append(query.state == "approved")
    if query.packet_id:
        filters.append("packet_id=%s")
        params.append(query.packet_id)
    if query.query.strip():
        filters.append(
            "strpos(lower(concat_ws(' ',job_id,part_number,snapshot#>>'{source,demand,sales_order}',"
            "snapshot#>>'{source,demand,reference}',snapshot#>>'{source,demand,serial}')),lower(%s))>0"
        )
        params.append(query.query.strip())
    center = query.work_center.strip()
    if center:
        filters.append(
            "EXISTS (SELECT 1 FROM jsonb_array_elements(progress->'operations') AS step "
            "WHERE strpos(lower(snapshot->'route'->'operations'->((step->>'operation_id')::int-1)->>'work_center'),lower(%s))>0"
            + (" AND (step->'worker_sids') ? %s" if sid else "")
            + ")"
        )
        params.append(center)
        if sid:
            params.append(sid)
    where = " WHERE " + " AND ".join(filters) if filters else ""
    rows = db.execute(
        "SELECT job_id,version,part_number,required_on,progress,snapshot->'route' AS route,"
        "snapshot#>>'{source,quantity}' AS quantity,snapshot#>>'{source,unit}' AS unit,"
        "snapshot#>>'{source,revision}' AS revision,"
        "coalesce(snapshot#>>'{source,demand,sales_order}',snapshot#>>'{source,demand,reference}') AS reference "
        "FROM companion_service.dispatch_current"
        + where
        + " ORDER BY (%s=ANY(active_sids)) DESC,required_on,released_at,job_id LIMIT 51 OFFSET %s",
        (*params, context.actor_sid, query.offset),
    ).fetchall()
    return DispatchQueue(
        context=context,
        employee=employee(db, context.actor_sid),
        supervisor=supervisor,
        as_of=clock(db),
        running_job=running_job(db, context.actor_sid),
        items=tuple(_queue_item(row, context.actor_sid, sid, center) for row in rows[:50]),
        more=len(rows) > 50,
    )


def _step(plan, progress, originals, sid, supervisor):
    assigned = sid in progress.worker_sids
    working = sid in progress.active_sids
    resume = assigned and (sid in progress.paused_sids or bool(progress.blocker))
    active_count = len(progress.active_sids)
    if not supervisor:
        progress = progress.model_copy(update={"worker_sids": (), "active_sids": (), "paused_sids": ()})
    return DispatchStepView(
        name=plan.name,
        work_center=plan.work_center,
        depends_on=plan.depends_on,
        instruction=plan.instruction,
        line_ids=plan.line_ids,
        progress=progress,
        original_workers=tuple(originals[s] for s in plan.worker_sids) if supervisor else (),
        assigned=assigned,
        working=working,
        can_resume=resume,
        active_count=active_count,
    )


def _history(ledger, sid, supervisor, before_version):
    """An operator can audit their own time, including a stop recorded by someone else."""
    upper = min(int(before_version), ledger.version + 1) if before_version else ledger.version + 1
    lower = max(2, upper - 80)
    decisions = {
        e.action.request_version: e.action.kind
        for e in ledger.events
        if e.action.kind in ("accept", "reject", "withdraw")
    }
    entries = tuple(
        DispatchEntry(
            version=e.version,
            actor=e.actor,
            at=e.at,
            action=e.action,
            effective_output=ledger.output_at(e.version),
            decision=decisions.get(e.version),
        )
        for e in reversed(ledger.events[lower - 2 : max(0, upper - 2)])
        if supervisor or (e.actor.sid == sid and e.action.kind != "assign")
    )
    sessions = tuple(
        DispatchLabor(
            operation_id=s.operation_id,
            employee=s.employee,
            phase=s.phase,
            started_at=s.started_at,
            ended_at=s.ended_at,
            stop_version=s.stop_version,
            worked_seconds=int(s.duration.total_seconds()),
        )
        for s in reversed(ledger.sessions)
        if lower <= int(s.stop_version) < upper and (supervisor or s.employee.sid == sid)
    )
    return entries, sessions, str(lower) if lower > 2 else None


def traveler_qr(job_id):
    """Encode just the public lookup text. Keep it readable when optional QR support is absent."""
    try:
        from reportlab.graphics.barcode import qrencoder
    except ImportError:
        return ()
    code = qrencoder.QRCode(None, qrencoder.QRErrorCorrectLevel.M)
    code.addData(job_id)
    code.make()
    return tuple("".join("1" if on else "0" for on in row) for row in code.modules)


def detail(db, context, query, supervisor):
    sid = context.actor_sid
    snapshot, ledger = load_job(db, query.job_id, sid, supervisor)
    as_of = clock(db)
    progress = ledger.progress(as_of)
    originals = {person.sid: person for person in snapshot.employees}
    operations = tuple(
        _step(plan, step, originals, sid, supervisor)
        for plan, step in zip(snapshot.route.operations, progress.operations, strict=True)
    )
    entries, sessions, earlier = _history(ledger, sid, supervisor, query.before_version)
    return DispatchJob(
        context=context,
        job_id=query.job_id,
        employee=employee(db, sid),
        before_version=query.before_version,
        version=str(ledger.version),
        supervisor=supervisor,
        as_of=as_of,
        status=progress.status,
        released_by=snapshot.released_by.name,
        released_at=ledger.released_at,
        finished_at=progress.finished_at,
        approved_at=progress.approved_at,
        pending_version=progress.pending_version,
        source=snapshot.source,
        routing_revision=snapshot.route.revision,
        operations=operations,
        employees=employees(db) if supervisor else (),
        timing=progress.timing,
        events=entries,
        sessions=sessions,
        earlier=earlier,
        qr_rows=traveler_qr(query.job_id),
    )
