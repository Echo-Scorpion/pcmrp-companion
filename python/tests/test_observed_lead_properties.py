"""Properties of the real job and purchase evidence, with no service or native data."""

from datetime import UTC, date, datetime, timedelta, timezone
from decimal import Decimal
from fractions import Fraction
from itertools import combinations_with_replacement, product
from math import ceil, floor
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

from book_builder.service import observed_leads
from book_builder.service.api_contract import ServiceContext
from book_builder.service.dispatch_domain import WorkLedger
from book_builder.service.dispatch_values import DispatchEmployee, DispatchOperation, DispatchRoute, DispatchStart
from book_builder.service.observed_lead_calculation import assess, build_samples
from book_builder.service.observed_lead_purchases import order_samples
from book_builder.service.observed_lead_values import LeadReview
from book_builder.service.promise_score import Arrival, PromiseQuery, score_order, totals
from book_builder.service.purchase_values import LinePromise, SplitPromise, SupplierConfirmation
from pcmrp.lead_time import resolve_lead_time

START = datetime(2026, 5, 5, 12, tzinfo=UTC)
CONTEXT = ServiceContext(instance_id="11111111-1111-4111-8111-111111111111", actor_sid="S-1-5-21-1-2-3-1001")


def job(reference, **changes):
    return {
        "job_id": reference,
        "part_number": "PART-A",
        "unit": "EA",
        "quantity": "2",
        "revision": "B",
        "required_on": "2026-05-06",
        "released_at": START - timedelta(days=2),
        "completed_at": START,
        **changes,
    }


def test_open_clock_ticks_preserve_publishable_lead_evidence_until_a_job_event(monkeypatch):
    """One completed job and one ticking open job used to make even a one-second review stale."""
    crew = tuple(DispatchEmployee(sid=f"S-1-5-21-1-2-3-{i}", name=f"Worker {i}") for i in (1001, 1002))
    operation = DispatchOperation(name="Cut", work_center="Mill", worker_sids=tuple(e.sid for e in crew))
    ledger = WorkLedger("2", DispatchRoute(revision="1", operations=(operation,)), START)

    def read(seconds, **changes):
        now = START + timedelta(seconds=seconds)
        timing = ledger.progress(now).timing.model_dump()
        opened = job("OPEN", released_at=START, completed_at=None, version=str(ledger.version), **timing, **changes)
        samples = list(build_samples([job("DONE"), opened], now))
        group, rows = observed_leads._group(samples[0].basis, samples, None)
        return group, next(row for row in rows if row.reference == "OPEN"), samples

    before = None
    for employees in range(3):
        if employees:
            ledger.record(crew[employees - 1], START, DispatchStart(kind="start", operation_id=1), supervise=False)
        original, _, _ = read(0)
        assert original.estimate.days == 2 and original.estimate.excluded == original.estimate.samples == 1
        # All three states have zero seconds at this instant. The work event still matters.
        if before:
            assert original.evidence != before.evidence
        before = original
        for seconds in (1, 59, 60, 3600, 86_399):
            current, live, samples = read(seconds)
            assert live.elapsed_hours == seconds / 3600
            assert live.active_hours == (seconds if employees else 0) / 3600
            assert live.labor_hours == employees * seconds / 3600
            assert live.weight == 0 and live.full_days is None
            assert current.estimate == original.estimate
            assert current.evidence == original.evidence
        assert read(1, required_on="2026-05-07")[0].evidence != original.evidence
        assert read(3 * 86_400)[0].evidence != original.evidence  # The open job is now overdue.

    # Exercise the actual publication gate. Only the repository reads and insert are stand-ins.
    command = LeadReview(
        expected_context=CONTEXT,
        basis=original.basis,
        expected_revision="0",
        expected_evidence=original.evidence,
        action="publish",
        reason="Reviewed completed jobs",
    )
    actor = SimpleNamespace(sid=CONTEXT.actor_sid)
    monkeypatch.setattr(observed_leads, "employee_name", lambda *_: "Supervisor")
    monkeypatch.setattr(observed_leads, "_history", lambda *_: ())
    monkeypatch.setattr(observed_leads, "_sources", lambda *_: (START.date(), samples))
    connection = Mock()
    connection.execute.return_value.fetchone.side_effect = [
        None,
        {
            "basis": original.basis.model_dump(),
            "estimate": original.estimate.model_dump(mode="json"),
            "action": "publish",
            "evidence": original.evidence,
            "revision": 1,
            "days": 2,
            "reason": command.reason,
            "actor_name": "Supervisor",
            "changed_at": START,
        },
        None,
    ]
    decision, error = observed_leads._record(connection, actor, "first", command)
    assert not error and decision.days == 2
    assert connection.execute.call_args.args[1][6:9] == (original.evidence, "publish", 2)
    samples = read(1, required_on="2026-05-07")[2]
    assert observed_leads._record(connection, actor, "second", command) == (None, "stale_lead")
    assert connection.execute.call_count == 3


def test_plant_days_and_elapsed_seconds_agree_across_offsets_and_both_clock_changes():
    # Known Central transitions in 2026. The oracle uses arithmetic on UTC and
    # the prescribed offsets, independently of the production timezone library.
    spring = datetime(2026, 3, 8, 8, tzinfo=UTC)
    fall = datetime(2026, 11, 1, 7, tzinfo=UTC)

    def local_day(instant):
        return (instant - timedelta(hours=5 if spring <= instant < fall else 6)).date()

    for change, hours, duration, offset in product(
        (spring, fall), (-27, -3, -2, -1, 0, 1, 21, 22, 23), (0, 1, 3600, 7200, 86_400), (-8, 0, 9)
    ):
        start = change + timedelta(hours=hours, seconds=-1)
        end = start + timedelta(seconds=duration)
        zone = timezone(timedelta(hours=offset))
        due = local_day(end)
        data = job("A", released_at=start.astimezone(zone).isoformat(), completed_at=end.isoformat())
        for delta in (-1, 0, 1):
            expected = due + timedelta(days=delta)
            (sample,) = build_samples([data | {"required_on": expected}], end)
            row = sample.observation
            assert row.full_usable == due and row.start == local_day(start)
            assert row.full_days == (due - local_day(start)).days
            assert row.elapsed_hours == duration / 3600
            assert row.on_time is (delta >= 0)
        (premature,) = build_samples([data], end - timedelta(seconds=1))
        assert "invalid_dates" in premature.observation.exclusions
        assert premature.observation.on_time is premature.observation.full_days is None


def test_bounded_lead_estimator_handles_tied_completions_outliers_and_unusable_rows():
    def midpoint(numbers):
        seq = sorted(numbers)
        return Fraction(seq[(len(seq) - 1) // 2] + seq[len(seq) // 2], 2)

    for count in range(7):
        for durations in combinations_with_replacement((0, 1, 3, 9, 90), count):
            # Alternate the extremes, pairing adjacent observations on one day.
            lengths = durations[::2] + durations[1::2][::-1]
            jobs = [job("OPEN", completed_at=None)]
            for i, length in enumerate(lengths):
                finish = START + timedelta(days=i // 2)
                jobs.append(job(f"J{i}", released_at=finish - timedelta(days=length), completed_at=finish))
            samples = list(build_samples(jobs, START + timedelta(days=8)))
            observations = [s.observation for s in samples]
            estimate, rows, tag = assess(samples[0].basis, observations)
            assert assess(samples[0].basis, reversed(observations)) == (estimate, rows, tag)
            assert estimate.samples == count and estimate.excluded == 1
            by_job = {row.reference: row for row in rows}
            assert by_job["OPEN"].weight == 0 and by_job["OPEN"].used_days is None
            if not count:
                assert estimate.days is estimate.mean is estimate.weighted is None
                continue
            center = midpoint(lengths)
            radius = max(2, 3 * midpoint([abs(n - center) for n in lengths]))
            low, high = (floor(max(0, center - radius)), ceil(center + radius)) if count >= 5 else (None, None)
            assert (estimate.minimum, estimate.median, estimate.maximum) == (min(lengths), center, max(lengths))
            assert (estimate.lower, estimate.upper) == (low, high)
            weighted = raw = weight = flags = 0
            for i, length in enumerate(lengths):
                row = by_job[f"J{i}"]
                expected = length if count < 5 else sorted((low, length, high))[1]
                rank = 1 + i // 2
                assert (row.weight, row.used_days, row.full_days) == (rank, expected, length)
                weighted += rank * expected
                raw += rank * length
                weight += rank
                flags += expected != length
            assert estimate.flagged == flags and estimate.raw_weighted == raw / weight
            assert estimate.weighted == weighted / weight
            assert (estimate.days - 1) * weight < weighted <= estimate.days * weight


def test_configured_lead_precedence_does_not_promote_zero_or_negative_candidates():
    for inputs in product((None, -1, 0, 0.5, 5, 3650), repeat=3):
        # Vary every lower-priority value even when a higher-priority value is
        # selected. Duplicate numeric values still require the correct source.
        result = resolve_lead_time(part_override=inputs[0], pcmrp_lead=inputs[1], type_default=inputs[2])
        valid = {
            name: days
            for name, days in zip(("override", "pcmrp", "type_default"), inputs, strict=True)
            if days is not None and days > 0
        }
        source = next(iter(valid), "global_default")
        assert result == (valid.get(source, 5), source)


def test_group_root_uses_resolved_classification_across_configured_lead_changes():
    # The grouped header has a display label. It must follow the same source as
    # the ungrouped Inventory row even when that label names a real part type.
    from book_builder.main import IPCHandler

    for override, raw, default, label in product((0, 3), (0, 7), (0, 11), ("EACH", "TUBE", "")):
        config = SimpleNamespace(
            lead_overrides=[{"part_number": "p", "lead_days": override}],
            part_types=[
                {"name": "ASSY", "default_lead_time_days": default},
                {"name": "EACH", "default_lead_time_days": 79},
                {"name": "TUBE", "default_lead_time_days": 53},
            ],
        )
        capture = SimpleNamespace(configuration=config, part_records={"P": {"LTIME": raw, "PARTTYPE": "TUBE"}})
        plan = SimpleNamespace(capture=Mock(return_value=capture), resolved_parts=lambda: {"P": {"parttype": "ASSY"}})
        handler = SimpleNamespace(_production_planning=plan)
        root = {"part_number": "p", "ticket_type": label}
        ordinary = {"part_number": "P", "ticket_type": "assy", "ltime": raw}
        IPCHandler._enrich_lead_times(handler, [root, ordinary], source_classified_items=[root])
        assert root["lead_days"] == ordinary["lead_days"] == (override or raw or default or 5)
        assert root["lead_source"] == ordinary["lead_source"]
        assert root["ticket_type"] == label


DAY = date(2026, 3, 1)
TODAY = DAY + timedelta(days=30)
A, B = UUID(int=1), UUID(int=2)


def line(identity, count):
    return dict(
        line_id=identity,
        part_number=f"PART-{identity.int}",
        stock_quantity=count,
        stock_unit="EA",
        purchase_quantity=count,
        purchase_unit="EA",
        units_per_purchase="1",
        expected_date=DAY + timedelta(days=3),
    )


def issue(lines, release=True):
    document = dict(
        supplier_id="007",
        supplier_name="North",
        ship_to="Plant",
        release_of="14" if release else None,
        lines=[dict(row, line_id=str(row["line_id"])) for row in lines],
    )
    return dict(
        action="issue_po",
        order_id=19,
        po_number="000019",
        po_count=1,
        current_status="partial",
        revision=1,
        issued_revision=1,
        created_at=DAY - timedelta(days=28),
        sent_at=DAY,
        sent_action="approve_issue",
        recorded_at=DAY + timedelta(days=2),
        document=document,
    )


def arrival(identity, revision, count, when, operation="receive_po", area="Stores", receiver="1"):
    return Arrival(
        line_id=identity,
        posted_revision=revision,
        receiver_number=receiver,
        operation=operation,
        stock_quantity=str(count),
        area=area,
        received_date=DAY + timedelta(days=when),
        packing_slip=f"PACK-{receiver}",
    )


def project(lines, acknowledgments, movements, release=True):
    """Pass the same evidence through the two production reporting paths."""
    header = issue(lines, release)
    journal = [
        dict(action="acknowledge", revision=revision, confirmation=ack.model_dump(mode="json"))
        for revision, ack in acknowledgments
    ]
    journal.extend(
        dict(
            action=item.operation,
            revision=item.posted_revision,
            receiver=item.receiver_number,
            receipt=item.model_dump(mode="json"),
        )
        for item in movements
    )
    observed = [s.observation for s in order_samples([header, *sorted(journal, key=lambda r: r["revision"])], TODAY)]
    document = SimpleNamespace(supplier_id="007", lines=[SimpleNamespace(**item) for item in lines])
    scored = list(
        score_order(header | {"status": "partial"}, document, acknowledgments, movements, TODAY, PromiseQuery())
    )
    return observed, scored


def test_receipt_prefixes_conserve_stock_and_distinguish_arrived_from_usable():
    promise = SupplierConfirmation(reference="A", acknowledged_on=DAY, promised_date=DAY + timedelta(days=3), lines=())
    # Each possible prefix is also a terminal case with the later movements
    # omitted. Corrections must leave a positive original hold.
    for unit, ordered in product((Decimal("1"), Decimal("0.001")), range(1, 6)):
        for initial in range(1, ordered + 1):
            for correction in range(initial):
                kept = initial - correction
                for accepted in range(kept + 1):
                    for returned, stores in product(range(kept - accepted + 1), range(ordered - kept + 1)):
                        events = [arrival(A, 3, initial * unit, 1, area="Hold")]
                        if correction:
                            events.append(arrival(A, 4, correction * unit, 2, "correct_receipt", "Hold"))
                        if accepted:
                            events.append(arrival(A, 5, accepted * unit, 4, "accept_receipt"))
                        if returned:
                            events.append(arrival(A, 6, returned * unit, 5, "reject_receipt", "Return"))
                        if stores:
                            events.append(arrival(A, 7, stores * unit, 6, receiver="2"))
                        (row,), (score,) = project([line(A, str(ordered * unit))], [(2, promise)], events)
                        held = kept - accepted - returned
                        usable = accepted + stores
                        missing = ordered - kept - stores
                        assert Decimal(row.arrived) + Decimal(row.outstanding) == ordered * unit
                        assert Decimal(row.arrived) == sum(map(Decimal, (row.held, row.returned, row.usable)))
                        assert Decimal(row.held) == held * unit and Decimal(row.returned) == returned * unit
                        assert Decimal(row.corrected) == correction * unit and Decimal(row.usable) == usable * unit
                        assert Decimal(row.short) == (ordered - usable) * unit
                        assert row.start == DAY and row.source == "release" and row.first_arrival_days == 1
                        assert row.first_days == (4 if accepted else 6 if stores else None)
                        assert row.arrival_days == (None if missing else 6 if stores else 1)
                        assert row.full_days == (None if usable < ordered else 6 if stores else 4)
                        assert bool(row.exclusions) == (usable < ordered)
                        assert score.status == (
                            "returned" if returned else "inspection" if held else "open" if missing else "scored"
                        )
                        if score.status == "scored":
                            assert score.completed == row.full_arrival
                            assert totals([score]).latest_on_time == int(not stores)


def test_line_scores_freeze_at_full_receipt_while_the_other_promise_still_moves():
    # The first unit arrives before the revision. Split schedules can promise
    # only the remaining two units. The final revision is for the still-open B.
    lines = [line(A, "3"), line(B, "1")]
    moves = [arrival(A, 3, 1, 1), arrival(A, 5, 2, 5, receiver="2"), arrival(B, 7, 1, 8, receiver="3")]
    for first_day, updated, b_day, split in product(range(3, 8), range(3, 8), (7, 8, 9), (True, False)):
        first = SupplierConfirmation(reference="F", acknowledged_on=DAY, promised_date=DAY + timedelta(days=first_day))
        target = DAY + timedelta(days=updated)
        pieces = tuple(
            SplitPromise(line_id=A, promised_date=target - timedelta(days=offset), stock_quantity="1")
            for offset in (0, 1)
        )
        revised = SupplierConfirmation(
            reference="R",
            acknowledged_on=DAY + timedelta(days=1),
            promised_date=DAY + timedelta(days=9),
            lines=() if split else (LinePromise(line_id=A, promised_date=target),),
            split_promises=pieces if split else (),
        )
        later = SupplierConfirmation(
            reference="L",
            acknowledged_on=DAY + timedelta(days=5),
            promised_date=DAY + timedelta(days=b_day),
            split_promises=(),
        )
        acks = [(2, first), (4, revised)]
        before, initial = project(lines, acks, moves[:2], release=False)
        after, final = project(lines, [*acks, (6, later)], moves, release=False)
        assert before[0] == after[0] and initial[0] == final[0]
        assert initial[1].status == "open" and totals(initial).eligible == 1
        assert after[0].source == "order" and after[0].start == DAY and after[0].arrival_days == 5
        assert after[0].promised == final[0].latest.promised == target
        assert after[1].promised == final[1].latest.promised == later.promised_date
        assert final[0].latest.split is split
        assert totals(final).model_dump() == dict(
            lines=2,
            eligible=2,
            first_on_time=int(5 <= first_day),
            latest_on_time=int(5 <= updated) + int(8 <= b_day),
            changed=int(first_day != updated) + int(first_day != b_day),
        )
        for item, score in zip(after, final, strict=True):
            assert item.first_on_time is (score.completed <= score.first.promised)
            assert item.on_time is (score.completed <= score.latest.promised)


def test_nonconserving_split_schedules_cannot_improve_either_promise_rate():
    for received, left, right in product(range(3), range(1, 5), range(1, 5)):
        moves = ([arrival(A, 2, received, 1)] if received else []) + [arrival(A, 4, 4 - received, 4, receiver="2")]
        schedule = SupplierConfirmation(
            reference="S",
            acknowledged_on=DAY + timedelta(days=1),
            split_promises=tuple(
                SplitPromise(line_id=A, promised_date=DAY + timedelta(days=due), stock_quantity=str(n))
                for n, due in ((left, 2), (right, 4))
            ),
        )
        _, scored = project([line(A, "4")], [(3, schedule)], moves)
        valid = left + right + received == 4
        assert scored[0].status == ("scored" if valid else "invalid_schedule")
        result = totals(scored)
        assert result.eligible == result.first_on_time == result.latest_on_time == int(valid)
