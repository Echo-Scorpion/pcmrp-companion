"""Station staffing targets and pending training dates, separate from demonstrated levels."""

from .lean_values import LeanConflict
from .skills_values import SkillsGoal


def save_goal(db, actor, command):
    key = (command.station, command.shift, command.skill_id)
    latest = db.execute(
        "SELECT version,skill FROM companion_service.skills_goals "
        "WHERE station=%s AND shift=%s AND skill_id=%s ORDER BY version DESC LIMIT 1",
        key,
    ).fetchone()
    if int(command.expected_version) != (latest["version"] if latest else 0):
        raise LeanConflict("stale_lean")
    # Never create a phantom work area or skill by typing a free-form label.
    row = db.execute(
        "SELECT t.target->>'skill' AS skill FROM companion_service.lean_training t "
        "WHERE t.target->>'station'=%s AND t.target->>'shift'=%s AND t.skill_id=%s "
        "AND t.target->>'archived'='false' AND t.version=(SELECT max(version) FROM companion_service.lean_training v "
        "WHERE v.employee_id=t.employee_id AND v.skill_id=t.skill_id) "
        "AND NOT coalesce((SELECT p.archived FROM companion_service.skills_people p "
        "WHERE p.employee_id=t.employee_id ORDER BY p.version DESC LIMIT 1),false) "
        "ORDER BY t.employee_id LIMIT 1",
        key,
    ).fetchone()
    if not row and (command.minimum or not latest):
        raise LeanConflict("lean_missing")
    version = int(command.expected_version) + 1
    db.execute(
        "INSERT INTO companion_service.skills_goals(station,shift,skill_id,skill,version,level,minimum,actor_sid) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
        (*key, (row or latest)["skill"], version, command.level, command.minimum, actor.sid),
    )
    return "saved", version, " / ".join(key)


def goals(db, query):
    # Filtering to an individual or one procedure would undercount the people on a shift.
    if query.employee_id or query.procedure_id:
        return ()
    clauses = ["true"]
    args = []
    for key in ("station", "shift", "skill_id"):
        if value := getattr(query, key):
            clauses.append(key + "=%s")
            args.append(value)
    rows = db.execute(
        "SELECT DISTINCT ON (station,shift,skill_id) station,shift,skill_id,skill,version::text AS revision,level,minimum "
        "FROM companion_service.skills_goals WHERE "
        + " AND ".join(clauses)
        + " ORDER BY station,shift,skill_id,version DESC LIMIT 3001",
        args,
    ).fetchall()
    if len(rows) > 3000:
        raise LeanConflict("skills_narrow")
    return tuple(SkillsGoal(**row) for row in rows)


def planned_dates(db, targets):
    """A date belongs to one unfinished course item on one exact target version."""
    if not targets:
        return {}
    employees = list({t.employee_id for t in targets})
    skills = list({t.skill_id for t in targets})
    rows = db.execute(
        "SELECT a.employee_id,r->>'skill_id' AS skill_id, "
        "coalesce(r->>'target_version',a.target_versions->>(r->>'skill_id'))::bigint AS target_version, "
        "(e.progress->>'planned_on')::date AS planned_on "
        "FROM companion_service.skills_assignments a "
        "JOIN LATERAL (SELECT progress FROM companion_service.skills_events WHERE code=a.code "
        "ORDER BY version DESC LIMIT 1) e ON true "
        "CROSS JOIN LATERAL jsonb_array_elements(e.progress->'results') r "
        "WHERE a.employee_id=ANY(%s::text[]) AND r->>'skill_id'=ANY(%s::text[]) "
        "AND e.progress->>'cancelled'='false' AND e.progress->>'planned_on' IS NOT NULL AND r->>'state'<>'done'",
        (employees, skills),
    )
    return {(row["employee_id"], row["skill_id"], row["target_version"]): row["planned_on"] for row in rows}
