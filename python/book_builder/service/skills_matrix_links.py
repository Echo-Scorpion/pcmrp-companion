"""Matrix columns reference current approvals without issuing or copying a training record."""

from . import skills_catalog, skills_manuals
from .lean_training import _skill_name
from .lean_values import stored
from .skills_item_values import SkillsManual
from .skills_matrix_values import SkillsMatrixChoice
from .sop_access import blocked_ids
from .systems import employee_systems, require_system


def scope(db, actor, role):
    rights = employee_systems(db, actor, role or require_system(db, actor, "skills", supervise=True))
    procedures = "procedures" in rights.enabled
    hidden = blocked_ids(db, actor.sid, "procedures" in rights.supervised) if procedures else []
    return procedures, hidden, "documents" in rights.enabled


def _approved(db, keys):
    if not keys:
        return {}
    rows = db.execute(
        """
        SELECT DISTINCT ON (p.procedure_id) p.procedure_id,p.summary->>'title' AS title
        FROM companion_service.lean_procedures p JOIN companion_service.lean_reviews r USING(procedure_id,revision)
        WHERE r.outcome='approved' AND p.procedure_id=ANY(%s::text[])
          AND NOT EXISTS (SELECT 1 FROM companion_service.archived_procedures x WHERE x.procedure_id=p.procedure_id)
        ORDER BY p.procedure_id,p.revision DESC
        """,
        (list(keys),),
    )
    return {r["procedure_id"]: r["title"] for r in rows}


def _available(db, names, sources, definitions):
    # Approved SOPs and registered items can precede their first learner.
    # Never infer an item from a label supplied in a new matrix.
    requested = {item.procedure_id for d in definitions for item in d.skills if item.procedure_id}
    procedures = {key for pairs in sources.values() for key, _ in pairs if key}
    approved = _approved(db, requested | procedures)
    files = skills_manuals.current(db, {file for pairs in sources.values() for _, file in pairs if file})
    choices = {}
    for skill_id, labels in names.items():
        if len(labels) != 1:
            continue
        evidence = sources[skill_id]
        key, manual = next(iter(evidence)) if len(evidence) == 1 else (None, None)
        choices[skill_id] = SkillsMatrixChoice(
            skill_id=skill_id,
            skill=next(iter(labels.values())),
            procedure_id=key if key in approved else None,
            manual=manual if manual in files else None,
        )
    for key in sorted(requested - names.keys()):
        if key in approved:
            choices[key] = SkillsMatrixChoice(skill_id=key, skill=approved[key], procedure_id=key)
    return choices


def choices(db, actor, role, people, definitions):
    procedures, hidden, documents = scope(db, actor, role)
    names, sources, active = {}, {}, set()

    def collect(item):
        key = item["skill_id"]
        manual = stored(SkillsManual, item["manual"]) if item.get("manual") else None
        names.setdefault(key, {})[_skill_name(item["skill"])] = item["skill"]
        sources.setdefault(key, set()).add((item.get("procedure_id"), manual))

    where = (
        " WHERE (item->>'procedure_id' IS NULL OR (%s AND NOT (item->>'procedure_id'=ANY(%s::text[]))))"
        " AND (%s OR NOT (item ? 'manual'))"
    )
    fields = "item->>'skill' AS skill,item->>'procedure_id' AS procedure_id,item->'manual' AS manual "
    rows = db.execute(
        "SELECT employee_id,skill_id," + fields + "FROM ("
        "SELECT DISTINCT ON (employee_id,skill_id) employee_id,skill_id,target AS item "
        "FROM companion_service.lean_training ORDER BY employee_id,skill_id,version DESC"
        ") t" + where + " AND item->>'archived'='false'",
        (procedures, hidden, documents),
    )
    for row in rows:
        if row["employee_id"] in people:
            active.add(row["employee_id"])
            collect(row)
    # A new course can supply the skill before its first learner is assigned.
    courses = db.execute(
        "SELECT item->>'skill_id' AS skill_id," + fields + "FROM ("
        "SELECT DISTINCT ON (course_id) course FROM companion_service.skills_courses ORDER BY course_id,version DESC"
        ") c CROSS JOIN LATERAL jsonb_array_elements(course->'sections') section "
        "CROSS JOIN LATERAL jsonb_array_elements(section->'items') item "
        + where
        + " AND coalesce(course->>'archived','false')='false'",
        (procedures, hidden, documents),
    )
    for row in courses:
        collect(row)
    available, hidden_items = skills_catalog.definitions(db, actor)
    for key in hidden_items:
        names.pop(key, None)
        sources.pop(key, None)
    for key, entry in available.items():
        if key not in names:
            collect({"skill_id": key, "skill": entry.skill})
    return active, _available(db, names, sources, definitions)
