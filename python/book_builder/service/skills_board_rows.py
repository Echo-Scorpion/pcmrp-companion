"""Build one bounded team view. Private evidence, contacts and employee IDs never enter the public response."""

from dataclasses import dataclass
from datetime import datetime

from . import lean_training, skills_matrix, sop_access
from .lean_instructions import approved_versions
from .lean_skills import Assessment, SkillTarget, skill_gaps
from .lean_values import LeanConflict, stored
from .skills_board_values import BoardCell, BoardMember, BoardSubject, PostedMatrix
from .skills_matrix_values import SkillsMatrixDefinition
from .skills_station import training_origin


@dataclass
class Snapshot:
    definition: SkillsMatrixDefinition
    version: str
    people: dict
    records: dict
    approvals: dict
    policy_version: int
    skills_version: int


def _profiles(db, employees):
    # Legacy targets can exist without a roster entry. Prefer the current explicit profile,
    # including an archive marker, over any copy of its name on an older target.
    rows = db.execute(
        """
      WITH profiles AS (
        SELECT DISTINCT ON(employee_id) employee_id,employee,archived,version,account_sid
        FROM companion_service.skills_people
        WHERE employee_id=ANY(%s::text[]) ORDER BY employee_id,version DESC
      )
      SELECT * FROM profiles UNION ALL
      (SELECT DISTINCT ON(employee_id) employee_id,target->>'employee',false,0,NULL
       FROM companion_service.lean_training
       WHERE employee_id=ANY(%s::text[]) AND employee_id NOT IN (SELECT employee_id FROM profiles)
       ORDER BY employee_id,recorded_at DESC,skill_id,version DESC)
      """,
        (list(employees), list(employees)),
    )
    return {r["employee_id"]: r for r in rows if not r["archived"]}


def _records(db, definition):
    rows = db.execute(
        """
      WITH current AS (
        SELECT DISTINCT ON(employee_id,skill_id) employee_id,skill_id,target,version
        FROM companion_service.lean_training
        WHERE employee_id=ANY(%s::text[]) AND skill_id=ANY(%s::text[])
        ORDER BY employee_id,skill_id,version DESC
      )
      SELECT t.*,a.assessed_skill,a.evidence
      FROM current t LEFT JOIN LATERAL (
         SELECT target->>'skill' AS assessed_skill, assessment - 'original' - 'signatures' - 'certificate' AS evidence
         FROM companion_service.lean_training e WHERE e.employee_id=t.employee_id AND e.skill_id=t.skill_id
         AND e.assessment IS NOT NULL ORDER BY e.version DESC LIMIT 1
      ) a ON true WHERE t.target->>'archived'='false'
    """,
        (list(definition.employees), [s.skill_id for s in definition.skills]),
    )
    return {(r["employee_id"], r["skill_id"]): r for r in rows}


def snapshot(db, matrix_id, version):
    current = skills_matrix._row(db, matrix_id)
    if not current or current["version"] != int(version) or current["definition"]["archived"]:
        raise LeanConflict("stale_lean")
    definition = stored(SkillsMatrixDefinition, current["definition"])
    members = _profiles(db, definition.employees)
    if not members:
        raise LeanConflict("lean_missing")
    records = _records(db, definition)
    access, policy = sop_access.tag_policy(db)
    if policy.sites:
        raise LeanConflict("lean_missing")
    latest = db.execute(
        "SELECT revision, mode FROM companion_service.system_changes WHERE system_id='skills' ORDER BY revision DESC LIMIT 1"
    ).fetchone()
    if not latest or latest["mode"] == "off":
        raise LeanConflict("lean_missing")
    # A role-restricted instruction can provide the name of the selected subject
    # even before anyone on this team has recorded a grade.
    choices = [s.skill_id for s in definition.skills]
    keys = {r["target"]["procedure_id"] for r in records.values() if r["target"].get("procedure_id")}
    # Even a column with no training history can name a protected instruction.
    keys.update(s.procedure_id for s in definition.skills if getattr(s, "procedure_id", None))
    links = db.execute(
        """
      WITH c AS (
        SELECT DISTINCT ON(course_id) course FROM companion_service.skills_courses ORDER BY course_id,version DESC
      ), t AS (
        SELECT DISTINCT ON(employee_id,skill_id) target FROM companion_service.lean_training
        WHERE skill_id=ANY(%s::text[]) ORDER BY employee_id,skill_id,version DESC
      )
      SELECT DISTINCT item->>'procedure_id' AS linked, item ? 'manual' AS managed FROM c
        CROSS JOIN LATERAL jsonb_array_elements(course->'sections') section
        CROSS JOIN LATERAL jsonb_array_elements(section->'items') item
        WHERE coalesce(course->>'archived','false')='false' AND item->>'skill_id'=ANY(%s::text[])
      UNION SELECT target->>'procedure_id' ,target ? 'manual' FROM t WHERE target->>'archived'='false'
    """,
        (choices, choices),
    )
    links = list(links)
    if any(r["managed"] for r in links) or any(row["target"].get("manual") for row in records.values()):
        raise LeanConflict("lean_missing")
    keys.update(r["linked"] for r in links if r["linked"])
    if keys and (
        keys.intersection(sop_access.blocked_ids(db, None, False))
        or not db.execute(
            "SELECT 1 WHERE (SELECT mode FROM companion_service.system_changes WHERE system_id='procedures' ORDER BY revision DESC LIMIT 1)<>'off'"
        ).fetchone()
    ):
        raise LeanConflict("lean_missing")
    approvals = approved_versions(db, keys) if keys else {}
    if set(approvals) != keys:
        raise LeanConflict("lean_missing")
    active = lean_training._active_names(db, choices)
    for item in definition.skills:
        if active.get(item.skill_id, set()) - {lean_training._skill_name(item.skill)}:
            raise LeanConflict("skills_matrix_changed")
    return Snapshot(definition, str(version), members, records, approvals, access, latest["revision"])


def _cell(live, person, subject, today):
    row = live.records.get((person, subject.skill_id))
    if not row:
        return BoardCell(level=None, state="unassigned")
    target = stored(SkillTarget, row["target"])
    if getattr(subject, "procedure_id", None) and subject.procedure_id != target.procedure_id:
        return BoardCell(level=None, state="unassessed")
    expected = lean_training._skill_name(subject.skill)
    if not row["evidence"] or lean_training._skill_name(row["assessed_skill"]) != expected:
        return BoardCell(level=None, state="unassessed")
    evidence = stored(Assessment, row["evidence"])
    version = live.approvals.get(target.procedure_id, (None, None, None))
    gaps = skill_gaps(target, evidence, today, *version)
    if "reverify" in gaps or "unavailable" in gaps:
        state = "review"
    elif "expired" in gaps:
        state = "renew"
    elif gaps or evidence.level < subject.level:
        state = "below"
    else:
        state = "current"
    return BoardCell(level=evidence.level, state=state)


def projection(live, mode):
    checked = datetime.now().astimezone()
    matrix = live.definition
    people = []
    for index, member in enumerate(matrix.employees):
        profile = live.people.get(member)
        if not profile:
            # A retired person cannot silently change an index used by a trainer.
            continue
        label = profile["employee"]
        if mode != "full":
            initials = "".join(word[:1] for word in label.split()[:3]).upper()
            label = f"{initials} · {index + 1:02}"
        people.append(
            BoardMember(
                index=index, name=label, cells=tuple(_cell(live, member, s, checked.date()) for s in matrix.skills)
            )
        )
    return PostedMatrix(
        name=matrix.name,
        checked_at=checked.isoformat(),
        version=live.version,
        levels=matrix.levels,
        display=matrix.display or "numbers",
        subjects=tuple(BoardSubject(name=item.skill, level=item.level, minimum=item.minimum) for item in matrix.skills),
        people=tuple(people),
        training_origin=training_origin(),
    )
