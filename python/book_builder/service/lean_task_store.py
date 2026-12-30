"""Read an authorized slice of the schedule. No read creates or acknowledges work."""

from datetime import UTC
from zoneinfo import ZoneInfo

from psycopg.types.json import Jsonb

from . import sop_link_pause, sop_sites
from .history_names import history_names
from .lean_task_schema import has_quick
from .lean_task_values import TaskCounts, TaskEmployee, TaskEvidence, TaskItem, TaskProcedure, TaskSchedule
from .lean_values import LeanConflict, scan_grid, stored
from .sop_access import _active_access, blocked_ids, dispatch_scope, missing_permissions, reader_print
from .sop_values import SopCards
from .systems import employee_systems

PAGE = 20
HISTORY_PAGE = 10


def clock(db):
    return db.execute("SELECT clock_timestamp() AS at").fetchone()["at"].astimezone(UTC)


def eligible_sids(db, system="procedures", candidates=None):
    rows = db.execute(
        """
        WITH rule AS (SELECT mode,members FROM companion_service.system_changes
                      WHERE system_id=%s ORDER BY revision DESC LIMIT 1)
        SELECT p.sid FROM companion_service.principals p CROSS JOIN rule
        WHERE p.enabled AND rule.mode<>'off'
        AND (p.role='Administrator' OR rule.mode='everyone' OR p.sid=ANY(rule.members))
        AND (%s::text[] IS NULL OR p.sid=ANY(%s::text[]))
        """,
        (system, candidates, candidates),
    )
    return {row["sid"] for row in rows}


def employees(db, candidates=None):
    eligible = eligible_sids(db, candidates=candidates)
    names = history_names(db, eligible)
    return tuple(
        sorted((_person(sid, names) for sid in eligible), key=lambda person: (person.name.casefold(), person.sid))
    )


def options(db, actor, query, role):
    # A newer private draft must never hide an approved revision from the picker.
    sites = sop_sites.load(db)
    hidden = sorted(sites.blocked(actor.sid, True)) if sites else []
    allowed = None
    if sites:
        groups = sites.allowed(actor.sid, True)
        candidates = sites.people(actor.sid, True)
        allowed = sorted(
            sid
            for sid, supervisor in _active_access(db, candidates).items()
            if groups.intersection(sites.allowed(sid, supervisor))
        )
    rows = db.execute(
        """
        SELECT p.procedure_id,p.revision::text AS revision,p.summary->>'title' AS title,
            p.summary->>'station' AS station,p.operation,
            CASE WHEN %s THEN NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(p.content->'steps') step WHERE step->>'check' IS NOT NULL
            ) END AS quick_allowed
        FROM companion_service.lean_procedures p
        WHERE p.revision=(SELECT max(r.revision) FROM companion_service.lean_reviews r
                          WHERE r.procedure_id=p.procedure_id AND r.outcome='approved')
        AND NOT p.procedure_id=ANY(%s::text[])
        AND NOT EXISTS (SELECT 1 FROM companion_service.archived_procedures x WHERE x.procedure_id=p.procedure_id)
        AND strpos(p.search_key,%s)>0 ORDER BY title,p.procedure_id LIMIT 21 OFFSET %s
        """,
        (has_quick(db), hidden, query.search.casefold(), query.offset),
    ).fetchall()
    return {
        "now": clock(db),
        "employees": employees(db, allowed),
        "procedures": tuple(TaskProcedure(**row) for row in rows[:PAGE]),
        "next_offset": query.offset + PAGE if len(rows) > PAGE else None,
    }


# A handoff changes only the selected deadline. A released job additionally needs
# current Dispatch visibility at that exact operation number, even on a QR lookup.
_TASKS = """
    WITH visible AS (
        SELECT p.*,d.due_on,d.due_at,coalesce(e.event,0) AS event,e.action,
            coalesce(e.worker_sid,p.worker_sid) AS assignee,
            (%(now)s AT TIME ZONE (p.schedule->>'zone'))::date AS local_today,
            CASE WHEN e.action='done' THEN e.recorded_at END AS finished_at,
            (SELECT max(r.revision) FROM companion_service.lean_reviews r
                WHERE r.procedure_id=p.procedure_id AND r.outcome='approved') AS current_revision,
            (SELECT count(*) FROM companion_service.lean_task_events f
                WHERE f.task_id=p.task_id AND f.due_on=d.due_on AND f.action='failed') AS failed_count,
            EXISTS (SELECT 1 FROM companion_service.lean_task_events a
                    WHERE a.task_id=p.task_id AND a.due_on=d.due_on AND a.action='started') AS was_started,
            s.record_id IS NOT NULL AS resolved,
            -- A blocked crew remains assigned and can record a full inspection.
            -- Only the shortcut depends on this numbered step's live blocker.
            p.operation_id IS NULL OR (
                j.progress->'operations'->(p.operation_id-1)->>'status' <> 'blocked'
                AND j.progress->'operations'->(p.operation_id-1)->>'blocker' IS NULL
            ) AS quick_step_open,
            p.operation_id IS NULL OR (
                coalesce(e.worker_sid,p.worker_sid)=ANY(j.assigned_sids)
                AND j.progress->'operations'->(p.operation_id-1)->'worker_sids' ? coalesce(e.worker_sid,p.worker_sid)
            ) AS on_step
        FROM companion_service.lean_task_plans p JOIN companion_service.lean_task_dates d USING(task_id)
        LEFT JOIN LATERAL (
            SELECT event,action,worker_sid,record_id,recorded_at FROM companion_service.lean_task_events
            WHERE task_id=d.task_id AND due_on=d.due_on ORDER BY event DESC LIMIT 1
        ) e ON true
        LEFT JOIN companion_service.lean_resolutions s ON s.record_id=e.record_id
        LEFT JOIN companion_service.dispatch_current j ON p.operation_id IS NOT NULL AND j.job_id=p.job
        WHERE (%(team)s OR coalesce(e.worker_sid,p.worker_sid)=%(sid)s)
          AND NOT p.procedure_id=ANY(%(restricted_procedures)s::text[])
          AND (p.operation_id IS NULL OR (%(dispatch)s AND j.job_id IS NOT NULL
              AND (%(dispatch_supervisor)s OR (%(sid)s=ANY(j.assigned_sids)
                   AND j.progress->'operations'->(p.operation_id-1)->'worker_sids' ? %(sid)s))))
          {where}
    ), tasks AS (
        SELECT *,
            coalesce(action NOT IN ('done','cancelled'),true) AS pending,
            due_on=local_today AS today,
            due_at BETWEEN %(now)s AND %(now)s + make_interval(mins => (schedule->>'remind_minutes')::integer)
                AS due_soon,
            action IS DISTINCT FROM 'cancelled' AND coalesce(finished_at,%(now)s)>due_at AS missed
        FROM visible
    )
"""

# Use the same assignment, handoff and dispatch checks as the task board when
# filtering an instruction library by tracked work. Never match a replaced revision.
VISIBLE_TASK_REVISIONS = (
    _TASKS.format(where="AND e.action IS DISTINCT FROM 'cancelled'") + "SELECT procedure_id,revision FROM visible"
)

_VIEWS = {
    "work": "pending AND (due_on<=local_today OR due_soon)",
    "today": "today AND action IS DISTINCT FROM 'cancelled'",
    "planned": "pending AND due_on>local_today",
    "missed": "missed",
    "failed": "failed_count>0",
    "done": "action='done'",
    "cancelled": "action='cancelled'",
    "all": "true",
}
_COUNTS = ",".join(f'count(*) FILTER (WHERE {condition}) AS "{name}"' for name, condition in _VIEWS.items())

# The record writer uses Python casefold. PostgreSQL lower cannot fold e.g. ß to ss.
# Collect only distinct non-ASCII labels during the existing authorized count, never every deadline.
_REMINDER_LABELS = f"""
    ,array_agg(DISTINCT job) FILTER (WHERE {_VIEWS["work"]} AND octet_length(job)<>length(job))
     || array_agg(DISTINCT operation) FILTER (WHERE {_VIEWS["work"]} AND octet_length(operation)<>length(operation))
       AS labels
"""
# Match lean_instructions._held: if either number is absent, compare the operation names.
# A separate run can stop a check with no task event. Rank that hold before taking the page.
_OPERATION_HELD = """
        EXISTS (
            SELECT 1 FROM companion_service.lean_records r
            WHERE r.held AND r.procedure_id=t.procedure_id
              AND r.job=coalesce(%(folded)s::jsonb->>t.job,lower(t.job COLLATE "C")) COLLATE "default"
              AND coalesce((r.details->>'operation_id')=t.operation_id::text,
                  btrim(r.operation)=coalesce(%(folded)s::jsonb->>t.operation,lower(t.operation COLLATE "C")))
              AND NOT EXISTS (SELECT 1 FROM companion_service.lean_resolutions s WHERE s.record_id=r.record_id)
        ) AS operation_held
"""
_REMINDER_PAGE = f"""
    SELECT * FROM (
        SELECT t.*, {_OPERATION_HELD}
        FROM tasks t WHERE {_VIEWS["work"]}
    ) reminders
    ORDER BY missed DESC,(operation_held OR coalesce(action='failed',false)) DESC,due_at,task_id
    LIMIT %(limit)s OFFSET %(offset)s
"""


def _scope(db, actor, role, now, mine=False):
    access = employee_systems(db, actor, role)
    return dispatch_scope(actor, access) | {
        "now": now,
        "team": not mine and "procedures" in access.supervised,
        "restricted_procedures": blocked_ids(db, actor.sid, "procedures" in access.supervised),
    }


def one(db, actor, role, query, now):
    where = "AND p.task_id=%(key)s AND d.due_on=%(day)s"
    params = _scope(db, actor, role, now) | {"key": query.task_id, "day": query.due_on}
    sql = _TASKS.format(where=where) + "SELECT tasks.*, %(team)s AS supervisor FROM tasks"
    row = db.execute(sql, params).fetchone()
    if not row:
        raise LeanConflict("lean_missing")
    return row


def _person(sid, names):
    return TaskEmployee(sid=sid, name=names.get(sid, sid))


def with_quick(db, rows):
    """Fetch only the visible page's opted-in plans. Older services have none."""
    ids = {r["task_id"] for r in rows if not r["was_started"] and r["action"] != "cancelled"}
    if not ids or not has_quick(db):
        return rows
    plans = db.execute(
        "SELECT task_id,language FROM companion_service.lean_task_quick WHERE task_id=ANY(%s::text[])",
        (list(ids),),
    )
    languages = {plan["task_id"]: plan["language"] for plan in plans}
    return [row | {"quick_plan": languages.get(row["task_id"])} for row in rows]


def quick_language(row):
    """Only a fresh, on-time date can skip the full run, even after a handoff."""
    if (
        row["action"] not in (None, "moved")
        or row["was_started"]
        or row["failed_count"]
        or not row["quick_step_open"]
        or not row["today"]
        or row["missed"]
        or row["revision"] != row["current_revision"]
    ):
        return None
    return row.get("quick_plan")


def _item(row, names, enabled, paused, history=()):
    if row["action"] in ("started", "done", "cancelled"):
        status = row["action"]
    elif row["action"] == "failed":
        status = "recheck" if row["resolved"] else "held"
    else:
        status = "planned" if row["due_on"] > row["local_today"] else "due"
    schedule = row["schedule"]
    worker_enabled = (row["task_id"], row["assignee"]) in enabled
    blocked = row["operation_held"] or (row["procedure_id"], str(row["revision"])) in paused
    return TaskItem(
        task_id=row["task_id"],
        due_on=row["due_on"],
        due_at=row["due_at"].astimezone(ZoneInfo(schedule["zone"])),
        schedule=stored(TaskSchedule, schedule),
        procedure_id=row["procedure_id"],
        revision=str(row["revision"]),
        current=str(row["current_revision"]),
        title=row["title"],
        station=row["station"],
        worker=_person(row["assignee"], names),
        worker_enabled=worker_enabled,
        quick_language=quick_language(row) if worker_enabled and not blocked else None,
        original_worker=_person(row["worker_sid"], names),
        assigned_by=_person(row["actor_sid"], names),
        assigned_at=row["assigned_at"],
        job=row["job"],
        operation=row["operation"],
        operation_id=row["operation_id"],
        serial=row["serial"],
        instruction=row["instruction"],
        event=str(row["event"]),
        status=status,
        today=row["today"],
        missed=row["missed"],
        reminder=row["pending"] and row["due_soon"],
        operation_held=row["operation_held"],
        failed_count=row["failed_count"],
        was_started=row["was_started"],
        finished_at=row["finished_at"],
        history=history,
    )


def _people(db, rows):
    names = history_names(db, (row[key] for row in rows for key in ("assignee", "worker_sid", "actor_sid")))
    revisions = {(row["procedure_id"], row["revision"]) for row in rows if quick_language(row)}
    return names, _enabled(db, rows), sop_link_pause.paused(db, revisions)


def _enabled(db, rows):
    denied = missing_permissions(db, {row["procedure_id"] for row in rows}, {row["assignee"] for row in rows})
    linked = list({row["assignee"] for row in rows if row["operation_id"] is not None})
    dispatch = eligible_sids(db, "dispatch", linked) if linked else set()
    return {
        (row["task_id"], row["assignee"])
        for row in rows
        if row["procedure_id"] not in denied.get(row["assignee"], ())
        and row["on_step"]
        and (row["operation_id"] is None or row["assignee"] in dispatch)
    }


def alert_rows(db, actor, role, now, *, mine):
    """Use the board's live access, deadline and hold rules without loading titles, names or instructions."""
    params = _scope(db, actor, role, now, mine)
    base = _TASKS.format(where="AND (d.due_at<%(now)s OR e.action='failed')")
    labels = db.execute(base + "SELECT count(*)" + _REMINDER_LABELS + " FROM tasks", params).fetchone()
    params["folded"] = Jsonb({label: label.casefold() for label in labels["labels"] or ()})
    rows = db.execute(
        base
        + f"""
        SELECT task_id,due_on,procedure_id,revision,current_revision,pending,missed,assignee,
               on_step,operation_id,action,resolved,{_OPERATION_HELD}
          FROM tasks t WHERE pending AND revision=current_revision
           AND (missed OR (action='failed' AND NOT resolved))
        """,
        params,
    )
    while page := rows.fetchmany(250):
        enabled = _enabled(db, page)
        for row in page:
            if (row["task_id"], row["assignee"]) in enabled:
                yield row


def board(db, actor, query, role):
    now = clock(db)
    params = _scope(db, actor, role, now, query.mine)
    where = []
    for expression, field, value in (
        ("p.procedure_id=%(procedure_id)s", "procedure_id", query.procedure_id),
        ("p.task_id=%(task_id)s", "task_id", query.task_id),
        ("strpos(p.search_key,%(search)s)>0", "search", query.search.casefold()),
        ("strpos(lower(p.station),lower(%(station)s))>0", "station", query.station),
        ("coalesce(e.worker_sid,p.worker_sid)=%(worker)s", "worker", query.worker_sid),
        ("d.due_on>=%(start)s", "start", query.from_on),
        ("d.due_on<=%(end)s", "end", query.to_on),
    ):
        if value:
            where.append("AND " + expression)
            params[field] = value
    base = _TASKS.format(where=" ".join(where))
    reminders = query.view == "work" and query.prioritize_missed
    columns = _COUNTS + (_REMINDER_LABELS if reminders else "")
    totals = db.execute(base + "SELECT " + columns + " FROM tasks", params).fetchone()
    params.update(limit=PAGE, offset=query.offset)
    if reminders:
        params["folded"] = Jsonb({label: label.casefold() for label in totals.pop("labels") or ()})
        rows = db.execute(base + _REMINDER_PAGE, params).fetchall()
    else:
        rows = list(with_holds(db, _board_page(db, base, params, query)))
    counts = TaskCounts(**totals)
    rows = with_quick(db, rows)
    names, enabled, paused = _people(db, rows)
    return {
        "now": now,
        "items": tuple(_item(row, names, enabled, paused) for row in rows),
        "counts": counts,
        "next_offset": query.offset + PAGE if getattr(counts, query.view) > query.offset + PAGE else None,
    }


def _board_page(db, base, params, query):
    # Today stays in reach even with a long backlog. History opens with the most recent dates.
    order = "pending DESC,today DESC,due_at,task_id"
    if query.view == "work":
        order = "today DESC,due_soon DESC,due_at,task_id"
    if query.view in ("done", "cancelled", "missed", "failed"):
        order = "pending DESC,due_at DESC,task_id"
    if query.task_id and query.view == "all":
        order = "today DESC,pending DESC,missed DESC,CASE WHEN missed THEN due_at END DESC,due_at,task_id"
    statement = f"SELECT * FROM tasks WHERE {_VIEWS[query.view]} ORDER BY {order} LIMIT %(limit)s OFFSET %(offset)s"
    return db.execute(base + statement, params).fetchall()


def with_holds(db, rows):
    # Use the same job-wide/numbered-operation matching rule as ordinary procedure runs.
    from .lean_instructions import _held

    checked = {}
    for row in rows:
        key = (row["procedure_id"], row["job"], row["operation"], row["operation_id"])
        if key not in checked:
            checked[key] = _held(db, *key)
        yield row | {"operation_held": checked[key]}


def _history(db, query, row):
    from .lean_instructions import _content

    events = db.execute(
        """
        SELECT e.event,e.action,e.worker_sid,e.actor_sid,e.recorded_at,e.record_id,e.reason,
               e.photo->>'alt' AS photo_label,CASE WHEN %s THEN e.photo END AS photo,r.details,
               s.resolution,s.resolved_at,s.actor_sid AS resolved_by
        FROM companion_service.lean_task_events e
        LEFT JOIN companion_service.lean_records r ON r.record_id=e.record_id
        LEFT JOIN companion_service.lean_resolutions s ON s.record_id=e.record_id
        WHERE e.task_id=%s AND e.due_on=%s ORDER BY e.event DESC LIMIT 11 OFFSET %s
        """,
        (query.include_photos, query.task_id, query.due_on, query.offset),
    ).fetchall()
    names = history_names(db, (e[k] for e in events for k in ("actor_sid", "worker_sid", "resolved_by")))
    content = _content(db, row["procedure_id"], row["revision"]) if any(e["details"] for e in events) else None
    entries = []
    for event in events[:HISTORY_PAGE]:
        details = event["details"] or {}
        answers = []
        for answer in details.get("answers", []):
            step = content.steps[answer["step"] - 1]
            answers.append(answer | {"title": step.title, "unit": step.check.unit})
        entries.append(
            stored(
                TaskEvidence,
                {
                    "event": str(event["event"]),
                    "action": event["action"],
                    # A full submission always has a start event for this date.
                    "quick_complete": event["action"] == "done"
                    and not row["was_started"]
                    and bool(row.get("quick_plan")),
                    "at": event["recorded_at"].isoformat(),
                    "actor": _person(event["actor_sid"], names).model_dump(),
                    "worker": _person(event["worker_sid"], names).model_dump(),
                    "note": event["reason"] or details.get("note"),
                    "record_id": event["record_id"],
                    "language": details.get("language"),
                    "serial": details.get("serial"),
                    "answers": answers,
                    "failed": details.get("failed", []),
                    "stopped": details.get("stopped", False),
                    "photo": event["photo"],
                    "photo_label": event["photo_label"],
                    "resolution": event["resolution"],
                    "resolved_at": event["resolved_at"].isoformat() if event["resolved_at"] else None,
                    "resolved_by": _person(event["resolved_by"], names).model_dump() if event["resolved_by"] else None,
                },
            )
        )
    return tuple(entries), (query.offset + HISTORY_PAGE if len(events) > HISTORY_PAGE else None)


def _assigned_cards(db, row):
    result = db.execute(
        """
        SELECT content #> '{paper,cards}' AS cards FROM companion_service.lean_procedures
        WHERE procedure_id=%s AND revision=%s
        """,
        (row["procedure_id"], row["revision"]),
    ).fetchone()
    if not result:
        raise LeanConflict("lean_missing")
    return stored(SopCards, result["cards"]) if result["cards"] is not None else None


def detail(db, actor, query, role):
    now = clock(db)
    row = with_quick(db, [one(db, actor, role, query, now)])[0]
    names, enabled, paused = _people(db, [row])
    history, offset = _history(db, query, row)
    key = "TASK/" + query.task_id
    printable = reader_print(db, row["supervisor"])
    return {
        "now": now,
        "item": _item(next(with_holds(db, [row])), names, enabled, paused, history),
        "reader_print": printable,
        "cards": _assigned_cards(db, row) if printable else None,
        "grid": scan_grid(key + "/" + query.due_on.isoformat()),
        "series_grid": scan_grid(key),
        "next_offset": offset,
    }
