"""Account-wide training activity, with one count per record independent of matrices or groups."""

from datetime import datetime, time, timedelta

from .lean_skills import SkillsQuery
from .lean_training import coverage
from .lean_values import LeanConflict
from .skills_matrix_values import SkillsAnalytics


def analytics(db, actor, query, role, today):
    since = today - timedelta(days=29)
    through = today + timedelta(days=30)
    start = datetime.combine(since, time.min).astimezone()
    end = datetime.combine(today + timedelta(days=1), time.min).astimezone()
    totals = db.execute(
        "WITH profiles AS (SELECT DISTINCT ON (employee_id) employee_id,archived "
        "FROM companion_service.skills_people ORDER BY employee_id,version DESC), "
        "latest AS (SELECT DISTINCT ON (code) code,progress FROM companion_service.skills_events "
        "ORDER BY code,version DESC) "
        "SELECT (SELECT count(*) FROM profiles WHERE NOT archived) AS active_people, "
        "(SELECT count(*) FROM companion_service.skills_people WHERE version=1 "
        "AND recorded_at >= %s AND recorded_at < %s) AS recent_people, "
        "(SELECT count(*) FROM latest WHERE progress->>'cancelled'='false' "
        "AND jsonb_array_length(progress->'results') > 0 "
        "AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(progress->'results') r "
        "WHERE r->>'state' IS DISTINCT FROM 'done')) AS course_completions, "
        "count(*) AS assessments, count(*) FILTER (WHERE recorded_at >= %s AND recorded_at < %s) AS recent_assessments "
        "FROM companion_service.lean_training WHERE assessment IS NOT NULL",
        (start, end, start, end),
    ).fetchone()
    # Stream the same active-target pages as the matrix. Never materialize a full roster or
    # return outcomes, witnesses, people or assignment references in the analytics payload.
    active = planned = past = expired = expiring = 0
    page = SkillsQuery(expected_context=query.expected_context)
    while True:
        rows = coverage(db, actor, page, role)
        if rows["today"] != today:
            raise LeanConflict("stale_lean")
        for row in rows["items"]:
            active += 1
            if row.planned_on:
                planned += 1
                past += int(row.planned_on < today)
            if row.expires_on:
                expired += int(row.expires_on < today)
                expiring += int(today <= row.expires_on <= through)
        if rows["next_offset"] is None:
            break
        page = page.model_copy(update={"offset": rows["next_offset"]})
    return SkillsAnalytics(
        **totals,
        since=since,
        expires_through=through,
        active_targets=active,
        planned=planned,
        past_plan=past,
        expired=expired,
        expiring=expiring,
    )
