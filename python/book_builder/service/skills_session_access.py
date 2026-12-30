"""Use the full original and amended session scope before paging, direct requests and command recovery."""

from . import skills_manuals
from .lean_values import LeanConflict
from .skills_group_values import SkillsObservation, SkillsSessionSave
from .skills_matrix_links import scope
from .skills_replacement import check_reader
from .skills_session_schema import has_skills_session_edits

_SOURCES = """
    SELECT t.target AS item FROM companion_service.skills_session_entries e
    JOIN companion_service.lean_training t USING(employee_id,skill_id,version)
    WHERE e.session_id=s.session_id
    UNION ALL
    SELECT item FROM companion_service.skills_session_entries e
    JOIN companion_service.skills_assignments a ON a.code=e.code
    JOIN companion_service.skills_courses c ON (c.course_id,c.version)=(a.course_id,a.revision)
    CROSS JOIN LATERAL jsonb_array_elements(c.course->'sections') section
    CROSS JOIN LATERAL jsonb_array_elements(section->'items') item WHERE e.session_id=s.session_id
"""
_CHANGES = """
    UNION ALL
    SELECT item FROM companion_service.skills_session_edits changes
    CROSS JOIN LATERAL jsonb_array_elements(changes.details->'subjects') item
    WHERE changes.session_id=s.session_id
"""


def visible(rights, extended):
    procedures, hidden, documents = rights
    if procedures and not hidden and documents:
        return "", ()
    clause = (
        " AND NOT EXISTS (SELECT 1 FROM (" + _SOURCES + (_CHANGES if extended else "") + ") sources "
        "WHERE (item->>'procedure_id' IS NOT NULL AND (NOT %s OR item->>'procedure_id'=ANY(%s::text[]))) "
        "OR (NOT %s AND item->>'manual' IS NOT NULL)) "
    )
    return clause, (procedures, hidden, documents)


def permitted(target, rights):
    procedures, hidden, documents = rights
    return (not target.manual or documents) and (
        not target.procedure_id or procedures and target.procedure_id not in hidden
    )


def authorize(db, actor, body):
    extended = has_skills_session_edits(db)
    observation = isinstance(body, SkillsObservation)
    if not extended and (not observation or body.session_version):
        raise LeanConflict("skills_install")
    if isinstance(body, SkillsSessionSave):
        check_reader(db, actor, {s.procedure_id for s in body.subjects if s.procedure_id})
        if any(s.manual for s in body.subjects):
            skills_manuals.require(db, actor)
    where, params = visible(scope(db, actor, None), extended)
    exists = db.execute(
        "SELECT s.group_id,s.skill_id, (true "
        + where
        + ") AS permitted FROM companion_service.skills_sessions s WHERE s.session_id=%s",
        (*params, body.session_id),
    ).fetchone()
    if not exists:
        if observation and not body.session_version:
            return
        raise LeanConflict("lean_missing")
    if not exists["permitted"] or not exists["skill_id"] or exists["group_id"] != body.group.group_id:
        raise LeanConflict("lean_missing")
    if observation and extended:
        latest = db.execute(
            "SELECT version,details FROM companion_service.skills_session_edits WHERE session_id=%s ORDER BY version DESC LIMIT 1",
            (body.session_id,),
        ).fetchone()
        if (str(latest["version"]) if latest else None) != body.session_version:
            raise LeanConflict("stale_lean")
        if latest and body.employee_id not in latest["details"]["members"]:
            raise LeanConflict("skills_preview")
