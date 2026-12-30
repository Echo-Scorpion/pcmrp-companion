"""Bounded invariants of the production dispatch journal and its read projections."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from itertools import combinations_with_replacement, product
from types import SimpleNamespace

import pytest

from book_builder.service.dispatch_demand import reconcile
from book_builder.service.dispatch_domain import WorkLedger
from book_builder.service.dispatch_read import _history, _queue_item, _step
from book_builder.service.dispatch_values import (
    DispatchApprove,
    DispatchAssign,
    DispatchConflict,
    DispatchCorrection,
    DispatchDemand,
    DispatchEmployee,
    DispatchOperation,
    DispatchOutput,
    DispatchReplacement,
    DispatchReview,
    DispatchRoute,
    DispatchStart,
    DispatchStop,
)
from book_builder.service.store import Forbidden

EPOCH = datetime(2028, 2, 29, 8, tzinfo=UTC)
SUPERVISOR, FIRST, SECOND = (
    DispatchEmployee(sid=f"S-1-5-21-1-2-3-{n}", name=f"Employee {n}") for n in range(1001, 1004)
)


def instant(second):
    return EPOCH + timedelta(seconds=second)


def operation(*workers, after=(), name="Assembly"):
    return DispatchOperation(
        name=name, work_center=name, worker_sids=tuple(person.sid for person in workers), depends_on=after
    )


def release(*steps, quantity="1"):
    return WorkLedger(quantity, DispatchRoute(revision="A", operations=steps), EPOCH)


def record(ledger, person, second, action):
    return ledger.record(person, instant(second), action, supervise=person == SUPERVISOR)


def snapshot(ledger, second):
    return (ledger.version, tuple(ledger.events), ledger.sessions, ledger.progress(instant(second)))


def replay(ledger, second):
    restored = WorkLedger.restore(str(ledger.quantity), ledger.route, EPOCH, tuple(ledger.events))
    assert snapshot(restored, second) == snapshot(ledger, second)


def test_released_jobs_credit_only_the_whole_finished_set_at_each_capture_boundary():
    def observation(delta):
        return DispatchDemand(
            demand_id="demand:SO1:FRAME:1", sales_order="SO1", part_number="FRAME",
            serial=None, requested_on=None, description="Frame", line_key="d"*64,
            ordered="10", shipped=str(1+delta), quantity=str(9-delta),
        )

    prior = observation(0)
    # One unit had shipped before either release. A later delta of 1 or 2
    # could match a subset of the two jobs, but a subset is not evidence.
    for first, second, status in product((4, 5, 6, None), (4, 5, 6, None), ("approved", "awaiting_approval", "correction_review")):
        claims = [
            dict(job_id=f"WO-{units:016X}", demand=prior.model_dump(mode="json"), demand_id=prior.demand_id,
                 generation_id="a"*64, unit="EA", captured_at=instant(0).isoformat(), shipment=None,
                 quantity=Decimal(units), finished_at=instant(finish).isoformat() if finish else None,
                 status=status if units==2 and finish else "approved" if finish else "active")
            for units, finish in ((1, first), (2, second))
        ]
        eligible = {row["job_id"] for row, finish in zip(claims, (first, second), strict=True) if finish in (4, 5)}
        finished = int(first in (4, 5)) + 2*int(second in (4, 5))
        disputed = status == "correction_review" and second in (4, 5)
        for delta in range(-1,5):
            source = SimpleNamespace(generation_id="b"*64, unit="EA", captured_at=instant(5).isoformat(), demand=observation(delta))
            if delta and (delta != finished or disputed):
                with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
                    reconcile(source, claims)
                continue
            remaining, match = reconcile(source, claims)
            assert remaining == 3-delta
            if delta:
                assert set(match.job_ids) == eligible and Decimal(match.quantity) == delta
            else:
                assert match is None
            # A verified proposal becomes part of the next immutable release.
            release_row = dict(claims[0], job_id="WO-0000000000000003", generation_id=source.generation_id,
                               captured_at=source.captured_at, demand=source.demand.model_dump(mode="json"),
                               shipment=match.model_dump(mode="json") if match else None, finished_at=None, status="active")
            later = SimpleNamespace(generation_id="c"*64, unit="EA", captured_at=instant(7).isoformat(), demand=source.demand)
            assert reconcile(later, [*claims,release_row]) == (remaining + 1, None)
            if match:
                contested = [dict(row, status="correction_review") if row["job_id"] in eligible else row for row in claims]
                with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
                    reconcile(later, [*contested,release_row])


def test_dispatch_labor_and_active_time_match_independent_integer_tick_sets_at_all_prefixes():
    # Interval unions count occupied seconds. The labeled tick sets count
    # employee seconds, so simultaneous work contributes once per employee.
    windows = tuple(combinations_with_replacement(range(5), 2))
    for a, b in product(windows, repeat=2):
        ledger = release(operation(FIRST, SECOND))
        events = []
        for worker, (start, stop), phase in ((FIRST, a, "setup"), (SECOND, b, "inspection")):
            events.extend((
                (start, 0, worker, DispatchStart(kind="start", operation_id=1, phase=phase)),
                (stop, 1, worker, DispatchStop(kind="pause", operation_id=1, reason="Fixture")),
            ))
        running, stopped = set(), set()
        for time, stopped_now, worker, action in sorted(events, key=lambda e: e[:2]):
            record(ledger, worker, time, action)
            if stopped_now:
                running.remove(worker.sid)
                stopped.add(worker.sid)
            else:
                running.add(worker.sid)
            assert ledger.active == running
            assert ledger.version == 1 + 2 * len(stopped) + len(running)
            progress = ledger.progress(instant(time))
            left, right = (set(range(start, stop)) & set(range(time)) for start, stop in (a, b))
            stats = progress.timing
            assert stats.elapsed_seconds == time
            assert stats.active_seconds == len(left | right)
            assert stats.waiting_seconds == len(set(range(time)) - left - right)
            assert (stats.setup_seconds, stats.inspection_seconds) == (len(left), len(right))
            assert stats.labor_seconds == progress.operations[0].labor_seconds == len(left) + len(right)
        assert ledger.progress(instant(10)).timing.waiting_seconds == 10 - len(set(range(*a)) | set(range(*b)))
        replay(ledger, 10)


def test_dispatch_quantity_balance_is_exact_after_every_success_and_refusal():
    for scale in (Decimal("0.000001"), Decimal("1"), Decimal("249999999999.999999")):
        def text(value, scale=scale):
            return format(value * scale, "f")

        for good, scrap, replace, final in product(range(4), repeat=4):
            if good + scrap == 0:
                continue
            ledger = release(operation(FIRST), quantity=text(2))
            record(ledger, FIRST, 0, DispatchStart(kind="start", operation_id=1))
            report = DispatchOutput(kind="report", operation_id=1, good=text(good), scrap=text(scrap), reason="Reject")
            before = snapshot(ledger, 1)
            if good + scrap > 2:
                with pytest.raises(DispatchConflict, match="dispatch_quantity"):
                    record(ledger, FIRST, 1, report)
                assert snapshot(ledger, 1) == before
                continue
            record(ledger, FIRST, 1, report)
            line = ledger.progress(instant(1)).operations[0]
            assert Decimal(line.remaining) == scale * (2 - good)
            assert Decimal(line.in_process) == scale * (2 - good - scrap)
            if replace:
                replacement = DispatchReplacement(
                    kind="replace", operation_id=1, quantity=text(replace), reason="Replace scrap"
                )
                before = snapshot(ledger, 2)
                with pytest.raises(Forbidden):
                    record(ledger, FIRST, 2, replacement)
                assert snapshot(ledger, 2) == before
                if replace > scrap:
                    with pytest.raises(DispatchConflict, match="dispatch_quantity"):
                        record(ledger, SUPERVISOR, 2, replacement)
                    assert snapshot(ledger, 2) == before
                    continue
                record(ledger, SUPERVISOR, 2, replacement)
            before = snapshot(ledger, 3)
            line = before[-1].operations[0]
            assert Decimal(line.unresolved_scrap) == (scrap - replace) * scale
            assert Decimal(line.in_process) + Decimal(line.unresolved_scrap) == Decimal(line.remaining)
            finish = DispatchOutput(kind="finish", operation_id=1, good=text(final))
            if final + good != 2 or replace != scrap:
                with pytest.raises(DispatchConflict, match="dispatch_quantity"):
                    record(ledger, FIRST, 3, finish)
                assert snapshot(ledger, 3) == before
                continue
            record(ledger, FIRST, 3, finish)
            result = ledger.progress(instant(4))
            assert result.status == "awaiting_approval" and not ledger.active
            assert Decimal(result.operations[0].remaining) == Decimal(result.operations[0].in_process) == 0
            record(ledger, SUPERVISOR, 5, DispatchApprove(kind="approve"))
            assert ledger.progress(instant(12)).timing == result.timing
            replay(ledger, 12)


def test_shared_clock_stop_correction_keeps_the_recorded_worker_and_only_retimes_the_selected_interval():
    for mode, worker, review, seconds in product(("block", "assign"), (FIRST, SECOND),
                                                 ("accept", "reject", "withdraw"), (0, 2, 4, 8)):
        ledger = release(operation(FIRST, SECOND))
        for index, person in enumerate((FIRST, SECOND)):
            record(ledger, person, index, DispatchStart(kind="start", operation_id=1))
        if mode == "block":
            stop = record(ledger, FIRST, 5, DispatchStop(kind="block", operation_id=1, reason="Material"))
        else:
            stop = record(ledger, SUPERVISOR, 5, DispatchAssign(
                kind="assign", operation_id=1, reason="Next shift", worker_sids=(SUPERVISOR.sid,)
            ))
        assert not ledger.active and len(ledger.sessions) == 2
        previous = snapshot(ledger, 6)
        recorded = 5 if worker == FIRST else 4
        correction = DispatchCorrection(kind="correct", target_version=stop.version, employee_sid=worker.sid,
                                        worked_seconds=seconds, reason="Correct handoff")
        if seconds >= recorded:
            with pytest.raises(DispatchConflict, match="dispatch_time"):
                record(ledger, worker, 6, correction)
            assert snapshot(ledger, 6) == previous
            continue
        request = record(ledger, worker, 6, correction)
        assert ledger.progress(instant(7)).pending_version == request.version
        assert ledger.sessions == previous[2]
        pending = snapshot(ledger, 7)
        decision = DispatchReview(kind=review, request_version=request.version, reason="Verified")
        with pytest.raises(Forbidden):
            record(ledger, SUPERVISOR if review == "withdraw" else worker, 7, decision)
        assert snapshot(ledger, 7) == pending
        record(ledger, worker if review == "withdraw" else SUPERVISOR, 7, decision)
        assert ledger.pending is None and ledger.events[2] == stop
        expected = {FIRST.sid: 5, SECOND.sid: 4}
        if review == "accept":
            expected[worker.sid] = seconds
        for person in (FIRST, SECOND):
            own, sessions, more = _history(ledger, person.sid, False, None)
            assert not more and all(event.actor.sid == person.sid for event in own)
            assert [(s.stop_version, s.employee.sid, s.worked_seconds) for s in sessions] == [
                (stop.version, person.sid, expected[person.sid])
            ]
            assert sessions[0].ended_at == instant(5)
        assert ledger.progress(instant(8)).timing.labor_seconds == sum(expected.values())
        replay(ledger, 8)


def test_all_four_step_routes_gate_each_start_and_keep_queue_and_employee_views_consistent():
    links = [(j, i) for i in range(1, 5) for j in range(1, i)]
    for mask in range(1 << len(links)):
        deps = {i: tuple(j for bit, (j, k) in enumerate(links) if k == i and mask & (1 << bit)) for i in range(1, 5)}
        ledger = release(*(operation(FIRST, after=deps[i], name=f"Station {i}") for i in deps))
        finished = set()
        for tick in range(4):
            progress = ledger.progress(instant(tick))
            ready = {i for i in deps if set(deps[i]) <= finished and i not in finished}
            assert {op.operation_id for op in progress.operations if op.status == "ready"} == ready
            for index in set(deps) - finished - ready:
                before = snapshot(ledger, tick)
                with pytest.raises(DispatchConflict, match="dispatch_dependency"):
                    record(ledger, FIRST, tick, DispatchStart(kind="start", operation_id=index))
                assert snapshot(ledger, tick) == before
            # Choose the highest ready ID so active priority can beat a lower ready ID.
            selected = max(ready)
            record(ledger, FIRST, tick, DispatchStart(kind="start", operation_id=selected))
            active = ledger.progress(instant(tick))
            row = dict(job_id="WO-0123456789ABCDEF", version=ledger.version, part_number="FRAME", revision="R1",
                       required_on=instant(86400).date(), reference="SO-1", quantity="1", unit="EA",
                       route=ledger.route.model_dump(mode="json"), progress=active.model_dump(mode="json"))
            item = _queue_item(row, FIRST.sid, FIRST.sid, "")
            assert item.operation_id == selected and item.running
            for plan, state in zip(ledger.route.operations, active.operations, strict=True):
                view = _step(plan, state, {}, FIRST.sid, False)
                assert view.working == (state.operation_id == selected)
                assert view.assigned and not view.original_workers
                assert not view.progress.worker_sids and not view.progress.active_sids and not view.progress.paused_sids
            record(ledger, FIRST, tick + 1, DispatchOutput(kind="finish", operation_id=selected, good="1"))
            finished.add(selected)
        assert ledger.finished_at == instant(4)
        replay(ledger, 5)
