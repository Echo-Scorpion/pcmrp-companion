"""Daily, finite, non-overlapping planning for the selected work only.

Manufacturing finishes at the end of the last working day. Incoming material
is usable on its expected receipt date. A new buy uses elapsed calendar days.
"""

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from graphlib import CycleError, TopologicalSorter
from heapq import heappop, heappush
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, model_validator

from .policy_values import Identity, Model

_DAY = timedelta(days=1)


def _iso(value: str) -> str:
    if date.fromisoformat(value).isoformat() != value:
        raise ValueError("Use an ISO calendar date")
    return value


Day = Annotated[str, Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"), AfterValidator(_iso)]
Weekday = Annotated[int, Field(ge=1, le=7)]


class WorkCalendar(Model):
    name: Identity
    owner: Identity
    capacity: Annotated[int, Field(ge=1, le=100)]
    weekdays: Annotated[tuple[Weekday, ...], Field(min_length=1, max_length=7)] = (1, 2, 3, 4, 5)
    closed: Annotated[tuple[Day, ...], Field(max_length=366)] = ()

    @model_validator(mode="after")
    def unique_dates(self):
        if self.name != self.name.strip() or any(
            len(set(group)) != len(group) for group in (self.weekdays, self.closed)
        ):
            raise ValueError("Use a distinct name, working days and closure dates")
        return self


@dataclass(frozen=True)
class Operation:
    key: str
    kind: Literal["make", "buy", "review", "covered", "job"]
    days: int
    center: str | None = None
    after: tuple[str, ...] = ()
    due: str | None = None
    receipts: tuple[str | None, ...] = ()


class Comparison(Model):
    need_by: Day | None
    build_by: Day | None = None
    latest_start: Day | None
    forward_start: Day | None
    forward_finish: Day | None
    finite_start: Day | None
    finite_finish: Day | None
    limiting: str | None
    conflicts: tuple[str, ...]
    capacity_wait: int
    calendar_wait: int
    days_late: int | None
    booked: tuple[Day, ...]


class InvalidSchedule(ValueError):
    """The scenario has incompatible inputs or exceeds a bounded calculation."""


@dataclass
class _Window:
    start: date | None = None
    finish: date | None = None
    limiting: str | None = None
    conflicts: tuple[str, ...] = ()
    capacity_wait: int = 0
    calendar_wait: int = 0
    booked: tuple[str, ...] = ()


class _Calendar:
    def __init__(self, rule):
        self.weekdays = set(rule.weekdays) if rule else {1, 2, 3, 4, 5}
        self.closed = {date.fromisoformat(day) for day in rule.closed} if rule else set()
        self.capacity = rule.capacity if rule else 0
        self.used = defaultdict(list)

    def working(self, day):
        return day.isoweekday() in self.weekdays and day not in self.closed

    def latest(self, end, duration):
        day = end
        while duration:
            if self.working(day):
                duration -= 1
                if not duration:
                    break
            day -= _DAY
        return day

    def place(self, earliest, op, *, finite):
        if finite and not self.capacity:
            return _Window()
        day = earliest
        conflicts = set()
        booked = []
        start = None
        weekend = waiting = 0
        while len(booked) < op.days:
            if not self.working(day):
                weekend += 1
            elif finite and len(self.used.get(day, ())) >= self.capacity:
                waiting += 1
                conflicts.update(self.used[day])
            else:
                start = start or day
                booked.append(day.isoformat())
                if finite:
                    self.used[day].append(op.key)
                if len(booked) == op.days:
                    break
            day += _DAY
        return _Window(start or earliest, day, None, tuple(sorted(conflicts)), waiting, weekend, tuple(booked))


def dated_first(day):
    """Sort one stream of dates or ISO date strings. The last valid date is still dated."""
    return day is None, day


def _dates(value):
    return value.isoformat() if value else None


def _days_late(slot, need, build_by):
    if not slot.finish or not need:
        return None
    late = (slot.finish - need).days
    if slot.booked and build_by:
        late = max(late, (date.fromisoformat(slot.booked[-1]) - build_by).days)
    return max(0, late)


def _arrive(start, op, windows, calendar, *, finite):
    earliest = start
    limiting = None
    for key in op.after:
        finish = windows[key].finish
        if finish is None:
            return _Window(limiting=key)
        # A late purchased portion can determine readiness after a made
        # portion has already completed. Only actual work consumes the day.
        booked = windows[key].booked
        ready = finish + _DAY if booked and booked[-1] == finish.isoformat() else finish
        if ready > earliest:
            limiting = key
            earliest = ready
    if op.kind == "review":
        return _Window()
    if op.kind in ("make", "job"):
        window = calendar.place(earliest, op, finite=finite)
    else:
        window = _Window(earliest, earliest + timedelta(days=op.days))
    window.limiting = limiting
    for receipt in op.receipts:
        if not receipt:  # The selection rejects overdue promises using the capture day.
            window.finish = None
            break
        if window.finish and date.fromisoformat(receipt) > window.finish:
            window.finish = date.fromisoformat(receipt)
            window.limiting = None
    return window


def compare_capacity(start_on, operations, calendars, *, reserved=None):
    """Return latest releases plus unconstrained and capacity-limited projections."""
    tasks = {op.key: op for op in operations}
    if len(tasks) != len(operations) or any(set(op.after) - tasks.keys() for op in operations):
        raise InvalidSchedule("Unknown or repeated operation")
    if any(op.days < 0 for op in operations) or sum(op.days for op in operations) > 20000:
        raise InvalidSchedule("Select fewer operations or shorter lead times")
    edges = {op.key: op.after for op in operations}
    try:
        order = tuple(TopologicalSorter(edges).static_order())
    except CycleError as exc:
        raise InvalidSchedule("Dependencies form a cycle") from exc
    if len({rule.name.casefold() for rule in calendars}) != len(calendars):
        raise InvalidSchedule("Choose a unique name for each work center")
    centers = {rule.name: _Calendar(rule) for rule in calendars}
    for name, days in (reserved or {}).items():
        if name in centers:
            for day in days:
                centers[name].used[date.fromisoformat(day)].append("firm")
    default = _Calendar(None)
    due = {op.key: date.fromisoformat(op.due) if op.due else None for op in operations}
    # A direct receipt is available at the start of its day. Production
    # consumes the last booked day, even when it covers only part of a line.
    build_by = {op.key: due[op.key] for op in operations if op.kind in ("make", "job") and op.days}
    latest = {}
    for key in reversed(order):
        op = tasks[key]
        need = build_by.get(key, due[key])
        if need is None or op.kind == "review":
            latest[key] = None
            continue
        latest[key] = (
            centers.get(op.center, default).latest(need, op.days)
            if op.kind in ("make", "job")
            else need - timedelta(days=op.days)
        )
        for predecessor in op.after:
            limit = latest[key]
            due[predecessor] = min(due[predecessor] or limit, limit)
            if predecessor in build_by:
                finish = limit - _DAY
                build_by[predecessor] = min(build_by[predecessor] or finish, finish)

    start = date.fromisoformat(start_on)
    forward = {}
    finite = {}
    results = {}
    pending = []
    graph = TopologicalSorter(edges)
    graph.prepare()
    while graph.is_active():
        # Earliest latest-start first. Independent work may occupy the same day.
        for ready in graph.get_ready():
            heappush(pending, (dated_first(latest[ready]), ready))
        _, key = heappop(pending)
        graph.done(key)
        op = tasks[key]
        calendar = centers.get(op.center, default)
        free = forward[key] = _arrive(start, op, forward, calendar, finite=False)
        slot = finite[key] = _arrive(start, op, finite, calendar, finite=True)
        results[key] = Comparison(
            need_by=_dates(due[key]),
            build_by=_dates(build_by.get(key)),
            latest_start=_dates(latest[key]),
            forward_start=_dates(free.start),
            forward_finish=_dates(free.finish),
            finite_start=_dates(slot.start),
            finite_finish=_dates(slot.finish),
            limiting=slot.limiting,
            conflicts=slot.conflicts,
            capacity_wait=slot.capacity_wait,
            calendar_wait=slot.calendar_wait,
            booked=slot.booked,
            days_late=_days_late(slot, due[key], build_by.get(key)),
        )
    return results
