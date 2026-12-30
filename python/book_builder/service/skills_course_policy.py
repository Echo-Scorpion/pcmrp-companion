"""Course rules are fixed at assignment. A name never grants supervision or changes an account."""

from collections import Counter

from . import skills_matrix_plans
from .lean_values import LeanConflict
from .skills_values import SkillsCorrection


def managers(db):
    from .skills_matrix import _supervisors

    choices = _supervisors(db).values()
    counts = Counter(row.name.casefold() for row in choices)
    return {row.name: row.sid for row in choices if counts[row.name.casefold()] == 1}


def bind_manager(db, course, previous, version):
    """Store a principal only on the server. Renaming a user cannot transfer an existing notice."""
    if not (course.manager_name or course.notify_manager_on_failure):
        return
    if not skills_matrix_plans.installed(db):
        raise LeanConflict("skills_install")
    if course.manager_name:
        chosen = managers(db).get(course.manager_name)
        if not chosen:
            raise LeanConflict("skills_changed")
        if previous and previous["course"].get("manager_name") == course.manager_name:
            before = db.execute(
                "SELECT manager_sid FROM companion_service.skills_course_managers WHERE course_id=%s AND revision=%s",
                (course.course_id, version - 1),
            ).fetchone()
            if not before or before["manager_sid"] != chosen:
                raise LeanConflict("skills_changed")
    else:
        from .skills_matrix import _supervisors

        chosen = db.execute(
            "SELECT actor_sid FROM companion_service.skills_courses WHERE course_id=%s AND version=1",
            (course.course_id,),
        ).fetchone()["actor_sid"]
        if chosen not in _supervisors(db):
            raise LeanConflict("skills_changed")
    db.execute(
        "INSERT INTO companion_service.skills_course_managers(course_id,revision,manager_sid) VALUES (%s,%s,%s)",
        (course.course_id, version, chosen),
    )


def notifications(db, actor, rows):
    """Return only failed, still open assignments from this manager's permitted queue."""
    if not rows or not skills_matrix_plans.installed(db):
        return set()
    keys = {
        (row["course_id"], row["revision"])
        for row in db.execute(
            "SELECT m.course_id,m.revision FROM companion_service.skills_course_managers m "
            "JOIN companion_service.skills_courses c ON c.course_id=m.course_id AND c.version=m.revision "
            "WHERE m.manager_sid=%s AND c.course->>'notify_manager_on_failure'='true'",
            (actor.sid,),
        )
    }
    if not keys:
        return set()
    return {
        row["code"]
        for row in rows
        if (row["course_id"], row["revision"]) in keys
        and not row["archived"]
        and not row["progress"]["cancelled"]
        and any(
            result.get("score") is not None and result["state"] in ("locked", "open") and not result.get("feedback")
            for result in row["progress"]["results"]
        )
    }


def graded(course, item, result, answers, score):
    passed = score == len(item.questions)
    remaining = result.remaining if course.unlimited_retries else result.remaining - 1
    if passed:
        state = "waiting" if item.needs_trainer or course.level_write_mode == "manager_sign_off" else "done"
    else:
        state = "locked" if course.lock_on_failure or not remaining else "open"
    # Return just the missed answers, only for an opted-in failed check. The full key stays private.
    corrections = (
        tuple(
            SkillsCorrection(question=n, answer=question.choices[question.correct])
            for n, (question, answer) in enumerate(zip(item.questions, answers, strict=True), 1)
            if question.correct != answer
        )
        if not passed and course.reveal_answers_on_failure
        else ()
    )
    return result.model_copy(
        update={
            "state": state,
            "attempts": result.attempts + 1,
            "remaining": remaining,
            "score": score if item.questions else None,
            "feedback": None,
            "review_required": not passed and course.reopen_before_retry,
            "corrections": corrections,
        }
    )
