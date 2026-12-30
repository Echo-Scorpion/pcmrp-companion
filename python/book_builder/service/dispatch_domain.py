"""Shop-floor state from the immutable dispatch journal. No device clock, stock or payroll writes."""

from collections import defaultdict
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from decimal import Decimal

from .dispatch_values import (
    DispatchConflict,
    DispatchCounts,
    DispatchEmployee,
    DispatchEvent,
    DispatchOperationProgress,
    DispatchProgress,
    DispatchRoute,
    DispatchTiming,
    Phase,
    decimal_text,
)
from .store import Forbidden


@dataclass(frozen=True)
class LaborSession:
    operation_id: int
    employee: DispatchEmployee
    phase: Phase
    started_at: datetime
    ended_at: datetime
    stop_version: str
    corrected_end: datetime | None = None

    @property
    def effective_end(self):
        return self.corrected_end or self.ended_at

    @property
    def duration(self):
        return self.effective_end - self.started_at


@dataclass
class _Step:
    worker_sids: tuple[str, ...]
    running: dict[str, DispatchEvent] = field(default_factory=dict)
    paused: set[str] = field(default_factory=set)
    blocker: str | None = None
    good: Decimal = Decimal(0)
    scrap: Decimal = Decimal(0)
    rework: Decimal = Decimal(0)
    replacements: Decimal = Decimal(0)
    finished_at: datetime | None = None


def _timing(sessions, elapsed):
    """Merge overlapping work on the job, while counting each person's full interval."""
    by_phase = defaultdict(timedelta)
    active = timedelta()
    through = None
    for session in sorted(sessions, key=lambda interval: interval.started_at):
        by_phase[session.phase] += session.duration
        start = max(through, session.started_at) if through else session.started_at
        if session.effective_end > start:
            active += session.effective_end - start
            through = session.effective_end
    # The service displays whole seconds. Truncating the two fractions
    # independently can lose a second from the elapsed breakdown.
    elapsed_seconds = elapsed // timedelta(seconds=1)
    active_seconds = active // timedelta(seconds=1)
    return DispatchTiming(
        elapsed_seconds=elapsed_seconds,
        active_seconds=active_seconds,
        waiting_seconds=elapsed_seconds - active_seconds,
        labor_seconds=int(sum(by_phase.values(), timedelta()).total_seconds()),
        setup_seconds=int(by_phase["setup"].total_seconds()),
        run_seconds=int(by_phase["run"].total_seconds()),
        inspection_seconds=int(by_phase["inspection"].total_seconds()),
        rework_seconds=int(by_phase["rework"].total_seconds()),
    )


class WorkLedger:
    """One released job. The service serializes writes and enforces cross-job clock ownership."""

    def __init__(self, quantity: str, route: DispatchRoute, released_at: datetime):
        self.quantity = Decimal(quantity)
        self.route = route
        self.released_at = released_at
        self.approved_at = None
        self._steps = {i: _Step(operation.worker_sids) for i, operation in enumerate(route.operations, 1)}
        self._sessions: list[LaborSession] = []
        self.events: list[DispatchEvent] = []
        self._outputs: dict[str, DispatchCounts] = {}
        self.pending: DispatchEvent | None = None

    @classmethod
    def restore(cls, quantity, route, released_at, journal):
        """Rebuild state from accepted events, checking their original version order."""
        ledger = cls(quantity, route, released_at)
        for event in journal:
            if event.version != str(ledger.version + 1):
                raise DispatchConflict("dispatch_changed")
            ledger.record(event.actor, event.at, event.action, supervise=True)
        return ledger

    @property
    def sessions(self):
        return tuple(self._sessions)

    def output_at(self, version):
        return self._outputs.get(version)

    @property
    def version(self):
        return 1 + len(self.events)

    @property
    def assigned(self):
        return {sid for step in self._steps.values() for sid in step.worker_sids}

    @property
    def active(self):
        return {sid for step in self._steps.values() for sid in step.running}

    @property
    def finished_at(self):
        if all(step.finished_at for step in self._steps.values()):
            return max(step.finished_at for step in self._steps.values())
        return None

    def _waiting(self, operation_id):
        return any(not self._steps[i].finished_at for i in self.route.operations[operation_id - 1].depends_on)

    def record(self, actor, at, action, *, supervise):
        if at < (self.events[-1].at if self.events else self.released_at):
            raise DispatchConflict("dispatch_time")
        event = DispatchEvent(version=str(self.version + 1), actor=actor, at=at, action=action)
        if action.kind in ("approve", "replace", "accept", "reject", "assign") and not supervise:
            raise Forbidden("Supervisor required")
        if action.kind in ("accept", "reject", "withdraw"):
            self._review(event)
        elif self.pending and action.kind not in ("block", "pause"):
            raise DispatchConflict("dispatch_review")
        elif action.kind == "correct":
            self._correction(event, supervise=supervise, apply=False)
            self.pending = event
        elif self.approved_at:
            raise DispatchConflict("dispatch_state")
        elif action.kind == "approve":
            if not self.finished_at:
                raise DispatchConflict("dispatch_state")
            self.approved_at = at
        else:
            self._operate(event)
        self.events.append(event)
        return event

    def _review(self, event):
        if not self.pending or event.action.request_version != self.pending.version:
            raise DispatchConflict("dispatch_review")
        if event.action.kind == "withdraw":
            if event.actor.sid != self.pending.actor.sid:
                raise Forbidden("Only the requester can withdraw a correction")
        elif event.actor.sid == self.pending.actor.sid:
            raise Forbidden("A different supervisor must review the request")
        if event.action.kind == "accept":
            self._correction(self.pending, supervise=True, apply=True)
            self.approved_at = None
        self.pending = None

    def _correction(self, event, *, supervise, apply):
        change = event.action
        index = int(change.target_version) - 2
        if index < 0 or index >= len(self.events):
            raise DispatchConflict("dispatch_review")
        target = self.events[index]
        sid = change.employee_sid or target.actor.sid
        if not supervise and sid != event.actor.sid:
            raise Forbidden("Employees can request corrections only to their own entries")
        if change.worked_seconds is not None:
            for i, session in enumerate(self._sessions):
                if session.stop_version == change.target_version and session.employee.sid == sid:
                    corrected = session.started_at + timedelta(seconds=change.worked_seconds)
                    # Only a duration inside a recorded interval is evidenced by the clock.
                    if corrected > session.ended_at or corrected == session.effective_end:
                        raise DispatchConflict("dispatch_time")
                    if apply:
                        self._sessions[i] = replace(session, corrected_end=corrected)
                    return
            raise DispatchConflict("dispatch_review")
        old = self._outputs.get(change.target_version)
        if not old:
            raise DispatchConflict("dispatch_review")
        operation_id = target.action.operation_id
        step = self._steps[operation_id]
        new = change.replacement
        good = step.good - Decimal(old.good) + Decimal(new.good)
        scrap = step.scrap - Decimal(old.scrap) + Decimal(new.scrap)
        rework = step.rework - Decimal(old.rework) + Decimal(new.rework)
        if (good, scrap, rework) == (step.good, step.scrap, step.rework):
            raise DispatchConflict("dispatch_review")
        if scrap < step.replacements or good + scrap > self.quantity + step.replacements:
            raise DispatchConflict("dispatch_quantity")
        reopen = step.finished_at and good < self.quantity
        if reopen:
            successors = {i for i, op in enumerate(self.route.operations, 1) if operation_id in op.depends_on}
            if any(e.action.kind == "start" and e.action.operation_id in successors for e in self.events):
                raise DispatchConflict("dispatch_dependency")
        if apply:
            self._outputs[change.target_version] = new
            step.good, step.scrap, step.rework = good, scrap, rework
            if reopen:
                step.finished_at = None
                step.paused.update(step.worker_sids)

    def _operate(self, event):
        action, sid = event.action, event.actor.sid
        step = self._steps.get(action.operation_id)
        if not step or step.finished_at:
            raise DispatchConflict("dispatch_state")
        if action.kind == "assign":
            if set(step.worker_sids) == set(action.worker_sids):
                raise DispatchConflict("dispatch_staff")
            # The outgoing employee may have lost access mid-shift. Close only
            # their open interval and retain its original owner and timestamps.
            for worker in tuple(step.running):
                if worker not in action.worker_sids:
                    self._stop(step, worker, event)
            step.paused.intersection_update(action.worker_sids)
            step.worker_sids = action.worker_sids
            return
        if action.kind == "replace":
            if step.replacements + Decimal(action.quantity) > step.scrap:
                raise DispatchConflict("dispatch_quantity")
            step.replacements += Decimal(action.quantity)
            return
        if sid not in step.worker_sids:
            raise Forbidden("Only the assigned employee can record this operation")
        if self._waiting(action.operation_id):
            raise DispatchConflict("dispatch_dependency")
        if action.kind in ("start", "resume"):
            if sid in self.active:
                raise DispatchConflict("dispatch_overlap")
            if (action.kind == "resume") != (sid in step.paused or bool(step.blocker)):
                raise DispatchConflict("dispatch_state")
            if (step.blocker or action.phase == "rework") and not action.reason:
                raise DispatchConflict("dispatch_state")
            step.running[sid] = event
            step.paused.discard(sid)
            step.blocker = None
            return
        if sid not in step.running:
            raise DispatchConflict("dispatch_state")
        if action.kind == "block":
            # A station blocker stops the entire crew. No one's clock restarts implicitly.
            for worker in tuple(step.running):
                self._stop(step, worker, event)
            step.blocker = action.reason
        elif action.kind == "pause":
            self._stop(step, sid, event)
        else:
            self._output(step, event)

    def _stop(self, step, sid, event):
        opened = step.running.pop(sid)
        self._sessions.append(
            LaborSession(
                opened.action.operation_id,
                opened.actor,
                opened.action.phase,
                opened.at,
                event.at,
                event.version,
            )
        )
        step.paused.add(sid)

    def _output(self, step, event):
        action = event.action
        good = step.good + Decimal(action.good)
        scrap = step.scrap + Decimal(action.scrap)
        if good > self.quantity or good + scrap > self.quantity + step.replacements:
            raise DispatchConflict("dispatch_quantity")
        if action.kind == "finish":
            if good != self.quantity:
                raise DispatchConflict("dispatch_quantity")
            if len(step.running) != 1:
                raise DispatchConflict("dispatch_team")
            self._stop(step, event.actor.sid, event)
            step.paused.clear()
            step.finished_at = event.at
        self._outputs[event.version] = DispatchCounts(good=action.good, scrap=action.scrap, rework=action.rework)
        step.good, step.scrap = good, scrap
        step.rework += Decimal(action.rework)

    def _step_progress(self, operation_id, step, labor):
        if step.finished_at:
            status = "finished"
        elif self._waiting(operation_id):
            status = "waiting"
        elif step.blocker:
            status = "blocked"
        elif step.running:
            status = "active"
        else:
            status = "paused" if step.paused else "ready"
        return DispatchOperationProgress(
            operation_id=operation_id,
            status=status,
            worker_sids=step.worker_sids,
            active_sids=tuple(step.running),
            paused_sids=tuple(sorted(step.paused)),
            good=decimal_text(step.good),
            scrap=decimal_text(step.scrap),
            rework=decimal_text(step.rework),
            replacements=decimal_text(step.replacements),
            unresolved_scrap=decimal_text(step.scrap - step.replacements),
            remaining=decimal_text(self.quantity - step.good),
            in_process=decimal_text(self.quantity + step.replacements - step.good - step.scrap),
            finished_at=step.finished_at,
            blocker=step.blocker,
            labor_seconds=int(labor.total_seconds()),
        )

    def progress(self, now):
        now = max(now, self.events[-1].at if self.events else self.released_at)
        sessions = self._sessions + [
            LaborSession(operation_id, e.actor, e.action.phase, e.at, now, "")
            for operation_id, step in self._steps.items()
            for e in step.running.values()
        ]
        labor = defaultdict(timedelta)
        for session in sessions:
            labor[session.operation_id] += session.duration
        operations = tuple(self._step_progress(i, step, labor[i]) for i, step in self._steps.items())
        finished = self.finished_at
        if self.pending:
            status = "correction_review"
        elif self.approved_at:
            status = "approved"
        elif finished:
            status = "awaiting_approval"
        else:
            states = {step.status for step in operations}
            status = next((name for name in ("blocked", "active", "paused") if name in states), "released")
        return DispatchProgress(
            status=status,
            finished_at=finished,
            approved_at=self.approved_at,
            pending_version=self.pending.version if self.pending else None,
            timing=_timing(sessions, (finished or now) - self.released_at),
            operations=operations,
        )
