"""Grade against the retained course and append a decision and matrix evidence in one transaction."""

from datetime import date, timedelta

from .lean_skills import Assessment, SkillTarget
from .lean_training import _append, _latest
from .lean_values import LeanConflict, stored
from .skills_course_policy import graded
from .skills_groups import check_course_evidence
from .skills_records import append_event, blocked_items, current
from .skills_values import SkillsEvidence
from .systems import require_system


def _open(db, actor, command, *, review):
    row, course, progress = current(db, actor, command.code, review=review)
    if int(command.expected_version) != row["version"]:
        raise LeanConflict("stale_lean")
    if row["archived"]:
        raise LeanConflict("skills_archived")
    if progress.cancelled or progress.finished:
        raise LeanConflict("lean_transition")
    return row, course, progress


def _item(db, actor, row, course, progress, key):
    item = next((i for i in course.items if i.skill_id == key), None)
    if not item:
        raise LeanConflict("lean_missing")
    result = next(r for r in progress.results if r.skill_id == key)
    if result.state == "done":
        raise LeanConflict("lean_transition")
    if item.procedure_id:
        require_system(db, actor, "procedures")
    role = require_system(db, actor, "skills")
    if key in blocked_items(db, actor, role, row, course, progress):
        raise LeanConflict("skills_changed")
    return item, result


def _award(db, actor, row, course, item, result, evidence, *, trainer):
    # The operator never submits a level, trainer identity, expiry, grade or assessment date.
    today = date.today()
    expires = today + timedelta(days=item.renew_days) if item.renew_days else None
    method = {"self": "Self-check", "trainer": "Observed work", "quiz": "Quiz"}[item.check]
    if item.questions:
        method += f" {result.score}/{len(item.questions)}"
    if trainer:
        method += " · Supervisor approved"
    reference = f"{course.title} · {course.course_id} v{row['revision']} · TR/{row['code']} · {method}"
    target_row = _latest(db, row["employee_id"], item.skill_id)
    target = stored(SkillTarget, target_row["target"])
    assessment = Assessment(
        level=item.level,
        assessed_on=today,
        expires_on=expires,
        kind="course",
        evidence=reference,
        trainer=evidence.signature.name if trainer else None,
        procedure_id=item.procedure_id,
        procedure_revision=item.procedure_revision,
        manual=item.manual,
    )
    _append(db, actor, target, target_row["version"] + 1, assessment)
    return result.model_copy(update={"state": "done", "completed_on": today, "expires_on": expires})


def _record(db, actor, row, progress, action, evidence, changed=None):
    if changed:
        progress = progress.model_copy(
            update={"results": tuple(changed if r.skill_id == changed.skill_id else r for r in progress.results)}
        )
    version = row["version"] + 1
    append_event(db, actor, row["code"], version, progress, action, changed.skill_id if changed else None, evidence)
    outcome = "assessed" if changed and changed.state == "done" else "recorded"
    return outcome, version, "TR/" + row["code"]


def submit(db, actor, command):
    return grade(db, actor, command, *_open(db, actor, command, review=False), station_pass=False)


def grade(db, actor, command, row, course, progress, *, station_pass):
    """Both the signed learner and a verified station use the same evidence, retry and award rules."""
    item, result = _item(db, actor, row, course, progress, command.skill_id)
    if result.state == "locked":
        raise LeanConflict("skills_locked")
    if result.state != "open":
        raise LeanConflict("lean_transition")
    if (course.require_signature and not command.signature) or (course.require_photo and not command.photo):
        raise LeanConflict("skills_evidence")
    if command.reviewed_attempt != (result.attempts if result.review_required else None):
        raise LeanConflict("skills_evidence")
    check_course_evidence(db, command, photo=command.photo)
    if len(command.answers) != len(item.questions):
        raise LeanConflict("skills_answers")
    score = 0
    for question, answer in zip(item.questions, command.answers, strict=True):
        if answer >= len(question.choices):
            raise LeanConflict("skills_answers")
        score += int(answer == question.correct)
    passed = score == len(item.questions)
    result = graded(course, item, result, command.answers, score)
    evidence = SkillsEvidence(
        station_pass=station_pass,
        reviewed_attempt=command.reviewed_attempt,
        note=command.note,
        signature=command.signature,
        photo=command.photo,
        score=result.score,
        answers=command.answers,
    )
    if result.state == "done":
        result = _award(db, actor, row, course, item, result, evidence, trainer=False)
    return _record(db, actor, row, progress, "pass" if passed else "fail", evidence, result)


def _new_date(db, actor, row, course, progress, command):
    due = command.due_on
    planned = command.planned_on if "planned_on" in command.model_fields_set else progress.planned_on
    if due < date.today() or (planned and (planned > due or planned < date.today() and planned != progress.planned_on)):
        raise LeanConflict("skills_date")
    role = require_system(db, actor, "skills")
    if blocked_items(db, actor, role, row, course, progress):
        raise LeanConflict("skills_changed")
    updated = []
    for result in progress.results:
        if result.state != "done":
            last = _latest(db, row["employee_id"], result.skill_id)
            target = stored(SkillTarget, last["target"]).model_copy(update={"due_on": due})
            _append(db, actor, target, last["version"] + 1)
            result = result.model_copy(update={"target_version": last["version"] + 1})
        updated.append(result)
    return progress.model_copy(update={"due_on": due, "planned_on": planned, "results": tuple(updated)})


def decide(db, actor, command):
    row, course, progress = _open(db, actor, command, review=True)
    action = command.action
    evidence = SkillsEvidence(note=command.note, signature=command.signature, due_on=command.due_on)
    if action == "cancel":
        return _record(db, actor, row, progress.model_copy(update={"cancelled": True}), action, evidence)
    if action == "reschedule":
        changed = _new_date(db, actor, row, course, progress, command)
        evidence = evidence.model_copy(update={"planned_on": changed.planned_on})
        return _record(db, actor, row, changed, action, evidence)
    if row["assigned_sid"] == actor.sid:
        raise LeanConflict("skills_self")
    item, result = _item(db, actor, row, course, progress, command.skill_id)
    if action == "retry" and result.state == "locked" or action == "return" and result.state == "waiting":
        result = result.model_copy(
            update={"state": "open", "remaining": max(1, result.remaining), "feedback": command.note}
        )
    elif action == "approve" and result.state == "waiting":
        check_course_evidence(db, command, observation=command.note)
        result = _award(db, actor, row, course, item, result, evidence, trainer=True)
    else:
        raise LeanConflict("lean_transition")
    return _record(db, actor, row, progress, action, evidence, result)
