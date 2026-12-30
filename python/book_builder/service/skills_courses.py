"""Versioned course authoring and an atomic, previewed assignment to a named group."""

import json
from collections import defaultdict
from datetime import UTC, date
from hashlib import sha256
from secrets import token_hex

from psycopg.types.json import Jsonb

from . import skills_catalog, skills_course_policy, skills_manuals, skills_matrix_plans
from .lean_instructions import approved_versions
from .lean_skills import SkillTarget
from .lean_training import _active_names, _append, _skill_name
from .lean_values import LeanConflict, stored
from .skills_groups import course_session, members
from .skills_people import roster
from .skills_records import append_event, assignment_rows, summary
from .skills_replacement import check_reader, reviewed
from .skills_values import (
    SkillsCourse,
    SkillsCourseSummary,
    SkillsEdition,
    SkillsEvidence,
    SkillsPlannedTarget,
    SkillsProgress,
    SkillsResult,
)
from .sop_access import blocked_ids, missing_permissions
from .sop_sites import hidden_for


def _latest(db, key):
    return db.execute(
        "SELECT version,course FROM companion_service.skills_courses WHERE course_id=%s ORDER BY version DESC LIMIT 1",
        (key,),
    ).fetchone()


def _validate(db, actor, course):
    skills_catalog.require_subjects(db, actor, course.items)
    skills_manuals.verify(db, actor, skills_manuals.attached(course))
    keys = {item.procedure_id for item in course.items if item.procedure_id}
    names = _active_names(db, [item.skill_id for item in course.items])
    if keys:
        check_reader(db, actor, keys)
        versions = approved_versions(db, keys)
    for item in course.items:
        if names.get(item.skill_id, set()) - {_skill_name(item.skill)}:
            raise LeanConflict("lean_skill_identity")
        if item.procedure_id:
            approved = versions.get(item.procedure_id)
            if not approved or item.procedure_revision != approved.current:
                raise LeanConflict("skills_revision")


def save(db, actor, command, *, reviewed_link=False):
    course = command.course
    latest = _latest(db, course.course_id)
    if (latest["version"] if latest else 0) != int(command.expected_version):
        raise LeanConflict("stale_lean")
    if latest and not reviewed_link and skills_manuals.contains_manual(latest["course"]):
        # A legacy course editor cannot silently drop a managed link from a retained skill.
        prior = {i.skill_id: i.manual for i in stored(SkillsCourse, latest["course"]).items if i.manual}
        if any(i.skill_id in prior and i.manual != prior[i.skill_id] for i in course.items):
            raise LeanConflict("skills_changed")
    if not course.archived:
        _validate(db, actor, course)
    version = int(command.expected_version) + 1
    db.execute(
        "INSERT INTO companion_service.skills_courses (course_id,version,course,actor_sid) VALUES (%s,%s,%s,%s)",
        (course.course_id, version, Jsonb(course.model_dump(mode="json")), actor.sid),
    )
    skills_course_policy.bind_manager(db, course, latest, version)
    return "saved", version, course.course_id


def catalog(db, actor, query, role):
    counts = defaultdict(list)
    documents = skills_manuals.enabled(db, actor, role)
    hidden = set(hidden_for(db, actor))
    for row in assignment_rows(db, hidden=hidden, documents=documents):
        assignment = summary(row)
        if not assignment.cancelled and not assignment.archived:
            counts[assignment.course_id].append(assignment)
    dates = getattr(query, "include_dates", False)
    stamps = ",min(recorded_at) OVER (PARTITION BY course_id) AS created,recorded_at" if dates else ""
    choices = db.execute(
        "SELECT DISTINCT ON (course_id) course_id,version,course"
        + stamps
        + " FROM companion_service.skills_courses ORDER BY course_id,version DESC"
    )
    _, hidden_items = skills_catalog.definitions(db, actor)
    selected = None
    results = []
    for row in choices:
        course = stored(SkillsCourse, row["course"])
        if any(item.procedure_id in hidden or item.skill_id in hidden_items for item in course.items) or (
            not documents and skills_manuals.attached(course)
        ):
            continue
        revision = str(row["version"])
        if course.course_id == query.course_id:
            selected = SkillsEdition(course=course, revision=revision)
        records = counts[course.course_id]
        results.append(
            SkillsCourseSummary(
                course_id=course.course_id,
                created_at=row["created"].astimezone(UTC).isoformat() if dates else None,
                updated_at=row["recorded_at"].astimezone(UTC).isoformat() if dates else None,
                title=course.title,
                revision=revision,
                archived=course.archived,
                minutes=course.minutes,
                items=len(course.items),
                assignments=len(records),
                skill_ids=tuple(item.skill_id for item in course.items),
                completed=sum(record.done == record.total for record in records),
                waiting=sum(record.waiting for record in records),
                done=sum(record.done for record in records),
                assigned_items=sum(record.total for record in records),
            )
        )
    if query.course_id and not selected:
        raise LeanConflict("lean_missing")
    existing = db.execute(
        "SELECT DISTINCT ON (skill_id) target FROM ("
        "SELECT DISTINCT ON (employee_id,skill_id) skill_id,target,recorded_at FROM companion_service.lean_training "
        "ORDER BY employee_id,skill_id,version DESC) t WHERE target->>'archived'='false' "
        "ORDER BY skill_id,recorded_at DESC"
    )
    return {
        "today": date.today(),
        "catalog": tuple(results),
        "managers": tuple(skills_course_policy.managers(db)) if query.manager_choices else None,
        "selected": selected,
        "skills": tuple(
            stored(SkillTarget, row["target"])
            for row in existing
            if row["target"].get("procedure_id") not in hidden
            and row["target"]["skill_id"] not in hidden_items
            and (documents or not row["target"].get("manual"))
        ),
    }


def _open_items(rows, replaced):
    keys = set()
    for row in rows:
        if row["code"] not in replaced and not row["progress"]["cancelled"]:
            for result in row["progress"]["results"]:
                if result["state"] != "done":
                    keys.add((row["employee_id"], result["skill_id"]))
    return keys


def _plan(db, actor, command):
    if command.matrix:
        from .skills_matrix import require_installed

        require_installed(db)
        matrix = db.execute(
            "SELECT version,definition FROM companion_service.skills_matrices WHERE matrix_id=%s ORDER BY version DESC LIMIT 1",
            (command.matrix.matrix_id,),
        ).fetchone()
        if (
            not matrix
            or str(matrix["version"]) != command.matrix.version
            or matrix["definition"]["archived"]
            or set(matrix["definition"]["employees"]) != set(command.employees)
        ):
            raise LeanConflict("skills_preview")
    if command.group and set(members(db, command.group)) != set(command.employees):
        raise LeanConflict("skills_preview")
    latest = _latest(db, command.course_id)
    if not latest or latest["version"] != int(command.revision):
        raise LeanConflict("stale_lean")
    course = stored(SkillsCourse, latest["course"])
    if course.archived:
        raise LeanConflict("skills_archived")
    _validate(db, actor, course)
    employees = command.employees
    people = {p.employee_id: p for p in roster(db, actor, command, None)["people"] if p.employee_id in employees}
    current = db.execute(
        "SELECT DISTINCT ON (employee_id,skill_id) employee_id,skill_id,version,target FROM companion_service.lean_training "
        "WHERE employee_id=ANY(%s::text[]) AND skill_id=ANY(%s::text[]) ORDER BY employee_id,skill_id,version DESC",
        (list(employees), [item.skill_id for item in course.items]),
    )
    targets = {(row["employee_id"], row["skill_id"]): row for row in current}
    hidden = set(hidden_for(db, actor))
    if any(row["target"].get("procedure_id") in hidden for row in targets.values()):
        raise LeanConflict("lean_missing")
    if any(row["target"].get("manual") for row in targets.values()):
        skills_manuals.require(db, actor)
    matrix_dates = skills_matrix_plans.for_assignment(db, actor, targets)
    achievements = {
        (r["employee_id"], r["skill_id"]): r
        for r in db.execute(
            "SELECT DISTINCT ON (employee_id,skill_id) employee_id,skill_id,target->>'skill' AS skill, "
            "(assessment->>'level')::integer AS level, (assessment->>'expires_on')::date AS expires_on "
            "FROM companion_service.lean_training WHERE employee_id=ANY(%s::text[]) AND skill_id=ANY(%s::text[]) "
            "AND assessment IS NOT NULL ORDER BY employee_id,skill_id,version DESC",
            (list(employees), [item.skill_id for item in course.items]),
        )
    }
    rows = assignment_rows(db, employees=employees)
    previous_assignments = reviewed(db, actor, command, rows, people, course)
    open_items = _open_items(rows, {old["code"] for old in previous_assignments.values()})
    links = {i.procedure_id for i in course.items if i.procedure_id}
    denied = (
        missing_permissions(db, links, {p.account_sid for p in people.values() if p.account_sid})
        if not command.targets_only
        else set()
    )
    today = date.today()
    problems = []
    manuals = skills_manuals.attached(course)
    no_documents = (
        skills_manuals.denied(db, {p.account_sid for p in people.values() if p.account_sid})
        if (manuals and not command.targets_only)
        else set()
    )
    if manuals and command.station_pass:
        problems.append("Managed documents need each learner’s sign-in. Remove training station access.")
    if command.station_pass and links.intersection(blocked_ids(db, None, False)):
        problems.append(
            "A restricted procedure needs an employee sign-in. Remove station access or choose another course."
        )
    planned = []
    if command.due_on and command.due_on < today:
        problems.append("Choose today or a later date.")
    if command.planned_on:
        if command.targets_only:
            problems.append("To schedule a session, assign the course to a sign-in.")
        if command.planned_on < today or (command.due_on and command.planned_on > command.due_on):
            problems.append("Plan the session between today and the deadline.")
    for employee_id in employees:
        person = people.get(employee_id)
        if not person or person.archived or person.version == "0":
            problems.append(f"{employee_id} · Save an active training record in People first.")
            continue
        guest = command.station_pass and person.account_sid is None
        if not person.active_access and not command.targets_only and not guest:
            problems.append(f"{employee_id} · Link a sign-in with Skills access or set targets only.")
        elif person.account_sid in denied:
            problems.append(f"{employee_id} · Check access to the required procedures before assigning.")
        elif person.account_sid in no_documents:
            problems.append(f"{employee_id} · Check Documents access before assigning this course.")
        for item in course.items:
            key = (employee_id, item.skill_id)
            label = f"{employee_id} · {item.skill_id}"
            prior = targets.get(key)
            previous = stored(SkillTarget, prior["target"]) if prior else None
            result = achievements.get(key)
            if result and _skill_name(result["skill"]) != _skill_name(item.skill):
                result = None
            if key in open_items:
                problems.append(f"{label} · Finish or cancel the open assignment first.")
            if previous and not previous.archived:
                if previous.procedure_id != item.procedure_id:
                    problems.append(f"{label} · Check the different procedure on the existing target.")
                if previous.manual != item.manual:
                    problems.append(f"{label} · Review the different document in Courses → Training items.")
                if previous.level > item.level:
                    problems.append(f"{label} · The existing target is higher. Choose a higher course level.")
            target = SkillTarget(
                employee_id=employee_id,
                employee=person.employee,
                station=person.station,
                shift=person.shift,
                skill_id=item.skill_id,
                skill=item.skill,
                level=item.level,
                procedure_id=item.procedure_id,
                manual=item.manual,
                due_on=command.due_on,
            )
            planned.append(
                SkillsPlannedTarget(
                    target=target,
                    previous_level=previous.level if previous else None,
                    achieved_level=result["level"] if result else None,
                    expires_on=result["expires_on"] if result else None,
                    previous_due_on=previous.due_on if previous else None,
                    previous_planned_on=(
                        previous.planned_on or matrix_dates.get(key) if previous and not previous.archived else None
                    ),
                    version=str(prior["version"] if prior else 0),
                )
            )
    # Bind the entire proposal including the exact links and old target versions. Re-evaluate
    # under the same state lock as matrix changes and re-check the current service day.
    snapshot = {
        "request": command.model_dump(mode="json", exclude={"preview", "replace_individual_plans"}),
        "today": today.isoformat(),
        "people": {code: profile.model_dump(mode="json") for code, profile in people.items()},
        "targets": [row.model_dump(mode="json") for row in planned],
        "problems": problems,
    }
    digest = sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()
    result = {"today": today, "preview": digest, "targets": tuple(planned), "problems": tuple(problems)}
    return result, people, course, previous_assignments


def preview(db, actor, query, role):
    return _plan(db, actor, query)[0]


def assign(db, actor, command):
    plan, people, course, previous = _plan(db, actor, command)
    changes_dates = any(row.previous_planned_on for row in plan["targets"])
    if plan["preview"] != command.preview or plan["problems"] or changes_dates != command.replace_individual_plans:
        raise LeanConflict("skills_preview")
    versions = defaultdict(dict)
    for row in plan["targets"]:
        version = int(row.version) + 1
        _append(db, actor, row.target, version)
        versions[row.target.employee_id][row.target.skill_id] = version
    if command.targets_only:
        return "saved", command.revision, f"{len(plan['targets'])} targets"
    progress = SkillsProgress(
        station_pass=command.station_pass,
        due_on=command.due_on,
        planned_on=command.planned_on,
        results=tuple(SkillsResult(skill_id=item.skill_id, remaining=course.retries + 1) for item in course.items),
    )
    codes = []
    for employee_id in command.employees:
        code = token_hex(6).upper()
        evidence = SkillsEvidence(due_on=command.due_on, planned_on=command.planned_on)
        if command.replacement:
            old = previous[employee_id]
            prior = stored(SkillsProgress, old["progress"])
            change = command.replacement
            evidence = SkillsEvidence(
                due_on=command.due_on,
                planned_on=command.planned_on,
                signature=change.signature,
                note=f"Replaces TR/{old['code']} · {change.note}",
            )
            if not prior.finished:
                append_event(
                    db,
                    actor,
                    old["code"],
                    old["version"] + 1,
                    prior.model_copy(update={"cancelled": True}),
                    "cancel",
                    evidence=SkillsEvidence(signature=change.signature, note=f"Replaced by TR/{code} · {change.note}"),
                )
        db.execute(
            "INSERT INTO companion_service.skills_assignments "
            "(code,course_id,revision,employee_id,employee_version,target_versions) VALUES (%s,%s,%s,%s,%s,%s)",
            (
                code,
                course.course_id,
                int(command.revision),
                employee_id,
                int(people[employee_id].version),
                Jsonb(versions[employee_id]),
            ),
        )
        append_event(
            db,
            actor,
            code,
            1,
            progress,
            "assign",
            evidence=evidence,
        )
        codes.append(code)
    if command.group:
        course_session(db, actor, command, codes)
    return "saved", command.revision, ",".join(codes)
