"""Synthetic lead clocks from a purchase journal, read-only buyer view and job feed."""

import json
import sqlite3
import sys
from contextlib import closing, nullcontext
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service import observed_leads
from book_builder.service.api_contract import ContextChanged, ServiceContext
from book_builder.service.observed_lead_calculation import assess, build_samples, source_line
from book_builder.service.observed_lead_purchases import order_samples
from book_builder.service.observed_lead_values import LeadQuery
from book_builder.service.purchase_read import BuyerReportQuery
from book_builder.service.store import Forbidden
from pcmrp.purchase_reporting import buyer_report

TODAY = date(2026, 12, 23)
NOW = datetime(2026, 12, 23, 12, tzinfo=UTC)
CONTEXT = ServiceContext(instance_id="11111111-1111-4111-8111-111111111111", actor_sid="S-1-5-21-1-2-3-1000")
LINE = {
    "line_id": "A",
    "part_number": "008",
    "expected_date": "2026-03-06",
    "stock_quantity": "10",
    "stock_unit": "EA",
    "purchase_quantity": "2",
    "purchase_unit": "BX",
    "units_per_purchase": "5",
}


def issue(*, line=LINE, **overrides):
    return {
        "action": "issue_po",
        "order_id": 10,
        "po_number": "000100",
        "po_count": 1,
        "current_status": "received",
        "revision": 4,
        "issued_revision": 4,
        "created_at": "2026-02-20",
        "sent_at": "2026-03-01",
        "sent_action": "approve_issue",
        "recorded_at": "2026-03-04",  # response was confirmed later
        "document": {
            "supplier_id": "007",
            "supplier_name": "Bolt Co",
            "ship_to": "North",
            "release_of": "1",
            "lines": [line],
        },
        **overrides,
    }


def movement(number, quantity, when, area="Stores", action="receive_po", line="A"):
    return {
        "action": action,
        "receiver": number,
        "receipt": {
            "received_date": f"2026-03-{when:02}",
            "stock_quantity": str(quantity),
            "area": area,
            "line_id": line,
            "receiver_number": number if action != "receive_po" else None,
        },
    }


def promise(revision, **confirmation):
    return {"action": "acknowledge", "revision": revision, "confirmation": confirmation}


def test_late_line_keeps_its_delivery_score_when_the_remaining_line_is_rescheduled():
    purchase = issue(current_status="partial")
    purchase["document"]["lines"].append(LINE | {"line_id": "B", "part_number": "009"})
    rows = [purchase, promise(5, promised_date="2026-03-04"), movement("A1", 10, 5)]
    before, _ = order_samples(rows, TODAY)
    assert before.observation.on_time is False
    # A header date still applies to line B, but cannot turn A into an on-time delivery.
    rows.append(promise(8, promised_date="2026-03-12", acknowledged_on="2026-03-05"))
    first, remaining = order_samples(rows, TODAY)
    assert first == before
    assert first.observation.promised == date(2026, 3, 4)
    assert first.observation.on_time is False and first.observation.first_on_time is False
    estimate, _, _ = assess(first.basis, [first.observation])
    assert (estimate.on_time, estimate.scored) == (0, 1)
    assert remaining.observation.promised == date(2026, 3, 12)
    assert remaining.observation.on_time is None
    first, remaining = order_samples([*rows, movement("B1", 10, 11, line="B")], TODAY)
    assert first == before
    assert remaining.observation.on_time is True and remaining.observation.first_on_time is False


def test_a_later_confirmation_cannot_fill_in_a_missing_promise_during_inspection():
    rows = [
        issue(),
        movement("A", 10, 5, "Hold"),
        promise(7, promised_date="2026-03-08"),
        movement("A", 10, 9, "Stores", "accept_receipt"),
    ]
    (sample,) = order_samples(rows, TODAY)
    row = sample.observation
    assert row.full_arrival == date(2026, 3, 5) and row.full_usable == date(2026, 3, 9)
    assert row.first_promised is row.promised is row.first_on_time is row.on_time is None
    assert assess(sample.basis, [row])[0].scored == 0


def test_rescheduling_before_a_partial_line_reaches_full_receipt_counts_but_later_changes_do_not():
    rows = [
        issue(),
        promise(5, promised_date="2026-03-04"),
        movement("A", 4, 3),
        promise(8, promised_date="2026-03-09"),
        movement("B", 6, 8),
        promise(11, promised_date="2026-03-07"),
    ]
    (sample,) = order_samples(rows, TODAY)
    assert sample.observation.promised == date(2026, 3, 9)
    assert sample.observation.first_on_time is False and sample.observation.on_time is True


def test_backdated_receipt_and_a_later_amendment_keep_the_promise_in_force_at_arrival():
    rows = [
        issue(issued_revision=11),
        promise(5, promised_date="2026-03-04", acknowledged_on="2026-03-01"),
        promise(6, promised_date="2026-03-09", acknowledged_on="2026-03-06"),
        movement("A", 10, 5),
        issue(action="amend_po", revision=11, issued_revision=11, sent_at="2026-03-07"),
        promise(12, promised_date="2026-03-11"),
    ]
    (sample,) = order_samples(rows, TODAY)
    assert sample.observation.promised == date(2026, 3, 4)
    assert sample.observation.on_time is False


def test_correction_reopens_the_schedule_until_the_replacement_quantity_arrives():
    rows = [
        issue(current_status="partial"),
        promise(5, promised_date="2026-03-04"),
        movement("A", 10, 5, "Hold"),
        movement("A", 2, 6, "Hold", "correct_receipt"),
        promise(10, promised_date="2026-03-09"),
    ]
    (partial,) = order_samples(rows, TODAY)
    assert partial.observation.promised == date(2026, 3, 9) and partial.observation.on_time is None
    (finished,) = order_samples(
        [
            *rows,
            movement("B", 2, 9),
            promise(13, promised_date="2026-03-17"),
            movement("A", 8, 11, "Stores", "accept_receipt"),
        ],
        TODAY,
    )
    assert finished.observation.promised == date(2026, 3, 9)
    assert finished.observation.on_time is True and finished.observation.first_on_time is False


def test_march_blanket_one_sample_even_after_split_and_inspection_and_revised_promise():
    rows = [
        issue(),
        promise(5, promised_date="2026-03-07"),
        promise(
            6,
            split_promises=[
                dict(line_id="A", promised_date="2026-03-05", stock_quantity="6"),
                dict(line_id="A", promised_date="2026-03-09", stock_quantity="4"),
            ],
        ),
        movement("1", 6, 5),
        movement("2", 2, 9),
        movement("3", 2, 9, "Hold"),
        movement("3", 2, 11, "Stores", "accept_receipt"),
    ]
    (sample,) = order_samples(rows, TODAY)
    assert sample.basis.target == ("buy", "008", "007")
    assert (sample.basis.site, sample.basis.unit) == ("North", "EA")
    observed = sample.observation
    assert observed.source == "release" and observed.agreement_id == "1"
    assert observed.start == date(2026, 3, 1) == observed.approved
    assert observed.opened == date(2026, 2, 20)
    assert observed.first_arrival == observed.first_available == date(2026, 3, 5)
    assert (observed.opened_to_receipt_days, observed.first_arrival_days, observed.clearance_days) == (17, 4, 2)
    assert (observed.first_days, observed.arrival_days, observed.full_days) == (4, 8, 10)
    assert observed.full_usable == date(2026, 3, 11)
    assert observed.first_on_time is False and observed.on_time is True
    assert (observed.quantity, observed.arrived, observed.usable, observed.held) == ("10", "10", "10", "0")
    assert (observed.purchase_quantity, observed.purchase_unit, observed.units_per_purchase) == ("2", "BX", "5")
    estimate, evidence, digest = assess(sample.basis, [observed])
    assert (estimate.samples, estimate.excluded, estimate.days, estimate.scored) == (1, 0, 10, 1)
    assert evidence[0].weight == 1 and len(digest) == 64


def test_direct_po_shows_approval_and_request_separately_from_commitment_and_same_day_zero():
    start = issue(sent_action="issue")
    start["document"].pop("release_of")
    rows = [
        {"action": "approve", "recorded_at": "2026-02-26"},
        start,
        movement("1", 10, 1),
    ]
    (item,) = order_samples(rows, TODAY)
    observed = item.observation
    assert observed.approved == date(2026, 2, 26)
    assert observed.source == "order" and observed.start == date(2026, 3, 1)
    assert observed.requested == date(2026, 3, 6)
    assert observed.promised is observed.on_time is None
    assert observed.first_days == observed.full_days == 0
    assert observed.opened_to_receipt_days == 9 and observed.clearance_days == 0
    assert assess(item.basis, [observed])[0].days == 0


def test_correction_reopens_quantity_a_return_does_not_and_neither_counts_twice():
    goods = [issue(current_status="partial"), movement("1", 10, 2, "Hold")]
    corrected = [*goods, movement("1", 2, 3, "Hold", "correct_receipt")]
    (receipt,) = order_samples(corrected, TODAY)
    observed = receipt.observation
    assert (observed.arrived, observed.held, observed.corrected, observed.outstanding) == ("8", "8", "2", "2")
    assert observed.full_arrival is None and observed.full_usable is None
    assert observed.overdue and observed.exclusions == ("held", "open")
    complete = [*corrected, movement("1", 8, 5, "Stores", "accept_receipt"), movement("2", 2, 7)]
    (receipt,) = order_samples(complete, TODAY)
    assert receipt.observation.first_days == 4
    assert receipt.observation.full_days == receipt.observation.arrival_days == 6
    returned = [
        *goods,
        movement("1", 7, 3, "Stores", "accept_receipt"),
        movement("1", 3, 4, "Return", "reject_receipt"),
    ]
    (receipt,) = order_samples(returned, TODAY)
    observed = receipt.observation
    assert (observed.arrived, observed.usable, observed.outstanding, observed.returned) == ("10", "7", "0", "3")
    assert observed.short == "3" and observed.exclusions == ("returned",)
    assert observed.arrival_days == 1 and observed.full_days is None
    assert assess(receipt.basis, [observed])[0].samples == 0


@pytest.mark.parametrize(
    ("event", "reason"),
    [
        (issue(sent_at=None), "missing_start"),
        (issue(sent_at="2026-04-01"), "invalid_dates"),
        (issue(created_at="2026-03-02"), "invalid_dates"),
        (issue(current_status="cancelled"), "cancelled"),
        (issue(current_status="uncertain"), "unverified"),
        (issue(line=LINE | {"purchase_quantity": "0.1"}), "unit_mismatch"),
        (issue(line=LINE | {"stock_unit": ""}), "unknown_unit"),
        (issue(line=LINE | {"stock_quantity": "-1"}), "invalid_quantity"),
        (issue(po_count=2), "duplicate"),
    ],
)
def test_unsafe_history_remains_visible_outside_the_estimate(event, reason):
    (sample,) = order_samples([event, movement("R", 10, 5)], TODAY)
    estimate, rows, _ = assess(sample.basis, [sample.observation])
    assert reason in rows[0].exclusions
    assert not rows[0].weight and rows[0].used_days is None
    assert estimate.excluded == 1 and estimate.samples == 0 and estimate.days is None


def test_out_of_order_recording_uses_physical_dates_and_refuses_missing_or_duplicate_receivers():
    partial = [issue(), movement("R", 8, 8)]
    (sample,) = order_samples([*partial, movement("T", 2, 2)], TODAY)
    assert sample.observation.first_days == 1 and sample.observation.full_days == 7
    for other in (movement("R", 2, 8), movement("S", 2, 9, "Stores", "accept_receipt"), movement("T", 3, 9)):
        (sample,) = order_samples([*partial, other], TODAY)
        assert sample.observation.full_days is None
        assert "invalid_receipts" in sample.observation.exclusions


def test_only_new_lines_start_at_an_amendment_existing_line_and_request_history_stay_separate():
    original = issue(issued_revision=9)
    amended = issue(revision=9, issued_revision=9, action="amend_po", sent_at="2026-03-06")
    amended["document"]["lines"] = [
        LINE | {"expected_date": "2026-03-22"},
        LINE | {"line_id": "B", "part_number": "009"},
    ]
    rows = [
        original,
        promise(5, promised_date="2026-03-07"),
        amended,
        movement("1", 10, 8),
        movement("2", 10, 8, line="B"),
    ]
    first, second = order_samples(rows, TODAY)
    assert (first.observation.full_days, second.observation.full_days) == (7, 2)
    assert first.observation.first_on_time is False and first.observation.promised is None
    assert second.observation.first_promised is None
    amended["document"]["lines"] = [LINE | {"purchase_quantity": "3", "stock_quantity": "15"}]
    (changed,) = order_samples(rows, TODAY)
    assert "changed_terms" in changed.observation.exclusions


def job(**overrides):
    return {
        "job_id": "J1",
        "part_number": "P",
        "revision": "D",
        "quantity": "12",
        "required_on": "2026-03-05",
        "released_at": "2026-03-04T23:00:00Z",
        "completed_at": "2026-03-05T01:30:00+00:00",
        **overrides,
    }


def test_unavailable_time_is_never_inferred_from_elapsed_time_or_quantity():
    assert list(build_samples([], NOW)) == []
    samples = list(
        build_samples(
            [
                job(),
                job(job_id="J2", completed_at=None),
                job(job_id="J3", released_at=None),
                job(job_id="J4", completed_at="2026-03-04T22:00:00Z"),
                job(job_id="J5", quantity=0),
                job(job_id="J6", completed_at="2026-03-04T23:10:00Z"),
                job(job_id="J7", completed_at="2026-12-24T00:00:00Z"),
                job(job_id="J8", completed_at="not a timestamp"),
            ],
            NOW,
        )
    )
    basis = samples[0].basis
    assert basis.kind == "make" and basis.revision == "D" and basis.unit is None
    first = samples[0].observation
    assert first.full_days == 0 and first.elapsed_hours == 2.5 and first.on_time is True
    assert first.active_hours is first.labor_hours is None
    assert samples[1].observation.elapsed_hours is None
    assert first.first_available is None and first.usable is None
    assert samples[1].observation.overdue
    assert "missing_start" in samples[2].observation.exclusions
    assert "invalid_dates" in samples[3].observation.exclusions
    assert "invalid_quantity" in samples[4].observation.exclusions
    assert samples[5].observation.full_days == 0
    assert all("invalid_dates" in item.observation.exclusions for item in samples[6:])
    estimate, _, _ = assess(basis, [item.observation for item in samples if item.basis == basis])
    assert (estimate.samples, estimate.overdue, estimate.scored) == (2, 1, 2)
    repeated = list(build_samples([job(), job()], NOW))
    assert all(item.observation.exclusions == ("duplicate",) for item in repeated)
    (late,) = build_samples(iter([job(required_on="2026-03-01")]), NOW)
    assert late.observation.on_time is False


@pytest.mark.parametrize(
    ("release", "completion", "hours", "count"),
    [
        ("2026-03-08T06:30:00Z", "2026-03-09T05:30:00Z", 23, 1),  # daylight saving starts
        ("2026-11-01T05:30:00Z", "2026-11-02T06:30:00Z", 25, 1),  # daylight saving ends
        ("2026-07-10T23:30:00Z", "2026-07-11T04:30:00Z", 5, 0),
        ("2026-07-11T04:30:00Z", "2026-07-11T05:00:00Z", 0.5, 1),
    ],
)
def test_elapsed_uses_instants_while_lead_uses_central_dates(release, completion, hours, count):
    (sample,) = build_samples([job(released_at=release, completed_at=completion)], NOW)
    assert sample.observation.elapsed_hours == hours
    assert sample.observation.full_days == count
    assert assess(sample.basis, [sample.observation])[0].days == count


def test_report_and_overdue_share_the_plant_midnight_boundary_for_both_sources(monkeypatch):
    released = datetime(2026, 7, 10, 23, tzinfo=UTC)
    midnight = datetime(2026, 7, 11, 5, tzinfo=UTC)
    feed = SimpleNamespace(
        released_jobs_for_system=lambda _: [
            job(released_at=released, completed_at=None, required_on="2026-07-10"),
        ]
    )
    monkeypatch.setitem(sys.modules, "book_builder.service.dispatch_links", feed)
    monkeypatch.setattr(observed_leads, "purchase_samples", lambda _, today, basis: ())
    for now, expected, overdue in (
        (midnight - timedelta(seconds=1), date(2026, 7, 10), False),
        (midnight, date(2026, 7, 11), True),
    ):
        monkeypatch.setattr(observed_leads, "datetime", SimpleNamespace(now=lambda zone, value=now: value))
        today, (sample,) = observed_leads._sources(None, "make")
        assert expected == today == observed_leads._sources(None, "buy")[0]
        assert sample.observation.overdue is overdue
        (complete,) = build_samples([job(released_at=released, completed_at=now, required_on="2026-07-10")], NOW)
        assert complete.observation.full_usable == expected
        assert complete.observation.on_time is not overdue


def test_open_dispatch_snapshot_zeroes_and_missing_or_inconsistent_labor_remain_distinct():
    def clocks(**timing):
        (sample,) = build_samples([job(completed_at=None, unit="EA", **timing)], NOW)
        assert sample.basis.unit == "EA"
        row = sample.observation
        assert row.full_days is None and "open" in row.exclusions
        return row.elapsed_hours, row.active_hours, row.labor_hours

    assert clocks(elapsed_seconds=5400, active_seconds=3600, labor_seconds=7200) == (1.5, 1, 2)
    assert clocks(elapsed_seconds=0, active_seconds=0, labor_seconds=0) == (0, 0, 0)
    assert clocks(elapsed_seconds=7200, active_seconds=3600) == (2, 1, None)
    assert clocks(elapsed_seconds=None, active_seconds=-1, labor_seconds=False) == (None, None, None)
    assert clocks(elapsed_seconds=300, active_seconds=600, labor_seconds=600) == (300 / 3600, None, None)


def test_overlapping_dispatch_sessions_flow_through_the_real_job_link_without_employee_identities(monkeypatch):
    # Dispatch is an independent optional system. The pure ledger needs no PostgreSQL fixture.
    domain = pytest.importorskip("book_builder.service.dispatch_domain")
    from book_builder.service import dispatch_values as dv

    first, second, supervisor = (
        dv.DispatchEmployee(sid=f"S-1-5-21-1-2-3-{number}", name=f"Employee {number}") for number in (1001, 1002, 1003)
    )
    step = dv.DispatchOperation(name="Machine", work_center="Mill", worker_sids=(first.sid, second.sid))
    route = dv.DispatchRoute(revision="M1", operations=(step,))
    start = datetime(2026, 7, 10, 23, 30, tzinfo=UTC)
    ledger = domain.WorkLedger("12", route, start)
    together, finish, review = (start + timedelta(hours=h) for h in (1, 2, 9))
    for employee in (first, second):
        ledger.record(employee, together, dv.DispatchStart(kind="start", operation_id=1), supervise=False)
    ledger.record(second, finish, dv.DispatchStop(kind="pause", operation_id=1, reason="Handoff"), supervise=False)
    ledger.record(first, finish, dv.DispatchOutput(kind="finish", operation_id=1, good="12"), supervise=False)
    source = dict(
        demand=dict(demand_id="D1", sales_order="SO1"),
        part_number="P",
        quantity="12",
        unit="EA",
        revision="D",
        generation_id="a" * 64,
        bom_fingerprint="b" * 64,
        policy_revision="1",
        build_on="2026-07-10",
        required_on="2026-07-10",
        components=[],
    )

    def execute(sql, params):
        return [
            dict(
                job_id="WO-0123456789ABCDEF",
                version=ledger.version,
                released_at=start,
                snapshot=dict(source=source, route=route.model_dump(mode="json")),
                progress=ledger.progress(review).model_dump(mode="json"),
            )
        ]

    monkeypatch.setattr(observed_leads, "datetime", SimpleNamespace(now=lambda zone: NOW))
    connection = SimpleNamespace(execute=execute)
    _, (pending,) = observed_leads._sources(connection, "make")
    assert pending.observation.full_days is None and pending.observation.elapsed_hours == 2
    ledger.record(supervisor, review, dv.DispatchApprove(kind="approve"), supervise=True)
    _, (sample,) = observed_leads._sources(connection, "make")
    row = sample.observation
    assert (row.elapsed_hours, row.active_hours, row.labor_hours) == (2, 1, 2)
    assert row.start == row.full_usable == date(2026, 7, 10)
    assert row.on_time is True and row.full_days == 0 and sample.basis.unit == "EA"
    assert "Employee" not in row.model_dump_json() and "S-1-" not in row.model_dump_json()


def population(values):
    jobs = []
    for index, days in enumerate(values):
        finish = NOW - timedelta(days=len(values) - index)
        jobs.append(job(job_id=str(index), completed_at=finish, released_at=finish - timedelta(days=days)))
    return list(build_samples(jobs, NOW))


def test_review_search_and_paging_do_not_cherry_pick_completions(monkeypatch):
    context = CONTEXT
    connection = SimpleNamespace(execute=lambda sql, values: ())
    sources = population([6, 9, 10])
    sources.extend(build_samples([job(job_id="other", revision="B"), job(job_id="out", quantity="1")], NOW))
    monkeypatch.setattr(observed_leads, "_sources", lambda conn, kind, basis: (TODAY, iter(sources)))

    def report(**query):
        return observed_leads._report(
            connection, context, LeadQuery(expected_context=context, kind="make", limit=1, **query)
        )

    assert report().total == 3
    assert report(search="other").groups[0].basis.revision == "B"
    # A match on a single job keeps the group of three, and each page has the same evidence digest.
    sources[0] = replace(sources[0], observation=sources[0].observation.model_copy(update={"reference": "UNIQUE"}))
    (group,) = report(search="unique").groups
    assert group.estimate.days == 9 and group.estimate.samples == 3
    assert group.basis == sources[0].basis
    for index, expected in enumerate(("2", "1", "UNIQUE")):
        page = report(basis=group.basis, offset=index)
        assert page.groups == (group,)
        assert page.observations[0].reference == expected
    sources.pop(0)
    assert report(basis=group.basis).groups[0].evidence != group.evidence


def test_missing_dispatch_link_and_no_production_yet_are_distinct(monkeypatch):
    context = CONTEXT
    connection = SimpleNamespace(execute=lambda sql, values: ())
    query = LeadQuery(expected_context=context, kind="make")
    name = "book_builder.service.dispatch_links"
    monkeypatch.setitem(sys.modules, name, None)
    assert not observed_leads._report(connection, context, query).available
    monkeypatch.setitem(sys.modules, name, SimpleNamespace(released_jobs_for_system=lambda conn: []))
    empty = observed_leads._report(connection, context, query)
    assert empty.available and empty.total == 0 and not empty.groups


@pytest.fixture
def service(monkeypatch):
    """Exercise the typed handler and guard ordering with no database or external source."""
    events = []
    connection = SimpleNamespace(execute=lambda sql, values: ())
    actor = SimpleNamespace(sid=CONTEXT.actor_sid)

    def state(conn, *, lock=False):
        assert conn is connection
        events.append("lock" if lock else "state")
        return {"active_generation": "a" * 64}

    def system(conn, who, name, *, supervise):
        assert conn is connection and who is actor
        events.append(name + (" supervisor" if supervise else ""))

    def permission(conn, who, name):
        assert conn is connection and who is actor
        events.append(name)

    monkeypatch.setattr(observed_leads, "require_system", system)
    monkeypatch.setattr(observed_leads, "authorize_permission", permission)

    def invoke(path, *, inventory=None, **fields):
        store = SimpleNamespace(transaction=lambda **_: nullcontext(connection), state=state)
        body = json.dumps({"expected_context": CONTEXT.model_dump()} | fields).encode()
        request = SimpleNamespace(path="/lead-times/" + path, body=body, command_id=str(uuid4()))
        return observed_leads.execute_observed_leads(store, inventory, actor, CONTEXT, request)

    return invoke, events


def test_real_handler_locks_and_checks_both_systems_and_purchasing_before_dispatch_or_review(service, monkeypatch):
    send, events = service
    link = SimpleNamespace(released_jobs_for_system=lambda _: events.append("jobs") or [job()])
    monkeypatch.setitem(sys.modules, "book_builder.service.dispatch_links", link)
    status, report = send("query", kind="make")
    assert status == 200 and events == ["state", "lead-times", "purchasing", "dispatch supervisor", "jobs"]
    (group,) = report["groups"]
    events.clear()
    review = dict(
        expected_evidence=group["evidence"],
        expected_revision="0",
        basis=group["basis"],
        reason="Job measured",
        action="publish",
    )
    with pytest.raises(Rejected):
        send("review", **review, days=90)
    with pytest.raises(ContextChanged):
        send("query", kind="make", expected_context=CONTEXT.model_dump() | {"actor_sid": "S-1-5-21-1-2-3-1001"})
    assert not events
    monkeypatch.setattr(observed_leads, "_record", lambda *_: events.append("review") or (None, "stale_lead"))
    assert send("review", **review) == (409, {"error": "stale_lead"})
    assert events == ["lock", "lead-times supervisor", "purchasing", "dispatch supervisor", "review"]

    def deny(*_):
        raise Forbidden("Purchasing revoked")

    monkeypatch.setattr(observed_leads, "authorize_permission", deny)
    events.clear()
    with pytest.raises(Forbidden):
        send("query", kind="make")
    assert events == ["state", "lead-times"]


def test_real_handler_checks_scope_again_after_native_projection_and_discards_stale_snapshots(service):
    send, events = service

    def native(_, query):
        assert query.scope == "performance"
        events.append("buyer report")
        return dict(generation_id="b" * 64, result={"captured": False, "total": 0, "items": []})

    inventory = SimpleNamespace(buyer_report=native)
    assert send("history", inventory=inventory) == (409, {"error": "stale_lead"})
    assert events == ["state", "lead-times", "purchasing", "buyer report", "state", "lead-times", "purchasing"]


@pytest.mark.parametrize(("values", "expected"), [([8, 5], 6), ([6, 9, 10], 9), ([6, 9, 12], 10)])
def test_newer_completions_weigh_more_and_reordering_the_feed_cannot_change_a_decision(values, expected):
    samples = population(values)
    basis = samples[0].basis
    observations = [sample.observation for sample in samples]
    result = assess(basis, observations)
    assert result == assess(basis, list(reversed(observations)))
    estimate, rows, _ = result
    assert estimate.days == estimate.weighted == expected
    assert [item.weight for item in rows] == list(range(len(values), 0, -1))
    assert estimate.flagged == 0 and estimate.lower is None


def test_median_band_bounds_recent_outlier_influence_without_hiding_raw_days_or_ties():
    samples = population([6, 6, 6, 6, 106])
    observed = [sample.observation for sample in samples]
    estimate, rows, digest = assess(samples[0].basis, observed)
    assert (estimate.samples, estimate.minimum, estimate.maximum, estimate.median, estimate.mean) == (5, 6, 106, 6, 26)
    assert estimate.raw_weighted == pytest.approx(590 / 15)
    assert estimate.weighted == pytest.approx(100 / 15) and estimate.days == 7
    assert estimate.lower == 4 and estimate.upper == 8 and estimate.flagged == 1
    assert (rows[0].full_days, rows[0].used_days, rows[0].weight) == (106, 8, 5)
    tied = observed + [observed[0].model_copy(update={"reference": "T"})]
    _, reviewed, after = assess(samples[0].basis, tied)
    assert digest != after
    assert reviewed[-1].weight == reviewed[-2].weight == 1


def test_actual_read_only_buyer_projection_never_turns_last_receipt_into_usable_stock():
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.execute("""CREATE TABLE source_purchase_history (
            po_number TEXT, item_number TEXT, part_number TEXT, supplier_id TEXT, supplier_name TEXT,
            order_date TEXT, due_date TEXT, last_receipt TEXT, terms TEXT, unit TEXT, stock_unit TEXT,
            ordered TEXT, received TEXT, stock_open TEXT, cost TEXT, alternate_currency TEXT, status TEXT,
            rejected TEXT, related_document TEXT)""")
        base = dict(ordered="2", received="2", unit="BX", rejected="0", related=None, last="2026-03-05")
        db.executemany(
            """INSERT INTO source_purchase_history VALUES
              ('100',:line,'008','007','Steel','2026-03-01','2026-03-06',:last,'private',:unit,'EA',
               :ordered,:received,'0','private',NULL,'closed',:rejected,:related)""",
            [
                base | {"line": str(index)} | changes
                for index, changes in enumerate(
                    (
                        {},
                        dict(related="B2"),
                        dict(unit=None),
                        dict(received="1"),
                        dict(rejected="1"),
                        dict(last="2026-02-05"),
                        dict(line="D"),
                        dict(line="D"),
                    )
                )
            ],
        )
        db.execute("PRAGMA query_only=ON")
        page = buyer_report(db, BuyerReportQuery(scope="performance").model_dump(mode="json"), TODAY)
        lines = [source_line(row, TODAY) for row in page["items"]]
    assert [line.exclusion for line in lines] == [
        "unproven",
        "agreement",
        "unit",
        "incomplete",
        "returned",
        "dates",
        "ambiguous",
        "ambiguous",
    ]
    assert lines[0].elapsed_days == 4 and all(line.elapsed_days is None for line in lines[1:])
    assert (lines[0].unit, lines[0].stock_unit) == ("BX", "EA")
    assert all("private" not in line.model_dump_json() for line in lines)
