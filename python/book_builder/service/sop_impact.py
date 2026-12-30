"""One signed forecast of visible follow-up, without releasing or moving work."""

from datetime import datetime
from typing import Literal

from . import lean_task_store, lean_training
from .api_contract import Revision
from .dispatch_values import OperationId
from .history_names import history_names
from .lean_instructions import _latest
from .lean_procedures import Language, ProcedureStatus
from .lean_skills import SkillCoverage, SkillsQuery
from .lean_task_values import TaskDate, TaskId, TaskZone
from .lean_values import LeanBody, LeanConflict, LeanDate, LeanId, LeanLabel, LeanOffset, LeanResponse
from .policy_values import Identity, Model
from .skills_schema import has_skills
from .sop_copies import _available
from .sop_copy_values import CopyId
from .systems import employee_systems

_PAGE = 20
_Section = Literal["parents", "copies", "tasks", "training", "courses"]


class SopImpactQuery(LeanBody):
    procedure_id: LeanId
    revision: Revision
    parent_offset: LeanOffset = 0
    copy_offset: LeanOffset = 0
    task_offset: LeanOffset = 0
    training_offset: LeanOffset = 0
    course_offset: LeanOffset = 0


class ImpactParent(Model):
    procedure_id: LeanId
    revision: Revision
    title: LeanLabel
    station: LeanLabel
    status: Literal["approved", "draft", "reviewing"]
    references: tuple[Revision, ...]


class ImpactCopy(Model):
    copy_id: CopyId
    procedure_id: LeanId
    revision: Revision
    location: LeanLabel
    language: Language
    status: Literal["placed", "issued"]


class ImpactTask(Model):
    task_id: TaskId
    revision: Revision
    due_on: TaskDate
    due_at: datetime
    zone: TaskZone
    worker: str
    station: LeanLabel
    job: LeanLabel | None
    operation: Identity | None
    operation_id: OperationId | None
    missed: bool
    was_started: bool
    held: bool
    recheck: bool


class ImpactCourse(Model):
    employee_id: LeanId
    employee: LeanLabel
    title: LeanLabel
    course_id: LeanId
    revision: Revision
    due_on: LeanDate | None
    code: str


class SopImpact(LeanResponse):
    now: datetime
    procedure_id: LeanId
    revision: Revision
    status: ProcedureStatus
    current: Revision | None
    requires_reverification: bool
    parents: tuple[ImpactParent, ...]
    copies: tuple[ImpactCopy, ...]
    tasks: tuple[ImpactTask, ...]
    training: tuple[SkillCoverage, ...] | None
    courses: tuple[ImpactCourse, ...] | None
    more: tuple[_Section, ...]


# Find direct uses of the exact procedure through the indexed list of children.
# A parent can pin different editions of the same child on different steps.
_LINKS = """
    WITH dependencies AS (
        SELECT s.procedure_id, s.revision, p.summary, array_agg(DISTINCT
            step->'link'->>'revision' ORDER BY step->'link'->>'revision') AS refs
        FROM companion_service.sop_read_subjects s
        JOIN companion_service.lean_procedures p USING(procedure_id,revision)
        CROSS JOIN LATERAL jsonb_array_elements(p.content->'steps') AS step
        WHERE s.children @> ARRAY[%(id)s]::text[]
          AND step->'link'->>'procedure_id'=%(id)s
          AND (step->'link'->>'revision')::bigint<%(revision)s
        GROUP BY s.procedure_id, s.revision, p.summary
    )
"""
_PARENTS = (
    _LINKS
    + """
    , latest AS (
        SELECT DISTINCT ON (procedure_id) procedure_id, revision
        FROM companion_service.lean_procedures ORDER BY procedure_id, revision DESC
    ), parents AS (
        SELECT * FROM dependencies
        UNION ALL
        -- Only approved instructions enter the operator index. Inspect the
        -- latest unpublished drafts separately for this supervisor view.
        SELECT p.procedure_id,p.revision,p.summary,array_agg(DISTINCT
            step->'link'->>'revision' ORDER BY step->'link'->>'revision') AS refs
        FROM latest JOIN companion_service.lean_procedures p USING(procedure_id,revision)
        CROSS JOIN LATERAL jsonb_array_elements(p.content->'steps') AS step
        WHERE NOT EXISTS (SELECT 1 FROM companion_service.sop_read_subjects s
                          WHERE s.procedure_id=p.procedure_id AND s.revision=p.revision)
          AND step->'link'->>'procedure_id'=%(id)s
          AND (step->'link'->>'revision')::bigint<%(revision)s
        GROUP BY p.procedure_id,p.revision,p.summary
    )
    SELECT d.procedure_id,d.revision::text AS revision,summary->>'title' AS title,
           summary->>'station' AS station,coalesce(r.outcome,'draft') AS status,d.refs AS references
    FROM parents d
    LEFT JOIN LATERAL (
       SELECT outcome FROM companion_service.lean_reviews
       WHERE procedure_id=d.procedure_id AND revision=d.revision ORDER BY ordinal DESC LIMIT 1
    ) r ON true
    WHERE NOT d.procedure_id=ANY(%(restricted_procedures)s::text[])
    AND ((r.outcome='approved' AND d.revision=(
      SELECT max(revision) FROM companion_service.lean_reviews
      WHERE procedure_id=d.procedure_id AND outcome='approved'
    )) OR coalesce(r.outcome,'draft') IN ('draft','reviewing'))
    ORDER BY d.procedure_id,d.revision DESC LIMIT 21 OFFSET %(offset)s
"""
)
_PAPER = (
    _LINKS
    + """
    SELECT c.copy_id,c.procedure_id,c.revision::text AS revision,c.location,c.language,e.action AS status
    FROM companion_service.sop_copies c
    JOIN LATERAL (SELECT action FROM companion_service.sop_copy_events
              WHERE copy_id=c.copy_id ORDER BY version DESC LIMIT 1) e ON true
    LEFT JOIN dependencies d USING(procedure_id,revision)
    WHERE e.action<>'withdrawn'
        AND NOT c.procedure_id=ANY(%(restricted_procedures)s::text[])
        AND ((c.procedure_id=%(id)s AND c.revision<%(revision)s) OR d.procedure_id IS NOT NULL)
    ORDER BY c.location,c.copy_id LIMIT 21 OFFSET %(offset)s
"""
)
_DATES = (
    lean_task_store._TASKS.format(where="AND p.procedure_id=%(id)s AND p.revision<%(revision)s")
    + """
    SELECT procedure_id,task_id,revision::text AS revision,due_on,due_at,schedule->>'zone' AS zone,
           assignee,station,job,operation,operation_id,missed,was_started,
           coalesce(action='failed' AND NOT resolved, false) AS held,
           coalesce(action='failed' AND resolved, false) AS recheck
    FROM tasks WHERE pending ORDER BY due_at,task_id LIMIT 21 OFFSET %(offset)s
"""
)
_COURSES = """
    SELECT a.employee_id,assigned.employee,c.course->>'title' AS title,a.course_id,
           a.revision::text AS revision,(e.progress->>'due_on')::date AS due_on,a.code
    FROM companion_service.skills_assignments a
    JOIN companion_service.skills_courses c ON c.course_id=a.course_id AND c.version=a.revision
    JOIN companion_service.skills_people assigned
      ON assigned.employee_id=a.employee_id AND assigned.version=a.employee_version
    JOIN LATERAL (SELECT archived FROM companion_service.skills_people
                  WHERE employee_id=a.employee_id ORDER BY version DESC LIMIT 1) p ON true
    JOIN LATERAL (SELECT progress FROM companion_service.skills_events
                  WHERE code=a.code ORDER BY version DESC LIMIT 1) e ON true
    WHERE NOT p.archived AND NOT coalesce((e.progress->>'cancelled')::boolean,false)
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(c.course->'sections') AS section
          CROSS JOIN LATERAL jsonb_array_elements(section->'items') AS item
          JOIN LATERAL jsonb_array_elements(e.progress->'results') AS attempt
            ON attempt->>'skill_id'=item->>'skill_id'
        WHERE item->>'procedure_id'=%(id)s AND (item->>'procedure_revision')::bigint<%(revision)s
          AND attempt->>'state'<>'done'
      )
    ORDER BY due_on,a.employee_id,a.code LIMIT 21 OFFSET %(offset)s
"""


def impact(db, actor, query, role):
    _available(db)
    approved = _latest(db, query.procedure_id, approved=True)
    latest = _latest(db, query.procedure_id)
    selected = approved if approved and approved.revision == query.revision else latest
    if not selected or selected.revision != query.revision or selected.status == "returned":
        raise LeanConflict("stale_lean")
    now = lean_task_store.clock(db)
    params = lean_task_store._scope(db, actor, role, now) | {"id": query.procedure_id, "revision": int(query.revision)}
    more = []

    def limited(name, rows):
        if len(rows) > _PAGE:
            more.append(name)
        return tuple(rows[:_PAGE])

    def page(name, statement, offset):
        return limited(name, db.execute(statement, params | {"offset": offset}).fetchall())

    parents = page("parents", _PARENTS, query.parent_offset)
    for row in parents:
        row["references"] = tuple(sorted(row["references"], key=int))
    copies = page("copies", _PAPER, query.copy_offset)
    tasks = tuple(lean_task_store.with_holds(db, page("tasks", _DATES, query.task_offset)))
    names = history_names(db, [row["assignee"] for row in tasks])
    for row in tasks:
        del row["procedure_id"]
        row["held"] = row.pop("operation_held") or row["held"]
        row["worker"] = names.get(row.pop("assignee")) or "Assigned employee"

    training = courses = None
    if "skills" in employee_systems(db, actor, role).supervised and has_skills(db):
        # Use the same active employee and reassessment rules as the live matrix.
        target_query = SkillsQuery(expected_context=query.expected_context, offset=query.training_offset)
        coverage = lean_training.coverage(db, actor, target_query, role, procedure_id=query.procedure_id)
        training = limited("training", coverage["items"])
        courses = page("courses", _COURSES, query.course_offset)

    return {
        "now": now,
        "procedure_id": query.procedure_id,
        "revision": query.revision,
        "status": selected.status,
        "current": approved.revision if approved else None,
        "requires_reverification": selected.requires_reverification,
        "parents": parents,
        "copies": copies,
        "tasks": tasks,
        "training": training,
        "courses": courses,
        "more": tuple(more),
    }
