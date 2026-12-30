"""A session edition records the planned people and work. Only assess() can issue a grade."""

from psycopg.types.json import Jsonb

from . import skills_manuals
from .lean_instructions import approved_versions
from .lean_skills import SkillTarget
from .lean_training import _skill_name
from .lean_values import LeanConflict, stored
from .skills_group_values import SkillsSessionDetails, SkillsSessionSubject
from .skills_people import _LATEST_PEOPLE
from .skills_session_schema import has_skills_session_edits

# Both sources refer to immutable rows. Inspect a new edition without rewriting an old session.
ENTRIES = """
  SELECT session_id,employee_id,skill_id,version FROM companion_service.skills_session_entries WHERE skill_id IS NOT NULL
  UNION ALL SELECT session_id,employee_id,skill_id,version FROM companion_service.skills_session_checks
"""


def current(db, session_id):
    return db.execute(
        "SELECT * FROM companion_service.skills_session_edits WHERE session_id=%s ORDER BY version DESC LIMIT 1",
        (session_id,),
    ).fetchone()


def _match(target, subject):
    return (
        target.skill_id == subject.skill_id
        and _skill_name(target.skill) == _skill_name(subject.skill)
        and target.procedure_id == subject.procedure_id
        and target.manual == subject.manual
    )


def _validate_subjects(db, actor, command):
    subjects = {s.skill_id: s for s in command.subjects}
    procedures = {s.procedure_id for s in command.subjects if s.procedure_id}
    approved = approved_versions(db, procedures) if procedures else {}
    if any(
        s.procedure_id and (s.procedure_id not in approved or approved[s.procedure_id].current != s.procedure_revision)
        for s in command.subjects
    ):
        raise LeanConflict("skills_revision")
    skills_manuals.verify(db, actor, {s.manual for s in command.subjects if s.manual})
    rows = db.execute(
        "SELECT target FROM (SELECT DISTINCT ON (employee_id,skill_id) employee_id,skill_id,target "
        "FROM companion_service.lean_training WHERE employee_id=ANY(%s::text[]) AND skill_id=ANY(%s::text[]) "
        "ORDER BY employee_id,skill_id,version DESC) t WHERE target->>'archived'='false'",
        (list(command.members), list(subjects)),
    )
    seen = set()
    for row in rows:
        target = stored(SkillTarget, row["target"])
        if not _match(target, subjects[target.skill_id]):
            raise LeanConflict("skills_preview")
        seen.add(target.skill_id)
    if seen != subjects.keys():
        raise LeanConflict("skills_preview")


def save(db, actor, command):
    from .skills_groups import members

    # skills_access checked the original session, all intervening edits and the proposed material under the write lock.
    members(db, command.group)
    prior = current(db, command.session_id)
    version = prior["version"] if prior else 0
    count = db.execute(
        "SELECT count(*) AS n FROM (" + ENTRIES + ") e WHERE session_id=%s", (command.session_id,)
    ).fetchone()
    if version != int(command.expected_version) or count["n"] != command.expected_count:
        raise LeanConflict("stale_lean")
    active = db.execute(
        "SELECT count(*) AS n FROM (" + _LATEST_PEOPLE + ") p WHERE NOT archived AND employee_id=ANY(%s::text[])",
        (list(command.members),),
    ).fetchone()
    if active["n"] != len(command.members):
        raise LeanConflict("skills_archived")
    _validate_subjects(db, actor, command)
    fields = command.model_dump(mode="json", include={"group", "members", "subjects", "reason"})
    if prior and all(fields[k] == prior["details"][k] for k in ("group", "members", "subjects")):
        raise LeanConflict("skills_preview")
    db.execute(
        "INSERT INTO companion_service.skills_session_edits(session_id,version,group_id,group_version,details,actor_sid) "
        "VALUES (%s,%s,%s,%s,%s,%s)",
        (command.session_id, version + 1, command.group.group_id, int(command.group.version), Jsonb(fields), actor.sid),
    )
    return "saved", version + 1, command.session_id


def proof_subject(row):
    return SkillsSessionSubject(
        skill_id=row["skill_id"],
        skill=row["skill"],
        procedure_id=row["procedure_id"],
        procedure_revision=row["procedure_revision"],
        manual=stored(skills_manuals.SkillsManual, row["manual"]) if row["manual"] else None,
    )


def same(left, right):
    return left is not None and _match(left, right) and left.procedure_revision == right.procedure_revision


def validate_observation(db, command):
    if not command.session_version:
        return None
    latest = current(db, command.session_id)
    if not latest or str(latest["version"]) != command.session_version:
        raise LeanConflict("stale_lean")
    details = stored(SkillsSessionDetails, latest["details"])
    subject = next((s for s in details.subjects if s.skill_id == command.skill_id), None)
    evidence = command.assessment
    if (
        details.group != command.group
        or command.employee_id not in details.members
        or not subject
        or subject.procedure_id != evidence.procedure_id
        or subject.procedure_revision != evidence.procedure_revision
        or subject.manual != evidence.manual
    ):
        raise LeanConflict("skills_preview")
    # Check the version explicitly supplied for this employee before assess rechecks the latest target.
    row = db.execute(
        "SELECT target FROM companion_service.lean_training WHERE employee_id=%s AND skill_id=%s AND version=%s",
        (command.employee_id, command.skill_id, int(command.expected_version)),
    ).fetchone()
    if not row or not _match(stored(SkillTarget, row["target"]), subject):
        raise LeanConflict("stale_lean")
    return subject


PROOF_FIELDS = """
   t.skill_id,t.target->>'skill' AS skill,t.assessment->>'procedure_id' AS procedure_id,
   t.assessment->>'procedure_revision' AS procedure_revision,t.assessment->'manual' AS manual
"""


def check_duplicates(db, command, subject, normalize):
    evidence = command.assessment
    entries = ENTRIES if has_skills_session_edits(db) else "SELECT * FROM companion_service.skills_session_entries"
    rows = db.execute(
        "SELECT t.employee_id,t.assessment->>'evidence' AS note,(t.assessment#>>'{original,data}')=%s AS same_photo,"
        + PROOF_FIELDS
        + " FROM ("
        + entries
        + ") e JOIN companion_service.lean_training t USING(employee_id,skill_id,version) "
        "WHERE e.session_id=%s",
        (evidence.original.data if evidence.original else None, command.session_id),
    )
    for row in rows:
        if row["employee_id"] == command.employee_id and (not subject or same(subject, proof_subject(row))):
            raise LeanConflict("stale_lean")
        if row["same_photo"] or normalize(row["note"]) == normalize(evidence.evidence):
            raise LeanConflict("skills_observation")


def attach(db, command, version):
    values = (command.session_id, command.employee_id, command.skill_id, version)
    if command.session_version:
        db.execute(
            "INSERT INTO companion_service.skills_session_checks(session_id,employee_id,skill_id,version,session_version) "
            "VALUES (%s,%s,%s,%s,%s)",
            (*values, int(command.session_version)),
        )
    else:
        db.execute(
            "INSERT INTO companion_service.skills_session_entries(session_id,employee_id,skill_id,version) "
            "VALUES (%s,%s,%s,%s)",
            values,
        )
