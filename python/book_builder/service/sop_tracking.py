"""A proposed schedule belongs to one draft until the final supervisor signs."""

import json
from hashlib import sha256

from . import sop_access, sop_sites
from .history_names import history_names
from .lean_procedures import SopTracking, SopTrackingReview
from .lean_task_store import clock
from .lean_task_values import TaskAssignment, deadlines
from .lean_values import LeanConflict, stored
from .sop_scope import normalized, subject_keys
from .sop_site_values import root
from .sop_values import SopPerson


def _saved(db, key, revision):
    row = db.execute(
        "SELECT summary->'_tracking' AS plan FROM companion_service.lean_procedures "
        "WHERE procedure_id=%s AND revision=%s",
        (key, int(revision)),
    ).fetchone()
    return stored(SopTracking, row["plan"]) if row and row["plan"] else None


def _check(db, plan, content):
    first = next(deadlines(plan.schedule))
    if first.date() < clock(db).astimezone(first.tzinfo).date():
        raise LeanConflict("task_calendar")
    workers = set(plan.worker_sids)
    keys = {content.procedure_id, *(step.link.procedure_id for step in content.steps if step.link)}
    if sop_access.missing_permissions(db, keys, workers):
        raise LeanConflict("task_employee")
    # In addition to existing releases, check the new folder and tags. The final
    # assignment rechecks ordinary reader access after publication in the same transaction.
    policy = sop_access.approval_policy(db)
    sites = sop_sites.load(db, policy)
    folder = root(content.folder)
    proposed = set(subject_keys(content.tags, content.folder))
    for sid, supervisor in sop_access._active_access(db, workers).items():
        if sites and folder not in sites.allowed(sid, supervisor):
            raise LeanConflict("task_employee")
        if supervisor:
            continue
        if sites and (limit := sites.reader_limits.get((folder, sid))) and proposed.isdisjoint(limit):
            raise LeanConflict("task_employee")
        if any(
            (not group.site or normalized(group.site) == folder)
            and sid not in group.members
            and not proposed.isdisjoint(group.keys())
            for group in policy.groups
        ):
            raise LeanConflict("task_employee")


def for_save(db, command, content):
    # Keep proposals on edits, including those from older workstations. Existing
    # released assignments continue in Track tasks and must never be replayed.
    pending = command.expected_status in {"draft", "reviewing", "returned"}
    plan = command.tracking
    if not plan and pending:
        plan = _saved(db, content.procedure_id, command.expected_revision)
    if command.clear_tracking:
        if not plan:
            raise LeanConflict("task_changed")
        return None
    if plan:
        _check(db, plan, content)
        return plan.model_dump(mode="json")
    return None


def preview(db, key, revision, raw):
    if not raw:
        return None
    plan = stored(SopTracking, raw)
    names = history_names(db, plan.worker_sids)
    workers = tuple(SopPerson(sid=sid, name=names.get(sid)) for sid in plan.worker_sids)
    dates = [instant.isoformat() for instant in deadlines(plan.schedule)]
    binding = [key, revision, raw, [person.name for person in workers], dates]
    confirmation = sha256(json.dumps(binding, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return SopTrackingReview(
        workers=workers,
        schedule=plan.schedule,
        instruction=plan.instruction,
        checks_per_worker=len(dates),
        confirmation=confirmation,
    )


def confirmed(db, command, content):
    plan = _saved(db, command.procedure_id, command.revision)
    if not plan:
        if command.reviewed_tracking:
            raise LeanConflict("task_changed")
        return None
    opinion = preview(db, command.procedure_id, command.revision, plan.model_dump(mode="json"))
    if command.reviewed_tracking != opinion.confirmation:
        raise LeanConflict("task_changed")
    _check(db, plan, content)
    return plan


def activate(db, actor, command, content):
    from .lean_tasks import assign

    # One reviewed immutable edition, one transaction and one command receipt.
    # A duplicate date, hold or revoked worker aborts the release and all dates.
    if not command.reviewed_tracking:
        return
    plan = confirmed(db, command, content)
    for sid in plan.worker_sids:
        assignment = TaskAssignment(
            expected_context=command.expected_context,
            procedure_id=content.procedure_id,
            revision=command.revision,
            worker_sid=sid,
            station=content.station,
            schedule=plan.schedule,
            instruction=plan.instruction,
        )
        assign(db, actor, assignment)
