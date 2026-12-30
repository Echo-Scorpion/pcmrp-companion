"""Closed task contracts. A schedule publishes exact instants, never workstation-local dates."""

from calendar import monthrange
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from pydantic import Field, model_validator

from .api_contract import Cursor, Revision
from .dispatch_values import OperationId
from .lean_procedures import Language, ProcedureAnswer, StepNumber
from .lean_schedule import TaskDate, TaskSchedule
from .lean_schedule import TaskZone as TaskZone
from .lean_values import (
    LeanBody,
    LeanGrid,
    LeanId,
    LeanLabel,
    LeanOffset,
    LeanPhoto,
    LeanQuery,
    LeanResponse,
    LeanSearch,
    LeanText,
)
from .policy_values import Identity, Model
from .sop_values import SopCards
from .users import PersonSid

TaskId = Annotated[str, Field(pattern=r"^T[0-9A-F]{16}$")]
TaskView = Literal["work", "today", "planned", "missed", "failed", "done", "cancelled", "all"]
TaskStatus = Literal["planned", "due", "started", "held", "recheck", "done", "cancelled"]
TaskEventKind = Literal["started", "failed", "done", "moved", "cancelled"]


def deadlines(schedule: TaskSchedule):
    """Anchor every month to the first day number. Use fold 0 once and normalize gaps via UTC."""
    first, end = schedule.first_on, schedule.through or schedule.first_on
    zone, wall = ZoneInfo(schedule.zone), time.fromisoformat(schedule.due_time)
    day = first
    index = 0
    while day <= end:
        if schedule.repeat != "weekdays" or day.weekday() < 5:
            local = datetime.combine(day, wall, tzinfo=zone)
            yield local.astimezone(UTC).astimezone(zone)
        index += schedule.every
        if schedule.repeat == "monthly":
            year, month = divmod(first.year * 12 + first.month - 1 + index, 12)
            day = date(year, month + 1, min(first.day, monthrange(year, month + 1)[1]))
        else:
            day = first + timedelta(days=index * (7 if schedule.repeat == "weekly" else 1))


class TaskProcedure(Model):
    procedure_id: LeanId
    revision: Revision
    title: LeanLabel
    station: LeanLabel
    operation: Identity | None
    quick_allowed: bool | None = Field(default=None, exclude_if=lambda value: value is None)


class TaskEmployee(Model):
    sid: PersonSid
    name: str


class TaskOptions(LeanResponse):
    now: datetime
    employees: tuple[TaskEmployee, ...]
    procedures: tuple[TaskProcedure, ...]
    next_offset: LeanOffset | None


class TaskAssignment(LeanBody):
    procedure_id: LeanId
    revision: Revision
    worker_sid: PersonSid
    station: LeanLabel
    schedule: TaskSchedule
    job: LeanLabel | None = None
    operation: Identity | None = None
    operation_id: OperationId | None = None
    serial: LeanLabel | None = None
    instruction: LeanLabel | None = None
    # Keep the command digest of ordinary assignments stable across upgrades.
    quick_complete: bool = Field(default=False, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def job_link(self):
        if self.operation_id is not None and not (self.job and self.operation):
            raise ValueError("A released step requires its job number and name")
        return self


class TaskBoardQuery(LeanQuery):
    procedure_id: LeanId | None = Field(default=None, exclude_if=lambda value: value is None)
    view: TaskView = "work"
    mine: bool = False
    prioritize_missed: bool = False
    station: LeanSearch = ""
    worker_sid: PersonSid | None = None
    task_id: TaskId | None = None
    from_on: TaskDate | None = None
    to_on: TaskDate | None = None

    @model_validator(mode="after")
    def date_range(self):
        if self.from_on and self.to_on and self.from_on > self.to_on:
            raise ValueError("Choose the earlier date first")
        return self


class TaskLookup(LeanBody):
    task_id: TaskId
    due_on: TaskDate
    offset: LeanOffset = 0
    include_photos: bool = True


class TaskCommand(LeanBody):
    task_id: TaskId
    due_on: TaskDate
    expected_event: Cursor


class TaskChange(TaskCommand):
    action: Literal["move", "cancel", "stop"]
    worker_sid: PersonSid | None = None
    reason: LeanText

    @model_validator(mode="after")
    def checked_change(self):
        if (self.action == "move") != bool(self.worker_sid):
            raise ValueError("Choose a new employee only when handing off a check")
        return self


class TaskStart(TaskCommand):
    revision: Revision
    expected_current: Revision


class TaskSubmission(TaskStart):
    language: Language
    stopped: bool = Field(default=False, exclude_if=lambda value: not value)
    serial: LeanLabel | None = None
    answers: Annotated[tuple[ProcedureAnswer, ...], Field(max_length=40)] = ()
    note: LeanText | None = None
    photo: LeanPhoto | None = None
    performed: bool
    quick_complete: bool = Field(default=False, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def confirmed(self):
        if not self.performed:
            raise ValueError("Confirm you performed the steps")
        if self.quick_complete and (self.stopped or self.answers or self.note or self.photo):
            raise ValueError("Use the full check to record results or report a problem")
        return self


class TaskAnswer(ProcedureAnswer):
    title: LeanLabel
    unit: str | None


class TaskEvidence(Model):
    event: Revision
    action: TaskEventKind
    at: datetime
    actor: TaskEmployee
    worker: TaskEmployee
    note: LeanText | None
    record_id: LeanId | None
    language: Language | None
    serial: LeanLabel | None
    answers: tuple[TaskAnswer, ...]
    failed: tuple[StepNumber, ...]
    stopped: bool = Field(default=False, exclude_if=lambda value: not value)
    photo: LeanPhoto | None
    photo_label: LeanLabel | None
    resolution: LeanText | None
    resolved_at: datetime | None
    resolved_by: TaskEmployee | None
    quick_complete: bool = Field(default=False, exclude_if=lambda value: not value)


class TaskItem(Model):
    task_id: TaskId
    due_on: TaskDate
    due_at: datetime
    schedule: TaskSchedule
    procedure_id: LeanId
    revision: Revision
    current: Revision
    title: LeanLabel
    station: LeanLabel
    worker: TaskEmployee
    worker_enabled: bool
    original_worker: TaskEmployee
    assigned_by: TaskEmployee
    assigned_at: datetime
    job: LeanLabel
    operation: Identity
    operation_id: OperationId | None
    serial: LeanLabel | None
    instruction: LeanLabel | None
    event: Cursor
    status: TaskStatus
    today: bool
    missed: bool
    reminder: bool
    operation_held: bool
    failed_count: int
    was_started: bool
    finished_at: datetime | None
    history: tuple[TaskEvidence, ...] = ()
    quick_language: Language | None = Field(default=None, exclude_if=lambda value: value is None)


class TaskCounts(Model):
    work: int
    today: int
    planned: int
    missed: int
    failed: int
    done: int
    cancelled: int
    all: int


class TaskBoard(LeanResponse):
    now: datetime
    counts: TaskCounts
    items: tuple[TaskItem, ...]
    next_offset: LeanOffset | None


class TaskDetail(LeanResponse):
    now: datetime
    item: TaskItem
    reader_print: bool
    cards: SopCards | None = Field(default=None, exclude_if=lambda value: value is None)
    grid: LeanGrid
    series_grid: LeanGrid
    next_offset: LeanOffset | None
