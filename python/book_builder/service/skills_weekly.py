"""Weekly Skills counts for one owner. The caller handles opt-in, scheduling and delivery."""

from datetime import date, timedelta

from . import skills_matrix
from .lean_training import _skill_name
from .lean_values import LeanConflict
from .skills_matrix_schema import has_skills_matrix
from .store import Forbidden
from .systems import require_system

# Reuse the dashboard's bounded catalog and target reads. Never send a partial digest.
_MAX_PAGES = 10
_BUCKETS = ("planned", "expiring", "overdue", "attention")


def _owned(definition, stamp, sid):
    return not definition.archived and (
        (definition.supervisor_sid == sid and stamp.supervisor_active)
        or (definition.second_supervisor_sid == sid and stamp.second_supervisor_active)
    )


def _cells(page, owned):
    """A dashboard page can contain other owners and different requirements for one pair."""
    people = {person.employee_id for person in page["people"]}
    choices = {choice.skill_id: choice for choice in page["choices"]}
    rows = {(row.target.employee_id, row.target.skill_id): row for row in page["targets"] if not row.target.archived}
    for matrix in page["dashboard"]:
        if matrix.matrix_id not in owned:
            continue
        current = skills_matrix._current_choices(matrix, choices)
        for requirement in matrix.skills:
            if requirement.skill_id not in current:
                continue
            for employee in matrix.employees:
                pair = (employee, requirement.skill_id)
                row = rows.get(pair)
                if employee not in people or row is None:
                    continue
                if _skill_name(row.target.skill) != _skill_name(requirement.skill):
                    continue
                if requirement.procedure_id and row.target.procedure_id != requirement.procedure_id:
                    continue
                yield matrix.matrix_id, pair, requirement.level, row


def _categories(row, matrix_id, level, today, end):
    """Use the matrix level for qualification and the personal target for its due date."""
    # A present null means the date was explicitly cleared for this matrix.
    plan = row.matrix_plans.get(matrix_id, row.planned_on)
    expires = row.expires_on
    expired = expires is not None and expires < today
    gaps = set(row.gaps) - {"expired"}  # Anchor the window to the caller's service date.
    qualified = (
        row.assessed_on is not None
        and (row.level or 0) >= level
        and not expired
        and not gaps.difference({"below_target"})
    )
    if plan is not None and today <= plan <= end:
        yield "planned"
    if qualified and expires is not None and today <= expires <= end:
        yield "expiring"
    due = row.target.due_on
    # A late personal target can apply only while this matrix is also below its requirement.
    missed_target = not qualified and bool(gaps) and due is not None and due < today
    if expired or (plan is not None and plan < today) or missed_target:
        yield "overdue"
    elif not qualified and plan is None:
        yield "attention"


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def actionable(counts):
    return any(counts[key] for key in _BUCKETS)


def message(counts, day):
    # Matrix and employee identities stay in Skills, where access is checked again.
    end = day + timedelta(days=6)
    return (
        f"Training summary for the week of {monday(day).isoformat()}\n"
        f"Next seven days ({day.isoformat()} to {end.isoformat()})\n"
        f"Planned: {counts['planned']}\nExpiring: {counts['expiring']}\n"
        f"Overdue: {counts['overdue']}\nNeeds attention: {counts['attention']}\n"
        "A scheduled renewal can also be expiring. Sign in to Companion and open Skills for details."
    )


def for_reminders(db, actor, role, context, today: date) -> dict[str, int]:
    """Pause a too-large summary without hiding opt-out or unrelated reminders."""
    try:
        return summary(db, actor, role, context, today)
    except LeanConflict as error:
        if error.args != ("skills_narrow",):
            raise
        # The same paused state used when an owner has no current matrices.
        # Enabling a new summary still requires a complete dashboard.
        return dict.fromkeys(("matrices", *_BUCKETS), 0)


def summary(db, actor, role, context, today: date) -> dict[str, int]:
    """Count current owned matrices and distinct employee/skill pairs per category.

    The caller provides the validated service context and a consistent read transaction.
    Pending means an active unmet requirement without a plan, excluding overdue work.
    A booked renewal can also be expiring or overdue. Never sum the four counts as people.
    Missing targets, archived targets and unavailable matrix cells are outside this digest.
    """
    empty = dict.fromkeys(("matrices", *_BUCKETS), 0)
    if actor.sid != context.actor_sid or not has_skills_matrix(db):
        return empty
    try:
        if require_system(db, actor, "skills", supervise=True) != role:
            return empty
    except Forbidden:
        return empty

    owned = set()
    buckets = {key: set() for key in _BUCKETS}
    end = today + timedelta(days=6)
    offset = 0
    for _ in range(_MAX_PAGES):
        query = skills_matrix.SkillsMatricesQuery(
            expected_context=context, dashboard=True, owned_only=True, offset=offset
        )
        page = skills_matrix.matrices(db, actor, query, role)
        stamps = {item.matrix_id: item for item in page["items"]}
        owned.update(
            matrix.matrix_id for matrix in page["dashboard"] if _owned(matrix, stamps[matrix.matrix_id], actor.sid)
        )
        for matrix_id, pair, level, row in _cells(page, owned):
            for key in _categories(row, matrix_id, level, today, end):
                buckets[key].add(pair)
        next_offset = page["next_offset"]
        if next_offset is None:
            return {"matrices": len(owned), **{key: len(pairs) for key, pairs in buckets.items()}}
        if next_offset <= offset:
            raise LeanConflict("skills_narrow")
        offset = next_offset
    raise LeanConflict("skills_narrow")
