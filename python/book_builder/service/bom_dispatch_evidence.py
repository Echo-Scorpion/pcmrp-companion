"""Read immutable Dispatch snapshots through the employee's current My Work access."""

from decimal import Decimal

from .bom_editor import _digest
from .bom_workspace import reject
from .store import Forbidden


def _supervisor(db, actor):
    """Use the same two guards as dispatch_links.list_released_jobs, including when the pilot is off."""
    if actor is None:
        return None
    try:
        from .systems import employee_systems, require_system
    except ModuleNotFoundError as exc:
        if exc.name != __package__ + ".systems":
            raise
        return None
    view = db.execute("SELECT to_regclass('companion_service.dispatch_current') IS NOT NULL AS available").fetchone()
    if not view["available"]:
        return None
    try:
        role = require_system(db, actor, "dispatch")
        return "dispatch" in employee_systems(db, actor, role).supervised
    except Forbidden:
        return None


def visible_jobs(
    db, actor, parent, *, offset=0, limit=251, basis=None, line_id=None, preparation_id=None, job_ids=None
):
    """Scope in SQL. The public Dispatch list omits line assignments and per-assembly quantities."""
    supervisor = _supervisor(db, actor)
    if supervisor is None:
        return None
    filters = ["part_number=%s"]
    params = [parent]
    if not supervisor:
        filters.append("%s=ANY(assigned_sids)")
        params.append(actor.sid)
    if basis:
        filters.extend(["snapshot->'source'->>'revision'=%s", "snapshot->'source'->>'bom_fingerprint'=%s"])
        params.extend([basis.source_revision, basis.source_fingerprint])
    if job_ids:
        filters.append("job_id=ANY(%s)")
        params.append(sorted(job_ids))
    if line_id:
        filters.append(
            "EXISTS (SELECT 1 FROM jsonb_array_elements(snapshot->'route'->'operations') AS step "
            "WHERE step->'line_ids' ? %s)"
        )
        params.append(line_id)
    if preparation_id:
        filters.append("snapshot->'source'->'packet'->>'preparation_id'=%s")
        params.append(preparation_id.lower())
    return db.execute(
        "SELECT job_id,released_at,snapshot->'source' AS source,snapshot->'route' AS route,"
        "(SELECT jsonb_agg(jsonb_build_object('operation_id',step->'operation_id') ORDER BY ordinal) "
        "FROM jsonb_array_elements(progress->'operations') WITH ORDINALITY AS task(step,ordinal)) AS operations,"
        "progress->>'status' AS status,progress->>'approved_at' AS approved_at "
        "FROM companion_service.dispatch_current WHERE "
        + " AND ".join(filters)
        + " ORDER BY released_at DESC,job_id DESC LIMIT %s OFFSET %s",
        (*params, limit, offset),
    ).fetchall()


def routed_jobs(db, actor, scope, *, line_id=None, job_ids=None):
    if scope.revision:
        return []
    jobs = visible_jobs(db, actor, scope.parent_part_number, basis=scope, line_id=line_id, job_ids=job_ids) or []
    if len(jobs) > 250:
        reject(400, "bom_analysis_limit")
    return jobs


def steps_by_line(job):
    """Return the stable operation identities for the exact lines assigned to a released route."""
    route = job["route"]
    steps = route["operations"]
    progress = job["operations"]
    if len(steps) != len(progress) or any(step["operation_id"] != n for n, step in enumerate(progress, 1)):
        return {}
    fingerprint = _digest(route)
    targets = {}
    for plan, step in zip(steps, progress, strict=True):
        target = dict(
            job_id=job["job_id"],
            routing_revision=route["revision"],
            routing_fingerprint=fingerprint,
            operation_id=step["operation_id"],
            name=plan["name"],
            work_center=plan["work_center"],
            build_on=job["source"]["build_on"],
        )
        for line_id in plan.get("line_ids", ()):
            targets.setdefault(line_id, []).append(target)
    return targets


def operation_options(jobs, scope, occurrence):
    """Only a direct, captured component explicitly assigned to this step can acquire its identity."""
    if scope.revision or len(scope.occurrence_path) != 1:
        return []
    line = occurrence.line
    options = []
    for job in jobs:
        source = job["source"]
        if (
            source["part_number"] != scope.parent_part_number
            or source["revision"] != scope.source_revision
            or source["bom_fingerprint"] != scope.source_fingerprint
        ):
            continue
        component = next((c for c in source["components"] if c["line_id"] == line.line_id), None)
        if (
            not component
            or not occurrence.unit
            or component["unit"] != occurrence.unit
            or component["part_number"] != line.part_number
            or component["item_number"] != line.item_number
            or component["instruction"] != line.reference
            or Decimal(component["per_assembly"]) != Decimal(str(line.quantity))
        ):
            continue
        options.extend(steps_by_line(job).get(line.line_id, ()))
        if len(options) > 2000:
            reject(400, "bom_analysis_limit")
    return options


def routing_for(db, actor, scope, occurrence):
    if scope.revision or len(scope.occurrence_path) != 1:
        return []
    jobs = routed_jobs(db, actor, scope, line_id=occurrence.line.line_id)
    return operation_options(jobs, scope, occurrence)
