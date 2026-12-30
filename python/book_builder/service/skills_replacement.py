"""Compare pinned editions and replace only the reviewed assignments under the service lock."""

from .lean_instructions import approved_versions
from .lean_training import _skill_name
from .lean_values import LeanConflict, stored
from .skills_values import SkillsCourse, SkillsRevisionChange, SkillsRevisionImpact
from .sop_access import blocked_ids
from .systems import employee_systems, require_system


def check_reader(db, actor, keys):
    if keys:
        role = require_system(db, actor, "procedures")
        supervisor = "procedures" in employee_systems(db, actor, role).supervised
        if keys.intersection(blocked_ids(db, actor.sid, supervisor)):
            raise LeanConflict("lean_missing")


def _evidence(db, employees, skills):
    if not skills or not employees:
        return {}
    rows = db.execute(
        "SELECT DISTINCT ON (employee_id,skill_id) employee_id,skill_id,target->>'skill' AS skill, "
        "assessment->>'procedure_id' AS procedure_id, (assessment->>'procedure_revision')::bigint AS revision, "
        "(assessment->>'assessed_on')::date AS assessed_on FROM companion_service.lean_training "
        "WHERE employee_id=ANY(%s::text[]) AND skill_id=ANY(%s::text[]) AND assessment IS NOT NULL "
        "ORDER BY employee_id,skill_id,version DESC",
        (list(employees), list(skills)),
    )
    return {(row["employee_id"], row["skill_id"]): row for row in rows}


def _mandatory(item, approved, evidence):
    if not approved or not approved.reverify_since:
        return False
    required = int(approved.reverify_since)
    if int(item.procedure_revision) >= required:
        return False
    # A later supervised assessment can satisfy the revision independently of the old course.
    return not (
        evidence
        and _skill_name(evidence["skill"]) == _skill_name(item.skill)
        and evidence["procedure_id"] == item.procedure_id
        and (evidence["revision"] or 0) >= required
        and (not approved.reverify_on or evidence["assessed_on"] >= approved.reverify_on)
    )


def impact(db, actor, rows, course, revision, people):
    # assignment_rows is newest first. A more recent live issue supersedes a
    # previous candidate without cancelling or changing any earlier evidence.
    candidates = {}
    for row in rows:
        if row["course_id"] == course.course_id and not row["progress"]["cancelled"]:
            candidates.setdefault(row["employee_id"], row)
    if not candidates:
        return ()
    editions = {
        row["version"]: stored(SkillsCourse, row["course"])
        for row in db.execute(
            "SELECT version,course FROM companion_service.skills_courses WHERE course_id=%s AND version=ANY(%s::bigint[])",
            (course.course_id, list({r["revision"] for r in candidates.values()})),
        )
    }
    linked = [item for edition in [course, *editions.values()] for item in edition.items if item.procedure_id]
    keys = {item.procedure_id for item in linked}
    check_reader(db, actor, keys)
    versions = approved_versions(db, keys) if keys else {}
    evidence = _evidence(db, candidates, {item.skill_id for item in linked})
    updated = {item.skill_id: item for item in course.items}
    outdated = [
        item.procedure_id
        for item in course.items
        if item.procedure_id
        and (item.procedure_id not in versions or item.procedure_revision != versions[item.procedure_id].current)
    ]
    results = []
    for employee, row in candidates.items():
        previous = editions[row["revision"]]
        changes = []
        problems = []
        done = {r["skill_id"] for r in row["progress"]["results"] if r["state"] == "done"}
        for item in previous.items:
            approved = versions.get(item.procedure_id)
            last = evidence.get((employee, item.skill_id)) if item.skill_id in done else None
            mandatory = _mandatory(item, approved, last)
            if mandatory:
                changes.append(
                    SkillsRevisionChange(
                        skill_id=item.skill_id,
                        procedure_id=item.procedure_id,
                        previous_revision=item.procedure_revision,
                        required_since=approved.reverify_since,
                        current_revision=approved.current,
                    )
                )
            new = updated.get(item.skill_id)
            if (mandatory or item.skill_id not in done) and (not new or new.procedure_id != item.procedure_id):
                problems.append(f"Keep the original skill and procedure for {item.skill_id} or review it separately.")
        if not changes and row["revision"] == int(revision):
            continue
        if course.archived:
            problems.append("Restore the course first.")
        if row["revision"] == int(revision) or outdated:
            problems.append("Edit the course and choose the latest approved procedure first.")
        person = people.get(employee)
        if not person or person.archived:
            problems.append("The training record is archived or unavailable.")
        elif not person.active_access or person.account_sid != row["assigned_sid"]:
            problems.append("Check the employee’s current sign-in and Skills access.")
        results.append(SkillsRevisionImpact(code=row["code"], changes=tuple(changes), problems=tuple(problems)))
    return tuple(results)


def reviewed(db, actor, command, rows, people, course):
    if not command.replacement:
        return {}
    candidates = {item.code: item for item in impact(db, actor, rows, course, command.revision, people)}
    assignments = {row["code"]: row for row in rows}
    selected = {}
    for prior in command.replacement.previous:
        item = candidates.get(prior.code)
        row = assignments.get(prior.code)
        if (
            not item
            or item.problems
            or not row
            or row["employee_id"] != prior.employee_id
            or row["version"] != int(prior.expected_version)
            or row["revision"] >= int(command.revision)
        ):
            raise LeanConflict("skills_preview")
        selected[prior.employee_id] = row
    return selected
