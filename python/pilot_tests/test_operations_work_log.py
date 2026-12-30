"""My Work properties. Synthetic journal rows replace only the database boundary."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from itertools import combinations_with_replacement, product

import pytest
from pydantic import ValidationError

from book_builder.service.api_contract import DocumentNotFound, ServiceContext
from book_builder.service.dispatch_domain import WorkLedger
from book_builder.service.dispatch_links import released_jobs_for_system
from book_builder.service.dispatch_read import detail
from book_builder.service.dispatch_repository import preview
from book_builder.service.dispatch_source import source_options
from book_builder.service.dispatch_values import (
    DispatchApprove,
    DispatchAssign,
    DispatchComponent,
    DispatchConflict,
    DispatchCorrection,
    DispatchDemand,
    DispatchEmployee,
    DispatchJobQuery,
    DispatchOperation,
    DispatchOutput,
    DispatchReview,
    DispatchRoute,
    DispatchSnapshot,
    DispatchSource,
    DispatchStart,
    DispatchStop,
)

RELEASE = datetime(2026, 12, 23, 15, 0, tzinfo=UTC)
CREW = tuple(DispatchEmployee(sid=f"S-1-5-21-1-2-3-{1001 + i}", name=f"Worker {i}") for i in range(4))
LEAD = DispatchEmployee(sid="S-1-5-21-1-2-3-2000", name="Lead")
JOB = "WO-0000000000000001"


def moment(second):
    return RELEASE + timedelta(seconds=second)


def record(work, second, action, worker=CREW[0]):
    return work.record(worker, moment(second), action, supervise=worker == LEAD)


def routing(*parents):
    return DispatchRoute(
        revision="A",
        operations=tuple(
            DispatchOperation(
                name=f"Step {i}", work_center="Station", worker_sids=tuple(p.sid for p in CREW), depends_on=prior
            )
            for i, prior in enumerate(parents, 1)
        ),
    )


def test_elapsed_reconciles_with_active_and_waiting_at_fractional_clock_boundaries():
    # Actual station clocks include microseconds. Each hundredth-second in
    # [start, stop) is active. Time before and after that interval is idle.
    route = routing(())
    for start, stop, read in combinations_with_replacement((0, 1, 49, 50, 51, 99, 100, 101, 150, 199, 200), 3):
        work = WorkLedger("1", route, RELEASE)
        work.record(
            CREW[0],
            RELEASE + timedelta(milliseconds=10 * start),
            DispatchStart(kind="start", operation_id=1),
            supervise=False,
        )
        work.record(
            CREW[0],
            RELEASE + timedelta(milliseconds=10 * stop),
            DispatchStop(kind="pause", operation_id=1, reason="Break"),
            supervise=False,
        )
        times = work.progress(RELEASE + timedelta(milliseconds=10 * read)).timing
        occupied = sum(start <= tick < stop for tick in range(read))
        assert times.elapsed_seconds == read // 100
        assert times.active_seconds == times.labor_seconds == occupied // 100
        assert times.waiting_seconds + times.active_seconds == times.elapsed_seconds, (start, stop, read)


class Rows(list):
    def fetchone(self):
        return self[0] if self else None


class ReadResults:
    """Script cursor result sets only. No service, SQL interpreter, or external data."""

    def __init__(self, *sets):
        self.responses = iter(sets)

    def execute(self, *args):
        return Rows(next(self.responses))


def source(demand, quantity="1", generation="a", captured=0):
    return DispatchSource(
        generation_id=generation * 64,
        captured_at=moment(captured).isoformat(),
        policy_revision="1",
        demand=demand,
        part_number=demand.part_number,
        description="Fixture",
        revision="C",
        build_on=RELEASE.date(),
        required_on=moment(86400).date(),
        quantity=quantity,
        unit="EA",
        bom_fingerprint="f" * 64,
        components=tuple(
            DispatchComponent(
                line_id=f"occurrence-{i}",
                item_number="10",
                part_number="WIRE",
                description="",
                per_assembly="0.25",
                quantity="0.25",
                unit="FT",
                instruction="",
                effective_from=None,
                effective_to=None,
            )
            for i in range(2)
        ),
        native_comments=None,
    )


def pinned(work, key=JOB):
    demand = DispatchDemand(
        demand_id="manual:one",
        sales_order=None,
        reference="Test",
        serial=None,
        part_number="FRAME",
        quantity="1",
        requested_on=None,
        description="Fixture",
    )
    snapshot = DispatchSnapshot(source=source(demand), route=work.route, employees=CREW, released_by=LEAD)
    return {
        "job_id": key,
        "snapshot": snapshot.model_dump(mode="json"),
        "released_at": RELEASE,
        "version": work.version,
        "progress": work.progress(work.events[-1].at if work.events else RELEASE).model_dump(mode="json"),
        "active_sids": sorted(work.active),
        "assigned_sids": sorted(work.assigned),
    }


def journal(work, key=JOB):
    return [
        {
            "job_id": key,
            "version": int(e.version),
            "actor_sid": e.actor.sid,
            "actor_name": e.actor.name,
            "occurred_at": e.at,
            "action": e.action.model_dump(mode="json"),
        }
        for e in work.events
    ]


def read_as(work, worker, before=None, now=400):
    supervisor = worker == LEAD
    context = ServiceContext(instance_id="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", actor_sid=worker.sid)
    cursor = ReadResults(
        [pinned(work)],
        journal(work),
        [{"at": moment(now)}],
        [worker.model_dump()],
        [person.model_dump() for person in CREW],
    )
    return detail(cursor, context, DispatchJobQuery(job_id=JOB, before_version=before), supervisor)


def test_closed_legacy_job_timing_agrees_with_live_history_without_rewriting_recorded_evidence():
    work = WorkLedger("1", routing(()), RELEASE)
    record(work, 0.99, DispatchStart(kind="start", operation_id=1))
    record(work, 1, DispatchOutput(kind="finish", operation_id=1, good="1"))
    record(work, 2, DispatchApprove(kind="approve"), LEAD)
    stored = pinned(work)
    # Older versions truncated both the active and idle portions of this second.
    stored["progress"]["timing"]["waiting_seconds"] = 0
    (projected,) = released_jobs_for_system(ReadResults([stored]))
    observed = read_as(work, CREW[0]).timing.model_dump()
    assert {key: projected[key] for key in observed} == observed
    assert stored["progress"]["timing"]["waiting_seconds"] == 0
    assert projected["completed_at"] == "2026-12-23T15:00:01Z"


def test_live_released_jobs_pin_one_version_per_job_and_keep_every_material_occurrence():
    # The initial view already includes all events up to the chosen prefix.
    # A later journal read may contain one concurrent start/pause/finish.
    route = routing(())
    sequence = (
        (1, CREW[0], DispatchStart(kind="start", operation_id=1, phase="setup")),
        (2, CREW[1], DispatchStart(kind="start", operation_id=1, phase="inspection")),
        (4, CREW[1], DispatchStop(kind="pause", operation_id=1, reason="Done")),
        (5, CREW[0], DispatchStop(kind="pause", operation_id=1, reason="Break")),
        (6, CREW[0], DispatchStart(kind="resume", operation_id=1)),
        (9, CREW[0], DispatchOutput(kind="finish", operation_id=1, good="1")),
        (15, LEAD, DispatchApprove(kind="approve")),
    )
    # This independent occupancy list specifies who is working in each
    # second of the final timeline. The final work second precedes approval.
    occupied = ((), (0,), (0, 1), (0, 1), (0,), (), (0,), (0,), (0,))
    idle = WorkLedger("1", route, RELEASE)
    for prefix, delay in product(range(len(sequence) + 1), (0, 1, 7, 71)):
        work = WorkLedger("1", route, RELEASE)
        for time, worker, action in sequence[:prefix]:
            record(work, time, action, worker)
        seen = sequence[prefix - 1][0] if prefix else 0
        now = seen + delay
        rows = [pinned(work), pinned(idle, "WO-0000000000000002")]
        current = ((), (0,), (0, 1), (0,), (), (0,), (), ())[prefix]
        # Each extension starts where the last included action was recorded.
        history = occupied[:seen]
        if prefix < 6:
            history += (current,) * delay
        if prefix < len(sequence):
            time, worker, action = sequence[prefix]
            record(work, time, action, worker)
        result_sets = [rows]
        if 1 <= prefix < 6:
            result_sets.append(journal(work))
        result_sets.append([{"at": moment(now)}])
        first, waiting = released_jobs_for_system(ReadResults(*result_sets))
        assert first["version"] == str(prefix + 1)
        assert first["labor_seconds"] == sum(map(len, history))
        assert first["active_seconds"] == sum(map(bool, history))
        assert first["elapsed_seconds"] == len(history)
        assert first["waiting_seconds"] == history.count(())
        assert first["operations"][0]["labor_seconds"] == first["labor_seconds"]
        assert first["completed_at"] == ("2026-12-23T15:00:09Z" if prefix == 7 else None)
        assert waiting["elapsed_seconds"] == waiting["waiting_seconds"] == now
        assert waiting["active_seconds"] == waiting["labor_seconds"] == 0
        assert first["components"] == [
            {"line_id": f"occurrence-{i}", "part_number": "WIRE", "quantity": "0.25", "unit": "FT"} for i in range(2)
        ]
        assert all(person.sid not in str(first) and person.name not in str(first) for person in (*CREW, LEAD))


def test_every_crew_handoff_closes_only_departing_clocks_and_revokes_removed_workers():
    for mask in range(1, 15):
        work = WorkLedger("1", routing(()), RELEASE)
        kept = {person.sid for bit, person in enumerate(CREW) if mask & (1 << bit)}
        for tick, worker in enumerate(CREW):
            record(work, tick, DispatchStart(kind="start", operation_id=1), worker)
        handoff = record(
            work,
            5,
            DispatchAssign(kind="assign", operation_id=1, worker_sids=tuple(sorted(kept)), reason="End of shift"),
            LEAD,
        )
        assert work.active == work.assigned == kept
        view = read_as(work, LEAD, now=9)
        assert set(view.operations[0].progress.active_sids) == kept
        assert view.operations[0].original_workers == CREW
        assert {(s.employee.sid, s.stop_version, s.worked_seconds) for s in view.sessions} == {
            (person.sid, handoff.version, 5 - bit) for bit, person in enumerate(CREW) if person.sid not in kept
        }
        # Independent person-by-second occupancy. Continuing clocks start
        # at their original time and do not restart at the handoff.
        assert view.timing.labor_seconds == sum(
            tick >= bit and (tick < 5 or person.sid in kept) for tick in range(9) for bit, person in enumerate(CREW)
        )
        for person in CREW:
            if person.sid not in kept:
                with pytest.raises(DocumentNotFound):
                    read_as(work, person)
            else:
                personal = read_as(work, person)
                assert personal.operations[0].working
                assert not personal.sessions
                assert all(item.actor == person for item in personal.events)
                assert not personal.employees and not personal.operations[0].original_workers
                assert not personal.operations[0].progress.worker_sids


def test_history_windows_keep_authorized_stop_pairs_once_even_when_the_correction_is_on_a_later_page():
    # One station block stops two workers. A third worker then records enough
    # events to put the correction, decision and stop around the 80-row cut.
    for extra in (75, 76, 77, 78, 79, 80, 155, 156, 157, 158, 159, 160):
        work = WorkLedger("1", routing(()), RELEASE)
        first, second, third, _ = CREW
        record(work, 0, DispatchStart(kind="start", operation_id=1), first)
        record(work, 1, DispatchStart(kind="start", operation_id=1), second)
        stop = record(work, 6, DispatchStop(kind="block", operation_id=1, reason="Hold"), first)
        record(work, 7, DispatchStart(kind="resume", operation_id=1, reason="Clear"), third)
        for i in range(extra):
            record(work, 8 + i, DispatchOutput(kind="report", operation_id=1, rework="1", reason="Recheck"), third)
        request = record(
            work,
            200,
            DispatchCorrection(
                kind="correct", target_version=stop.version, employee_sid=second.sid, worked_seconds=3, reason="Break"
            ),
            second,
        )
        record(work, 201, DispatchReview(kind="accept", request_version=request.version, reason="Verified"), LEAD)
        for actor in (LEAD, second):
            entries, intervals = [], []
            cursor = None
            for _ in range(3):
                view = read_as(work, actor, before=cursor)
                assert view.before_version == cursor
                assert len(view.events) <= 80
                entries.extend(view.events)
                intervals.extend((s.employee.sid, s.stop_version, s.worked_seconds, s.ended_at) for s in view.sessions)
                cursor = view.earlier
                if cursor is None:
                    break
            assert cursor is None
            assert [item.version for item in entries] == [
                event.version for event in reversed(work.events) if actor == LEAD or event.actor == actor
            ]
            assert [item.decision for item in entries if item.version == request.version] == ["accept"]
            expected = [(second.sid, stop.version, 3, moment(6))]
            if actor == LEAD:
                expected.append((first.sid, stop.version, 6, moment(6)))
            assert intervals == expected


class SalesProjection:
    parts = {"FRAME": {"PART_ASSY": "A", "DESCRIPT": "Fixture"}}

    def __init__(self, shipped, count=1):
        self.shipped = shipped
        self.count = count

    def open_sales_orders(self):
        return [
            {
                "SONO": "SO1",
                "PARTNO": "FRAME",
                "QTYORD": 12,
                "QTYFILL": self.shipped,
                "ACCOUNTNO": "Test",
                "SERIAL": "A",
            }
            for _ in range(self.count)
        ]

    def parents_with_components(self, numbers):
        return numbers


def claim(demand, key, quantity, finish=None, generation="a", shipment=None):
    return {
        "job_id": f"WO-{key:016X}",
        "generation_id": generation * 64,
        "unit": "EA",
        "quantity": Decimal(quantity),
        "demand": demand.model_dump(mode="json"),
        "demand_id": demand.demand_id,
        "shipment": shipment.model_dump(mode="json") if shipment else None,
        "status": "active" if finish is None else "approved",
        "finished_at": moment(finish).isoformat() if finish is not None else None,
        "captured_at": moment(0 if generation == "a" else 10).isoformat(),
    }


def test_open_order_occurrences_are_local_to_one_capture_after_any_sibling_disappears():
    context = ServiceContext(instance_id="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", actor_sid=LEAD.sid)
    for old_count, new_count in product(range(1, 5), repeat=2):
        old = tuple(source_options(SalesProjection(0, old_count), "order"))
        new = tuple(source_options(SalesProjection(0, new_count), "order"))
        for original in old:
            past = [claim(original, 1, 3)]
            for selected in old:
                quote = preview(ReadResults(past), context, source(selected))
                assert quote.already_released == ("3" if selected == original else "0")
            for selected in new:
                next_source = source(selected, generation="b", captured=10)
                if old_count == new_count == 1:
                    assert preview(ReadResults(past), context, next_source).already_released == "3"
                else:
                    with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
                        preview(ReadResults(past), context, next_source)


def test_sales_refresh_only_credits_whole_finished_jobs_once_across_two_captures():
    context = ServiceContext(instance_id="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", actor_sid=LEAD.sid)
    for baseline, first, second, stop_a, stop_b, delta in product(
        (0, 1), (1, 2, 3), (1, 2, 3), (None, 9, 10, 11), (None, 9, 10, 11), range(8)
    ):
        (prior,) = source_options(SalesProjection(baseline), "order")
        (current,) = source_options(SalesProjection(baseline + delta), "order")
        records = [claim(prior, 1, first, stop_a), claim(prior, 2, second, stop_b)]
        # Give every released unit its own label. A refreshed count can
        # settle the whole eligible set, never an arbitrary subset.
        labels = {(job, item) for job, size in enumerate((first, second)) for item in range(size)}
        shipped = {(job, item) for job, item in labels if (stop_a, stop_b)[job] in (9, 10)}
        refreshed = source(current, generation="b", captured=10)
        if delta and delta != len(shipped):
            with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
                preview(ReadResults(records), context, refreshed)
            continue
        outstanding = labels - shipped if delta else labels
        quote = preview(ReadResults(records), context, refreshed)
        assert quote.already_released == str(len(outstanding))
        if delta:
            assert quote.shipment.quantity == str(delta)
            assert quote.shipment.job_ids == tuple(records[i]["job_id"] for i in sorted({i for i, _ in shipped}))
        else:
            assert quote.shipment is None
        # One more unit was released at the second capture. Replaying the
        # persisted credit must neither re-charge nor re-credit the old jobs.
        records.append(claim(current, 3, 1, generation="b", shipment=quote.shipment))
        unchanged = source(current, generation="c", captured=20)
        again = preview(ReadResults(records), context, unchanged)
        assert again.already_released == str(len(outstanding) + 1)
        assert again.shipment is None
        if delta:
            records[-1]["shipment"] = None
            with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
                preview(ReadResults(records), context, unchanged)


def test_routing_limits_and_duplicate_crew_and_line_links_are_enforced_before_release():
    workers = tuple(f"S-1-5-21-1-2-3-{2000 + i}" for i in range(25))
    lines = tuple(f"line-{i}" for i in range(201))

    def build(count, size, attached):
        return DispatchRoute(
            revision="1",
            operations=tuple(
                DispatchOperation(
                    name="Inspect",
                    work_center="QC",
                    worker_sids=workers[:size],
                    depends_on=tuple(range(1, i)),
                    line_ids=lines[:attached],
                )
                for i in range(1, count + 1)
            ),
        )

    for count, size, attached in product((0, 1, 2, 39, 40, 41), (0, 1, 24, 25), (0, 1, 200, 201)):
        if 1 <= count <= 40 and 1 <= size <= 24 and attached <= 200:
            route = build(count, size, attached)
            assert len(route.operations) == count
            assert route.operations[-1].worker_sids == workers[:size]
            assert route.operations[-1].line_ids == lines[:attached]
        else:
            with pytest.raises(ValidationError):
                build(count, size, attached)
    for bad in ((0,), (2,), (3,), (1, 1), (41,)):
        with pytest.raises(ValidationError):
            routing((), bad)
    for crew, components in (((workers[0], workers[0]), ()), (workers[:1], ("line", "line"))):
        with pytest.raises(ValidationError):
            DispatchOperation(name="Inspect", work_center="QC", worker_sids=crew, line_ids=components)
