"""Skills endpoints live alongside the original supervisor-only matrix commands."""

from . import (
    skills_actions,
    skills_courses,
    skills_coverage,
    skills_evidence,
    skills_groups,
    skills_integration,
    skills_items,
    skills_manuals,
    skills_matrix,
    skills_people,
    skills_records,
    skills_session_access,
    skills_session_edits,
    skills_station,
    skills_witness,
)
from . import skills_values as values
from .lean_values import LeanConflict, LeanReceipt, stored
from .skills_group_values import (
    SkillsGroupSave,
    SkillsObservation,
    SkillsSessionQuery,
    SkillsSessions,
    SkillsSessionSave,
)
from .skills_groups_schema import has_skills_groups
from .skills_replacement import check_reader
from .skills_schema import has_skills
from .sop_access import missing_permissions
from .sop_sites import hidden_for
from .store import Forbidden


def skills_endpoints(endpoint):
    return {
        **skills_witness.endpoints(endpoint),
        **skills_station.endpoints(endpoint),
        **skills_integration.endpoints(endpoint),
        "/lean/skills-file": endpoint(
            "readSkillsFile",
            skills_evidence.SkillsFileQuery,
            skills_evidence.SkillsFile,
            "skills",
            skills_evidence.read,
            True,
        ),
        "/lean/skills-upload": endpoint(
            "saveSkillsUpload", skills_evidence.SkillsUpload, LeanReceipt, "skills", skills_evidence.upload, True
        ),
        "/lean/skills-matrices": endpoint(
            "readSkillsMatrices",
            skills_matrix.SkillsMatricesQuery,
            skills_matrix.SkillsMatrices,
            "skills",
            skills_matrix.matrices,
            True,
        ),
        "/lean/skills-matrix": endpoint(
            "saveSkillsMatrix", skills_matrix.SkillsMatrixSave, LeanReceipt, "skills", skills_matrix.save, True
        ),
        "/lean/skills-item": endpoint(
            "saveSkillsItem", skills_items.SkillsItemSave, LeanReceipt, "skills", skills_items.save, True
        ),
        "/lean/skills-sessions": endpoint(
            "readSkillsSessions", SkillsSessionQuery, SkillsSessions, "skills", skills_groups.sessions, True
        ),
        "/lean/skills-session": endpoint(
            "saveSkillsSession", SkillsSessionSave, LeanReceipt, "skills", skills_session_edits.save, True
        ),
        "/lean/skills-group": endpoint(
            "saveSkillsGroup", SkillsGroupSave, LeanReceipt, "skills", skills_groups.save, True
        ),
        "/lean/skills-observation": endpoint(
            "saveSkillsObservation", SkillsObservation, LeanReceipt, "skills", skills_groups.observe, True
        ),
        "/lean/skills-roster": endpoint(
            "readSkillsRoster", values.SkillsRosterQuery, values.SkillsRoster, "skills", skills_people.roster, True
        ),
        "/lean/skills-courses": endpoint(
            "readSkillsCourses", values.SkillsCourseQuery, values.SkillsCourses, "skills", skills_courses.catalog, True
        ),
        "/lean/skills-plan": endpoint(
            "readSkillsPlan", values.SkillsPlan, values.SkillsPreview, "skills", skills_courses.preview, True
        ),
        "/lean/skills-queue": endpoint(
            "readSkillsQueue", values.SkillsQueueQuery, values.SkillsQueue, "skills", skills_records.queue, True
        ),
        "/lean/skills-mine": endpoint(
            "readSkillsMine", values.SkillsQueryMine, values.SkillsMine, "skills", skills_records.mine
        ),
        "/lean/skills-assignment": endpoint(
            "readSkillsAssignment", values.SkillsAssignmentQuery, values.SkillsDetail, "skills", skills_records.detail
        ),
        "/lean/skills-report": endpoint(
            "readSkillsReport", values.SkillsFilter, values.SkillsReport, "skills", skills_records.report, True
        ),
        "/lean/skills-slips": endpoint(
            "readSkillsSlips", values.SkillsSlipQuery, values.SkillsSlips, "skills", skills_records.slips, True
        ),
        "/lean/skills-people": endpoint(
            "saveSkillsPeople", values.SkillsPeopleSave, LeanReceipt, "skills", skills_people.save_people, True
        ),
        "/lean/skills-course": endpoint(
            "saveSkillsCourse", values.SkillsCourseSave, LeanReceipt, "skills", skills_courses.save, True
        ),
        "/lean/skills-assign": endpoint(
            "saveSkillsAssign", values.SkillsAssign, LeanReceipt, "skills", skills_courses.assign, True
        ),
        "/lean/skills-submit": endpoint(
            "saveSkillsSubmit", values.SkillsSubmission, LeanReceipt, "skills", skills_actions.submit
        ),
        "/lean/skills-goal": endpoint(
            "saveSkillsGoal", values.SkillsGoalSave, LeanReceipt, "skills", skills_coverage.save_goal, True
        ),
        "/lean/skills-check": endpoint(
            "saveSkillsCheck", values.SkillsDecision, LeanReceipt, "skills", skills_actions.decide, True
        ),
    }


def skills_access(db, actor, body):
    if not has_skills(db):
        raise LeanConflict("skills_install")
    skills_integration.authorize(db, actor, body)
    skills_witness.authorize(db, actor, body)
    if skills_station.authorize(db, actor, body):
        return
    if isinstance(body, skills_evidence.SkillsUpload):
        skills_evidence.authorize_upload(db, actor, body)
    if isinstance(body, skills_matrix.SkillsMatrixSave):
        skills_matrix.authorize(db, actor, body.matrix_id, body.expected_version, command=body)
    elif isinstance(body, values.SkillsPlan) and body.matrix:
        skills_matrix.authorize(db, actor, body.matrix.matrix_id, body.matrix.version)
    elif isinstance(body, skills_matrix.SkillsMatricesQuery) and body.matrix_id:
        skills_matrix.authorize(db, actor, body.matrix_id, body.version)
    elif isinstance(body, (skills_matrix.SkillsMatricesQuery, skills_items.SkillsItemSave)):
        skills_matrix.require_installed(db)
    if isinstance(body, skills_items.SkillsItemSave):
        skills_items.authorize(db, actor, body.link)
    if isinstance(body, (SkillsGroupSave, SkillsObservation, SkillsSessionQuery, SkillsSessionSave)) or (
        isinstance(body, values.SkillsPlan) and body.group
    ):
        if not has_skills_groups(db):
            raise LeanConflict("skills_install")
    if isinstance(body, SkillsObservation):
        skills_groups.observation_access(db, actor, body)
    if isinstance(body, (SkillsObservation, SkillsSessionSave)):
        skills_session_access.authorize(db, actor, body)
    if isinstance(body, (values.SkillsSubmission, values.SkillsDecision)):
        # Apply the current link and procedure rights even when replaying a lost response.
        review = isinstance(body, values.SkillsDecision)
        if not review and skills_people.personal_id(db, actor) is None:
            raise Forbidden
        row, course, progress = skills_records.current(db, actor, body.code, review=review)
        affected = {body.skill_id}
        if review and body.action == "reschedule":
            affected = {r.skill_id for r in progress.results if r.state != "done"}
        links = {i.procedure_id for i in course.items if i.skill_id in affected and i.procedure_id}
        check_reader(db, actor, links)
        if any(i.skill_id in affected and i.manual for i in course.items) and (
            progress.station_pass
            or not row["account_sid"]
            or row["account_sid"] != row["assigned_sid"]
            or skills_manuals.denied(db, {row["account_sid"]})
        ):
            raise LeanConflict("lean_missing")
        if (
            review
            and body.action == "approve"
            and skills_records.missing_learner_access(db, row["account_sid"], links, station_pass=progress.station_pass)
        ):
            raise LeanConflict("lean_missing")
    if isinstance(body, values.SkillsCourseSave):
        links = {i.procedure_id for i in body.course.items if i.procedure_id}
        if skills_manuals.attached(body.course):
            skills_manuals.require(db, actor)
        if not body.course.archived:
            check_reader(db, actor, links)
        hidden = hidden_for(db, actor)
        if int(body.expected_version):
            old = db.execute(
                "SELECT course FROM companion_service.skills_courses WHERE course_id=%s AND version=%s",
                (body.course.course_id, int(body.expected_version)),
            ).fetchone()
            if old:
                if skills_manuals.contains_manual(old["course"]):
                    skills_manuals.require(db, actor)
                links.update(i.procedure_id for i in stored(values.SkillsCourse, old["course"]).items if i.procedure_id)
        if links.intersection(hidden):
            raise LeanConflict("lean_missing")
    if isinstance(body, values.SkillsAssign):
        # Recover a receipt only when the current actor and trainees still
        # have the corresponding grants for its exact pinned edition.
        edition = db.execute(
            "SELECT course FROM companion_service.skills_courses WHERE course_id=%s AND version=%s",
            (body.course_id, int(body.revision)),
        ).fetchone()
        if not edition:
            raise LeanConflict("stale_lean")
        prior = stored(values.SkillsCourse, edition["course"])
        keys = {i.procedure_id for i in prior.items if i.procedure_id}
        manuals = skills_manuals.attached(prior)
        if manuals:
            skills_manuals.require(db, actor)
        check_reader(db, actor, keys)
        if not body.targets_only and (keys or body.replacement or body.station_pass or manuals):
            people = [
                p for p in skills_people.roster(db, actor, body, None)["people"] if p.employee_id in body.employees
            ]
            if (
                len(people) != len(body.employees)
                or (manuals and (body.station_pass or skills_manuals.denied(db, {p.account_sid for p in people})))
                or any(
                    p.archived or (not p.active_access and not (body.station_pass and p.account_sid is None))
                    for p in people
                )
                or missing_permissions(db, keys, {p.account_sid for p in people if p.account_sid})
                or (body.station_pass and skills_records.missing_learner_access(db, None, keys, station_pass=True))
            ):
                raise LeanConflict("skills_preview")
