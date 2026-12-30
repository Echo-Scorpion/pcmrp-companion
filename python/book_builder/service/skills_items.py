"""Change one active training item under the same lock as courses and targets."""

import json
from hashlib import sha256

from . import skills_courses, skills_manuals
from .lean_instructions import approved_versions
from .lean_skills import SkillTarget
from .lean_training import _append, _check_identity, _skill_name
from .lean_values import LeanConflict, stored
from .skills_item_values import SkillsItemCourse, SkillsItemPreview, SkillsItemSave
from .skills_replacement import check_reader
from .skills_values import SkillsCourse, SkillsCourseSave
from .sop_access import blocked_ids
from .systems import employee_systems, require_system

__all__ = ["SkillsItemSave", "authorize", "preview", "save"]

_TARGETS = """
WITH latest AS (
    SELECT DISTINCT ON (employee_id) employee_id,skill_id,version,target
    FROM companion_service.lean_training WHERE skill_id=%s ORDER BY employee_id,version DESC
)
SELECT t.*,p.version AS profile,
    EXISTS (SELECT 1 FROM companion_service.lean_training a
        WHERE a.employee_id=t.employee_id AND a.skill_id=t.skill_id AND a.assessment IS NOT NULL) AS assessed,
    EXISTS (SELECT 1 FROM companion_service.skills_assignments a
        JOIN LATERAL (SELECT progress FROM companion_service.skills_events WHERE code=a.code
            ORDER BY version DESC LIMIT 1) e ON true
        CROSS JOIN LATERAL jsonb_array_elements(e.progress->'results') r
        WHERE a.employee_id=t.employee_id AND r->>'skill_id'=t.skill_id
            AND e.progress->>'cancelled'='false' AND r->>'state'<>'done') AS busy
FROM latest t LEFT JOIN LATERAL (
    SELECT version,archived FROM companion_service.skills_people
    WHERE employee_id=t.employee_id ORDER BY version DESC LIMIT 1
) p ON true
WHERE t.target->>'archived'='false' AND NOT coalesce(p.archived,false)
ORDER BY t.employee_id
"""

_COURSES = """
SELECT * FROM (
    SELECT DISTINCT ON (course_id) course_id,version,course FROM companion_service.skills_courses
    ORDER BY course_id,version DESC
) c WHERE c.course->>'archived'='false' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(c.course->'sections') section,
    jsonb_array_elements(section->'items') item WHERE item->>'skill_id'=%s
) ORDER BY course_id
"""


def authorize(db, actor, link):
    """Refresh the grants on old and new sources before looking up a recovered command."""
    check_reader(
        db,
        actor,
        {key for key in (link.previous_procedure_id, link.procedure.procedure_id if link.procedure else None) if key},
    )
    if link.manual or link.previous_manual:
        skills_manuals.require(db, actor)


def _matches(item, link):
    return (
        item.skill_id == link.skill_id
        and _skill_name(item.skill) == _skill_name(link.skill)
        and item.procedure_id == link.previous_procedure_id
        and item.manual == link.previous_manual
    )


def _courses(db, actor, link, changes):
    role = require_system(db, actor, "skills", supervise=True)
    access = employee_systems(db, actor, role)
    procedures = "procedures" in access.enabled
    denied = set(blocked_ids(db, actor.sid, "procedures" in access.supervised)) if procedures else set()
    result = []
    for row in db.execute(_COURSES, (link.skill_id,)):
        course = stored(SkillsCourse, row["course"])
        # Match the catalogue visibility for the whole course. A restricted sibling lesson
        # must not expose its course ID, affect counts, or be edited through this action.
        if any(item.procedure_id and (not procedures or item.procedure_id in denied) for item in course.items):
            continue
        if "documents" not in access.enabled and skills_manuals.attached(course):
            continue
        parts = []
        for section in course.sections:
            items = tuple(item.model_copy(update=changes) if _matches(item, link) else item for item in section.items)
            parts.append(section.model_copy(update={"items": items}))
        revised = course.model_copy(update={"sections": tuple(parts)})
        if revised == course:
            continue
        skills_courses._validate(db, actor, revised)
        result.append((revised, row["version"]))
        if len(result) > 100:
            raise LeanConflict("skills_narrow")
    return result


def _plan(db, actor, link):
    authorize(db, actor, link)
    if link.manual:
        skills_manuals.verify(db, actor, {link.manual})
    else:
        version = approved_versions(db, [link.procedure.procedure_id]).get(link.procedure.procedure_id)
        if not version or version.current != link.procedure.revision:
            raise LeanConflict("skills_revision")
    changes = {"procedure_id": link.procedure.procedure_id if link.procedure else None, "manual": link.manual}
    courses = _courses(
        db, actor, link, changes | {"procedure_revision": link.procedure.revision if link.procedure else None}
    )
    targets = []
    if not link.procedure or link.procedure.procedure_id != link.previous_procedure_id:
        for row in db.execute(_TARGETS, (link.skill_id,)):
            target = stored(SkillTarget, row["target"])
            if _matches(target, link):
                targets.append((target.model_copy(update=changes), row))
                if len(targets) > 3000:
                    raise LeanConflict("skills_narrow")
    if not courses and not targets:
        raise LeanConflict("stale_lean")
    snapshot = [
        actor.sid,
        link.model_dump(mode="json"),
        [(course.course_id, version) for course, version in courses],
        [(target.employee_id, row["version"], row["profile"], row["busy"]) for target, row in targets],
    ]
    result = SkillsItemPreview(
        link=link,
        targets=len(targets),
        assessed=sum(row["assessed"] for _, row in targets),
        open_assignments=sum(row["busy"] for _, row in targets),
        courses=tuple(SkillsItemCourse(course_id=c.course_id, title=c.title, revision=str(v)) for c, v in courses),
        preview=sha256(json.dumps(snapshot, sort_keys=True, separators=(",", ":")).encode()).hexdigest(),
    )
    return result, courses, targets


def preview(db, actor, link):
    return _plan(db, actor, link)[0]


def save(db, actor, command):
    result, courses, targets = _plan(db, actor, command.link)
    if command.preview != result.preview:
        raise LeanConflict("skills_preview")
    if result.open_assignments:
        raise LeanConflict("skills_open_course")
    for course, version in courses:
        skills_courses.save(
            db,
            actor,
            SkillsCourseSave(expected_context=command.expected_context, expected_version=str(version), course=course),
            reviewed_link=True,
        )
    if targets:
        _check_identity(db, targets[0][0])
    for target, row in targets:
        _append(db, actor, target, row["version"] + 1)
    return "saved", (command.link.procedure or command.link.manual).revision, command.link.skill_id
