"""One bounded, supervisor-authorized snapshot of procedure activity and scheduled dates."""

from datetime import date, datetime, timedelta
from typing import Literal

from pydantic import Field, model_validator

from . import lean_task_store
from .api_contract import Cursor, Revision
from .dispatch_values import OperationId
from .history_names import history_names
from .lean_procedures import StepNumber
from .lean_task_store import _TASKS, _person
from .lean_task_values import TaskDate, TaskEmployee, TaskEventKind, TaskId, TaskZone
from .lean_values import LeanBody, LeanConflict, LeanId, LeanLabel, LeanResponse, LeanText
from .policy_values import Identity, Model
from .sop_access import RECORD_VISIBLE

LIMIT = 3000


class SopInsightPage(Model):
    source: Literal["records", "dates"]
    offset: int = Field(ge=0, le=2_147_483_647)


class SopInsightsQuery(LeanBody):
    page: SopInsightPage | None = None
    full_history: bool = False
    audit_ids: tuple[LeanId, ...] | None = Field(default=None, min_length=1, max_length=100)
    start_date: TaskDate | None = None
    end_date: TaskDate | None = None
    procedure_id: LeanId | None = None
    station: LeanLabel | None = None

    @model_validator(mode="after")
    def range(self):
        if self.audit_ids and (self.page or len(set(self.audit_ids)) != len(self.audit_ids)):
            raise ValueError("Select unique records on a separate audit read")
        if self.full_history and (self.start_date or self.end_date):
            raise ValueError("Choose all history or a date range")
        if (self.start_date is None) != (self.end_date is None):
            raise ValueError("Choose both dates or use the last 30 days")
        if self.start_date and self.end_date and self.start_date > self.end_date:
            raise ValueError("Start with the earlier date")
        return self


class _Instruction(Model):
    procedure_id: LeanId
    revision: Revision
    title: LeanLabel
    station: LeanLabel
    job: LeanLabel | None
    operation: Identity | None
    operation_id: OperationId | None
    serial: LeanLabel | None


class SopAuditRow(Model):
    """Details are requested in small groups and never returned on dashboard reads."""

    started_at: datetime | None
    quantity: int | None
    planned_seconds: int | None
    passed: tuple[StepNumber, ...]
    comment: LeanText | None
    resolution: LeanText | None


class SopInsightRecord(_Instruction):
    audit: SopAuditRow | None = Field(default=None, exclude_if=lambda value: value is None)
    record_id: LeanId
    recorded_at: datetime
    action: Literal["read", "run", "feedback"]
    actor: TaskEmployee
    operator_name: LeanLabel | None
    failed: tuple[StepNumber, ...]
    critical_failed: tuple[StepNumber, ...]
    stopped: bool
    resolved_at: datetime | None
    assignee: TaskEmployee | None
    assignment_version: Cursor
    task_id: TaskId | None
    due_on: TaskDate | None


class SopInsightTask(_Instruction):
    task_id: TaskId
    due_on: TaskDate
    due_at: datetime
    zone: TaskZone
    worker: TaskEmployee
    event: Cursor
    action: TaskEventKind | None
    missed: bool
    was_started: bool
    failed_count: int
    resolved: bool
    finished_at: datetime | None


class SopInsights(LeanResponse):
    audit_ready: bool | None = Field(default=None, exclude_if=lambda value: value is None)
    next_page: SopInsightPage | None = Field(default=None, exclude_if=lambda value: value is None)
    now: datetime
    start_date: TaskDate
    end_date: TaskDate
    records: tuple[SopInsightRecord, ...]
    dates: tuple[SopInsightTask, ...]


# A run belongs to a scheduled occurrence only through its immutable task event.
# A run made on Tuesday for Monday's deadline belongs to Tuesday's activity and
# Monday's schedule. Never use a matching procedure, job or date as a substitute.
_WINDOW = """
    r.recorded_at >= (%(start)s::date::timestamp AT TIME ZONE 'UTC')
    AND r.recorded_at < ((%(end)s::date + 1)::timestamp AT TIME ZONE 'UTC')
    AND (%(procedure)s::text IS NULL OR r.procedure_id=%(procedure)s)
    AND (%(audit_ids)s::text[] IS NULL OR r.record_id=ANY(%(audit_ids)s::text[]))
    AND NOT r.procedure_id=ANY(%(restricted_procedures)s::text[])
"""
_RECORDS = (
    _TASKS.format(
        where=f"""AND EXISTS (
        SELECT 1 FROM companion_service.lean_task_events h
        JOIN companion_service.lean_records r ON r.record_id=h.record_id
        WHERE h.task_id=p.task_id AND h.due_on=d.due_on AND {_WINDOW}
    )"""
    )
    + f"""
    SELECT r.record_id,r.recorded_at,r.procedure_id,r.revision::text AS revision,
        p.summary->>'title' AS title,coalesce(t.station,p.summary->>'station') AS station,
        r.action,r.actor_sid,r.details->>'operator_name' AS operator_name,
        r.details->>'job' AS job,r.details->>'operation' AS operation,
        (r.details->>'operation_id')::int AS operation_id,r.details->>'serial' AS serial,
        r.details->'failed' AS failed,r.details->'critical_failed' AS critical_failed,
        coalesce((r.details->>'stopped')::boolean,false) AS stopped,
        s.resolved_at,a.assignee,coalesce(a.version,0)::text AS assignment_version,
        t.task_id,t.due_on,
        CASE WHEN %(audit_ids)s::text[] IS NOT NULL THEN jsonb_build_object(
            'started_at', coalesce((r.details->>'started_at')::timestamptz,
                (SELECT b.recorded_at FROM companion_service.lean_task_events b
                 WHERE b.task_id=h.task_id AND b.due_on=h.due_on AND b.event=h.event-1
                 AND b.action='started' AND b.actor_sid=r.actor_sid)),
            'quantity', (r.details->>'quantity')::int,
            'fixed', (p.summary->>'planned_seconds')::bigint,
            'variable', (p.summary->>'seconds_per_part')::bigint,
            'answered', ARRAY(SELECT (a->>'step')::int FROM jsonb_array_elements(r.details->'answers') AS a),
            'comment', r.details->>'note', 'resolution',s.resolution
        ) END AS detail
    FROM companion_service.lean_records r
    JOIN companion_service.lean_procedures p ON p.procedure_id=r.procedure_id AND p.revision=r.revision
    LEFT JOIN companion_service.lean_task_events h ON h.record_id=r.record_id
    LEFT JOIN tasks t ON t.task_id=h.task_id AND t.due_on=h.due_on
    LEFT JOIN companion_service.lean_resolutions s ON s.record_id=r.record_id
    LEFT JOIN LATERAL (
        SELECT assignee,version FROM companion_service.sop_assignments
        WHERE record_id=r.record_id ORDER BY version DESC LIMIT 1
    ) a ON true
    WHERE {_WINDOW} AND (h.record_id IS NULL OR t.task_id IS NOT NULL)
    AND (%(station)s::text IS NULL OR lower(coalesce(t.station,p.summary->>'station'))=lower(%(station)s))
    AND {RECORD_VISIBLE}
    ORDER BY r.recorded_at DESC,r.record_id LIMIT %(limit)s OFFSET %(skip)s
"""
)
_DATES = (
    _TASKS.format(
        where="""AND d.due_on BETWEEN %(start)s AND %(end)s
        AND (%(procedure)s::text IS NULL OR p.procedure_id=%(procedure)s)
        AND (%(station)s::text IS NULL OR lower(p.station)=lower(%(station)s))"""
    )
    + """
    SELECT task_id,due_on,due_at,schedule->>'zone' AS zone,procedure_id,revision::text AS revision,
        title,station,job,operation,operation_id,serial,assignee,event::text AS event,action,
        missed,was_started,failed_count,resolved,finished_at
    FROM tasks ORDER BY due_at DESC,task_id,due_on LIMIT %(limit)s OFFSET %(skip)s
"""
)


def _record(row, names):
    actor, assignee = row.pop("actor_sid"), row.pop("assignee")
    row["failed"] = tuple(row["failed"])
    row["critical_failed"] = tuple(row["critical_failed"] or ())
    if detail := row.pop("detail", None):
        fixed = detail.pop("fixed")
        variable = detail.pop("variable")
        plan = (fixed or 0) + (variable or 0) * (detail["quantity"] or 1)
        started = detail.pop("started_at")
        row["audit"] = SopAuditRow(
            **{k: detail[k] for k in ("quantity", "comment", "resolution")},
            started_at=datetime.fromisoformat(started) if started else None,
            planned_seconds=plan if plan and row["action"] == "run" else None,
            passed=tuple(i for i in detail["answered"] if i not in row["failed"]),
        )
    return SopInsightRecord(**row, actor=_person(actor, names), assignee=_person(assignee, names) if assignee else None)


def insights(db, actor, query, role):
    now = lean_task_store.clock(db)
    end = query.end_date or now.date()
    start = date(2000, 1, 1) if query.full_history else query.start_date or end - timedelta(days=29)
    params = lean_task_store._scope(db, actor, role, now) | {
        "start": start,
        "end": end,
        "procedure": query.procedure_id,
        "station": query.station,
        "limit": LIMIT + 1,
        "audit_ids": list(query.audit_ids) if query.audit_ids else None,
        "skip": query.page.offset if query.page else 0,
    }
    # Older clients expect a refusal instead of a truncated dashboard. A newer
    # client may explicitly request continuations and validate the combined set.
    continuation = None
    records = []
    dates = []
    reading_dates = query.page and query.page.source == "dates"
    if not reading_dates:
        records = db.execute(_RECORDS, params).fetchall()
        if len(records) > LIMIT:
            if not query.page or query.audit_ids:
                raise LeanConflict("sop_insights_narrow")
            records = records[:LIMIT]
            continuation = SopInsightPage(source="records", offset=params["skip"] + LIMIT)
    if not query.audit_ids and not continuation:
        remaining = LIMIT - len(records)
        skip = params["skip"] if reading_dates else 0
        dates = db.execute(_DATES, params | {"limit": remaining + 1, "skip": skip}).fetchall()
        if len(dates) > remaining:
            if not query.page:
                raise LeanConflict("sop_insights_narrow")
            dates = dates[:remaining]
            continuation = SopInsightPage(source="dates", offset=skip + remaining)
    names = history_names(
        db, [sid for r in records for sid in (r["actor_sid"], r["assignee"])] + [d["assignee"] for d in dates]
    )
    return {
        "audit_ready": True,
        "next_page": continuation,
        "now": now,
        "start_date": start,
        "end_date": end,
        "records": tuple(_record(r, names) for r in records),
        "dates": tuple(SopInsightTask(worker=_person(d.pop("assignee"), names), **d) for d in dates),
    }
