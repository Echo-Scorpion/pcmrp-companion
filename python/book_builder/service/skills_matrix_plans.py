"""Individual matrix appointments on the same immutable versions as shared results."""

from datetime import date
from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch
from .lean_values import LeanConflict

_SCHEMA = """
CREATE TABLE companion_service.skills_plan_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.skills_matrix_plans (
    employee_id text NOT NULL,
    skill_id text NOT NULL,
    version bigint NOT NULL,
    matrix_id text NOT NULL,
    planned_on date,
    PRIMARY KEY (employee_id,skill_id,version,matrix_id),
    FOREIGN KEY (employee_id,skill_id,version)
        REFERENCES companion_service.lean_training(employee_id,skill_id,version)
);
CREATE TABLE companion_service.skills_course_managers (
    course_id text NOT NULL,
    revision bigint NOT NULL,
    manager_sid text NOT NULL REFERENCES companion_service.principals(sid),
    PRIMARY KEY (course_id,revision),
    FOREIGN KEY (course_id,revision) REFERENCES companion_service.skills_courses(course_id,version)
);
"""
_DIGEST = sha256(_SCHEMA.encode()).hexdigest()


def installed(db):
    row = db.execute(
        "SELECT to_regclass('companion_service.skills_plan_schema') AS receipt,"
        "to_regclass('companion_service.skills_matrix_plans') AS items,"
        "to_regclass('companion_service.skills_course_managers') AS managers"
    ).fetchone()
    receipt, items, managers = row.values() if isinstance(row, dict) else row
    if bool(receipt) != bool(items) or bool(items) != bool(managers):
        raise EnrollmentMismatch("Incomplete training appointment storage")
    return bool(receipt)


def _verified(db):
    if not db.execute(
        "SELECT 1 FROM companion_service.skills_plan_schema WHERE singleton AND sql_sha256=%s", (_DIGEST,)
    ).fetchone():
        raise EnrollmentMismatch("Different training appointment schema")


def install(db, role):
    if installed(db):
        _verified(db)
        return False
    db.execute(_SCHEMA)
    db.execute("INSERT INTO companion_service.skills_plan_schema VALUES (true,%s)", (_DIGEST,))
    runtime = sql.Identifier(role)
    db.execute(sql.SQL("GRANT SELECT ON companion_service.skills_plan_schema TO {}").format(runtime))
    db.execute(sql.SQL("GRANT SELECT, INSERT ON companion_service.skills_matrix_plans TO {}").format(runtime))
    db.execute(sql.SQL("GRANT SELECT, INSERT ON companion_service.skills_course_managers TO {}").format(runtime))
    return True


def verify(db):
    if not installed(db):
        return
    _verified(db)
    for name in ("skills_plan_schema", "skills_matrix_plans", "skills_course_managers"):
        writable = name != "skills_plan_schema"
        if not db.execute(
            "SELECT 1 FROM (SELECT %s::regclass AS r) t WHERE has_table_privilege(r,'SELECT') "
            "AND has_table_privilege(r,'INSERT')=%s AND has_any_column_privilege(r,'INSERT')=%s "
            "AND NOT has_any_column_privilege(r,'UPDATE') AND NOT has_table_privilege(r,'DELETE') "
            "AND NOT has_table_privilege(r,'TRUNCATE')",
            ("companion_service." + name, writable, writable),
        ).fetchone():
            raise EnrollmentMismatch("Unexpected training appointment privileges")


def dates(db, records):
    """Look up only the exact versions in an authorized page. NULL explicitly clears a shared date."""
    keys = [
        (r.target.employee_id, r.target.skill_id, int(r.version))
        for r in records
        if not r.target.archived and r.planned_on == r.target.planned_on
    ]
    return _dates(db, keys)


def _dates(db, keys):
    if not keys or not installed(db):
        return {}
    result = {}
    for row in db.execute(
        "SELECT p.* FROM unnest(%s::text[], %s::text[], %s::bigint[]) AS w(employee_id,skill_id,version) "
        "JOIN companion_service.skills_matrix_plans p USING(employee_id,skill_id,version)",
        tuple(map(list, zip(*keys, strict=True))),
    ):
        result.setdefault((row["employee_id"], row["skill_id"]), {})[row["matrix_id"]] = row["planned_on"]
    return result


def for_assignment(db, actor, targets):
    """A course replaces all dates. Reuse its confirmation even if only one matrix has an appointment."""
    from . import skills_catalog, skills_matrix_links, skills_register
    from .lean_skills import SkillTarget
    from .lean_values import stored

    scoped = _dates(db, [(*pair, row["version"]) for pair, row in targets.items() if not row["target"]["archived"]])
    if not scoped:
        return {}
    subjects = {pair: stored(SkillTarget, targets[pair]["target"]) for pair in scoped}
    procedures, restricted, _ = skills_matrix_links.scope(db, actor, None)
    _, rejected = skills_catalog.definitions(db, actor)
    matrices, hidden = skills_register._matrix_index(db, subjects, rejected, restricted, procedures)
    if hidden:
        raise LeanConflict("lean_missing")
    first = {}
    for pair, times in scoped.items():
        available = [times[key] for key, *_ in matrices[pair] if times.get(key)]
        if available:
            first[pair] = min(available)
    return first


def projected(db, records, definitions, *, selected=None):
    """Dashboard responses may include several matrices. Never disclose a hidden matrix ID."""
    plans = dates(db, records)
    if not plans:
        return records
    visible = {d.matrix_id: (set(d.employees), {i.skill_id for i in d.skills}) for d in definitions}
    rows = []
    for row in records:
        pair = row.target.employee_id, row.target.skill_id
        scoped = {
            key: day
            for key, day in plans.get(pair, {}).items()
            if key in visible and pair[0] in visible[key][0] and pair[1] in visible[key][1]
        }
        if scoped:
            changes = {"matrix_plans": scoped}
            if selected:
                changes["planned_on"] = scoped.get(selected, row.planned_on)
            row = row.model_copy(update=changes)
        rows.append(row)
    return tuple(rows)


def append(db, target, version, *, matrix_id=None, planned_on: date | None = None):
    """Carry dates through unrelated target edits. Shared re-bookings intentionally start a new set."""
    if version < 2 or target.archived:
        return
    if not installed(db):
        if matrix_id:
            raise LeanConflict("skills_install")
        return
    params = (target.employee_id, target.skill_id, version - 1)
    if (
        target.due_on
        and db.execute(
            "SELECT 1 FROM companion_service.skills_matrix_plans WHERE employee_id=%s AND skill_id=%s AND version=%s "
            "AND matrix_id IS DISTINCT FROM %s AND planned_on>%s LIMIT 1",
            (*params, matrix_id, target.due_on),
        ).fetchone()
    ):
        raise LeanConflict("skills_date")
    db.execute(
        "INSERT INTO companion_service.skills_matrix_plans(employee_id,skill_id,version,matrix_id,planned_on) "
        "SELECT employee_id,skill_id,version+1,matrix_id,planned_on FROM companion_service.skills_matrix_plans "
        "WHERE employee_id=%s AND skill_id=%s AND version=%s AND matrix_id IS DISTINCT FROM %s",
        (*params, matrix_id),
    )
    if matrix_id and planned_on != target.planned_on:
        db.execute(
            "INSERT INTO companion_service.skills_matrix_plans(employee_id,skill_id,version,matrix_id,planned_on) "
            "VALUES (%s,%s,%s,%s,%s)",
            (target.employee_id, target.skill_id, version, matrix_id, planned_on),
        )
