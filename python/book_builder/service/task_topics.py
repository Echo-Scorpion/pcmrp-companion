"""Small, recipient-scoped counts for workflow reminders. No addresses or work text in receipts."""

from datetime import timedelta
from hashlib import sha256

from . import lean_task_alerts as alerts
from . import skills_manuals, skills_records, sop_approval_queue, sop_feedback, sop_sources
from .lean_values import stored
from .skills_people import personal_id
from .skills_schema import has_skills
from .skills_values import SkillsCourse, SkillsProgress, SkillsQueryMine
from .sop_access import blocked_ids
from .sop_values import SopDocumentSource


def _token(*parts):
    return sha256("\0".join(map(str, parts)).encode("utf-8")).hexdigest()


def training_profile(db, actor):
    """Use the latest uninterrupted link, so reconnecting even the same profile needs fresh consent."""
    if not has_skills(db) or not (person := personal_id(db, actor)):
        return None
    boundary = db.execute(
        "SELECT coalesce(max(version),0) AS prior FROM companion_service.skills_people "
        "WHERE employee_id=%s AND (archived OR account_sid IS DISTINCT FROM %s)",
        (person, actor.sid),
    ).fetchone()["prior"]
    return person, boundary, _token("link", actor.sid, person, boundary)


def _notice(topic, day, *source):
    return alerts.Occurrence(_token(topic, *source), day, topic)


def _procedure_items(db, actor, today, selected, *, documents):
    blocked = blocked_ids(db, actor.sid, True)
    assigned = sop_approval_queue.outstanding(db, actor.sid) if "approvals" in selected else {}
    # The same latest-draft, distinct reviewer and current-approved rules as the catalog.
    # No task, job, private note, or employee name is needed for any of these counts.
    rows = db.execute(
        """
        SELECT p.procedure_id,p.revision,(p.changed_at AT TIME ZONE 'UTC')::date AS created,
               (r.reviewed_at AT TIME ZONE 'UTC')::date AS decided,r.outcome,
               (p.summary->>'review_on')::date AS due,
               CASE WHEN %(documents)s AND r.outcome IS NULL THEN ARRAY(
                   SELECT step->'document_source' FROM jsonb_array_elements(p.content->'steps') step
                   WHERE step ? 'document_source'
               ) END AS sources
        FROM companion_service.lean_procedures p
        LEFT JOIN companion_service.lean_reviews r
            ON r.procedure_id=p.procedure_id AND r.revision=p.revision AND r.outcome IN ('approved','returned')
        WHERE NOT p.procedure_id=ANY(%(hidden)s::text[])
            AND NOT EXISTS (SELECT 1 FROM companion_service.archived_procedures x WHERE x.procedure_id=p.procedure_id)
            AND ((r.outcome IS NULL AND p.procedure_id=ANY(%(assigned)s::text[])) OR
                 (%(returns)s AND r.outcome='returned' AND p.actor_sid=%(sid)s AND r.actor_sid<>%(sid)s)
                 OR (%(reviews)s AND r.outcome='approved' AND (p.summary->>'review_on')::date<=%(today)s
                     AND CASE WHEN p.summary ? '_owner_sid' THEN p.summary->>'_owner_sid'
                              ELSE p.actor_sid END=%(sid)s))
            AND (r.outcome='approved' AND p.revision=(
                SELECT max(a.revision) FROM companion_service.lean_reviews a
                WHERE a.procedure_id=p.procedure_id AND a.outcome='approved')
                OR r.outcome IS DISTINCT FROM 'approved' AND p.revision=(
                SELECT max(v.revision) FROM companion_service.lean_procedures v WHERE v.procedure_id=p.procedure_id))
        """,
        {
            "hidden": blocked,
            "documents": documents,
            "assigned": list(assigned),
            "sid": actor.sid,
            "returns": "returns" in selected,
            "reviews": "reviews" in selected,
            "today": today,
        },
    )
    for row in rows:
        key, revision = row["procedure_id"], row["revision"]
        # Reviewers also need access to sources removed since the last release. Use the
        # same live approval restrictions for counts, reservations and final handoffs.
        if not documents and sop_sources._review_needs_documents(db, key, revision):
            continue
        if assigned.get(key) == revision:
            sources = {n: stored(SopDocumentSource, item) for n, item in enumerate(row["sources"] or (), 1)}
            if any(source.state != "current" for source in sop_sources._status(db, sources)):
                continue
            yield _notice("approvals", row["created"], key, revision)
        elif row["outcome"] == "returned" and "returns" in selected:
            yield _notice("returns", row["decided"], key, revision)
        elif row["outcome"] == "approved" and "reviews" in selected:
            yield _notice("reviews", row["due"], key, revision)


def _courses(db, actor, role, profile, hidden, can_read, through):
    person = profile[0]
    # Do not load old course content to check a date. Recheck the selected rows below
    # using the same document, procedure, target and learner controls as My training.
    due = db.execute(
        "SELECT a.code FROM companion_service.skills_assignments a "
        "JOIN LATERAL (SELECT progress FROM companion_service.skills_events WHERE code=a.code "
        "ORDER BY version DESC LIMIT 1) e ON true "
        "WHERE a.employee_id=%s AND (e.progress->>'due_on')::date<=%s "
        "AND e.progress->>'cancelled'='false' AND EXISTS ("
        "SELECT 1 FROM jsonb_array_elements(e.progress->'results') r WHERE r->>'state'<>'done')",
        (person, through),
    ).fetchall()
    if not due:
        return
    rows = skills_records.assignment_rows(
        db,
        employees=[person],
        codes=[row["code"] for row in due],
        hidden=hidden,
        slips=True,
        documents=skills_manuals.enabled(db, actor, role),
    )
    for row in rows:
        if row["archived"] or row["account_sid"] != actor.sid or row["assigned_sid"] != actor.sid:
            continue
        progress = stored(SkillsProgress, row["progress"])
        if progress.cancelled or progress.finished or not progress.due_on or progress.due_on > through:
            continue
        course = stored(SkillsCourse, row["course"])
        if not can_read and any(item.procedure_id for item in course.items):
            continue
        if skills_records.blocked_items(db, actor, role, row, course, progress):
            continue
        yield _notice("training_due", progress.due_on, person, "assignment", row["code"])


def _course_targets(db, person):
    # A multi-step assignment issues one target per step. Never turn those dates into
    # standalone alerts, even after cancellation, a reschedule or loss of course access.
    rows = db.execute(
        "SELECT r->>'skill_id' AS skill_id, "
        "coalesce(r->>'target_version',a.target_versions->>(r->>'skill_id'))::bigint AS target_version "
        "FROM companion_service.skills_assignments a "
        "JOIN LATERAL (SELECT progress FROM companion_service.skills_events WHERE code=a.code "
        "ORDER BY version DESC LIMIT 1) e ON true "
        "CROSS JOIN LATERAL jsonb_array_elements(e.progress->'results') r "
        "WHERE a.employee_id=%s",
        (person,),
    ).fetchall()
    return {(r["skill_id"], r["target_version"]) for r in rows}


def _training_items(db, actor, role, rights, profile, context, today, selected):
    through = today + timedelta(days=7)
    can_read = "procedures" in rights.enabled
    hidden = blocked_ids(db, actor.sid, "procedures" in rights.supervised) if can_read else []
    issued = set()
    if "training_due" in selected:
        yield from _courses(db, actor, role, profile, hidden, can_read, through)
        issued = _course_targets(db, profile[0])
    # Use the same current-target, identity, assessment and document rules as My training.
    query = SkillsQueryMine(expected_context=context)
    for row in skills_records._targets(db, actor, role, profile[0], query):
        item = row.target
        if (
            item.archived
            or item.procedure_id
            and (not can_read or item.procedure_id in hidden or not row.current_revision)
            or {"unavailable", "archived", "name_conflict"}.intersection(row.gaps)
        ):
            continue
        if row.expires_on and row.expires_on < today:
            if "training_expired" in selected:
                yield _notice("training_expired", row.expires_on, profile[0], "renewal", item.skill_id, row.assessed_on)
        elif "training_due" in selected:
            if row.expires_on and row.expires_on <= through:
                yield _notice("training_due", row.expires_on, profile[0], "renewal", item.skill_id, row.assessed_on)
            elif (
                item.due_on and item.due_on <= through and row.gaps and (item.skill_id, int(row.version)) not in issued
            ):
                yield _notice("training_due", item.due_on, profile[0], "target", item.skill_id)


def options(db, actor, rights, *, training_only=False):
    available = []
    if not training_only and "procedures" in rights.supervised:
        available.extend(alerts.PROCEDURE_TOPICS)
    profile = training_profile(db, actor) if "skills" in rights.enabled else None
    if profile:
        available.extend(alerts.TRAINING_TOPICS)
    return available, profile


def collect(db, actor, role, rights, context, today, profile, selected):
    result = set()
    if "procedures" in rights.supervised:
        if "feedback" in selected:
            result.update(
                _notice("feedback", row["day"], row["record_id"])
                for row in sop_feedback.author_alerts(db, actor, rights)
            )
        if set(selected).intersection(alerts.PROCEDURE_TOPICS):
            result.update(_procedure_items(db, actor, today, selected, documents="documents" in rights.enabled))
    if profile and "skills" in rights.enabled and set(selected).intersection(alerts.TRAINING_TOPICS):
        result.update(_training_items(db, actor, role, rights, profile, context, today, selected))
    return result
