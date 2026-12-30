"""Synthetic links from actual Dispatch, production allocations, and access policy."""

from copy import deepcopy
from datetime import UTC, datetime, timedelta
from itertools import product
from types import SimpleNamespace
from uuid import UUID

import pytest

from book_builder.service import observed_lead_links
from book_builder.service.dispatch_domain import WorkLedger
from book_builder.service.dispatch_links import released_jobs_for_system
from book_builder.service.dispatch_values import (
    DispatchApprove,
    DispatchEmployee,
    DispatchOperation,
    DispatchOutput,
    DispatchRoute,
    DispatchStart,
    DispatchStop,
)
from book_builder.service.inventory_timeline import explain_timeline
from book_builder.service.schedule import _access_for
from book_builder.service.schedule_links import read_inputs
from book_builder.service.schedule_materials import run_schedule
from book_builder.service.schedule_repository import _access, _visible_grants, current_plans
from book_builder.service.schedule_values import PartRule, ScheduleRequest, ScheduleSearch
from book_builder.service.store import Forbidden
from book_builder.service.systems import employee_systems
from pilot_tests.test_schedule_links import ACTOR, Directory
from pilot_tests.test_schedule_materials import owner, sale, scope, sealed  # noqa: F401

EPOCH = datetime(2027, 1, 4, 8, tzinfo=UTC)


def test_timeline_coverage_conserves_each_need_and_bucket_under_split_and_reordered_allocations():
    # Tenths are exact in the oracle. A stock allocation has priority over
    # any timing annotation. A second demand may draw from the same supply.
    buckets = ("stock", "by_need", "after_need", "overdue", "unknown_date", "short")
    stock = "supply:area:A/B:STORES"
    for left, right, reverse in product(buckets, buckets, (True, False)):
        evidence = {
            "supply": [{"kind": "inventory_area", "part_number": "A/B", "supply_id": stock}],
            "demands": [{"demand_id": key} for key in ("job", "next", "empty")],
            "allocations": [],
            "shortages": [],
        }
        for name in buckets[1:-1]:
            evidence["supply"].append({"kind": "purchase_line", "supply_id": name})
        for key, bucket, tenths in (("job", left, 1), ("job", right, 2), ("next", left, 3)):
            line = {"demand_id": key, "quantity": tenths / 10}
            if bucket == "short":
                evidence["shortages"].append(line)
            else:
                line.update(
                    supply_id=stock if bucket == "stock" else bucket,
                    timing_bucket="by_need" if bucket == "stock" else bucket,
                )
                evidence["allocations"].append(line)
        if reverse:
            for values in evidence.values():
                values.reverse()
        before = deepcopy(evidence)
        explain_timeline(evidence)
        coverage = {item["demand_id"]: item["coverage"] for item in evidence["demands"]}
        expected = {left: 0.1, right: 0.2} if left != right else {left: 0.3}
        assert coverage == {"job": expected, "next": {left: 0.3}, "empty": {}}
        assert evidence["allocations"] == before["allocations"]
        assert evidence["shortages"] == before["shortages"]
        assert [row.get("area_slot") for row in evidence["supply"] if row["supply_id"] == stock] == ["STORES"]
        once = deepcopy(evidence)
        explain_timeline(evidence)
        assert evidence == once


def test_planning_lead_visibility_and_saved_authority_agree_across_all_grant_combinations(monkeypatch):
    calls = []

    def published(connection):
        calls.append(connection)
        return [dict(part_number="VALVE", kind=kind, days=0, supplier_id=None) for kind in ("buy", "make")]

    monkeypatch.setattr(observed_lead_links, "approved_leads_for_system", published)
    monkeypatch.setattr("book_builder.service.dispatch_links.released_jobs_for_system", lambda _: [])
    for planning, buying, leads, dispatch, supervision in product((False, True), repeat=5):
        enabled = [name for name, yes in (("planning", planning), ("lead-times", leads), ("dispatch", dispatch)) if yes]
        conn = Directory(*enabled, purchasing=buying, supervised=("planning", "dispatch") if supervision else ())
        calls.clear()
        if not planning:
            with pytest.raises(Forbidden):
                read_inputs(conn, ACTOR)
            assert not calls
            continue
        inputs = read_inputs(conn, ACTOR)
        assert bool(calls) == (buying and leads)
        rights = _visible_grants(conn, ACTOR, employee_systems(conn, ACTOR, "Operator"))
        for kind in ("buy", "make"):
            can_use = buying and leads and (kind == "buy" or (dispatch and supervision))
            assert any(row.kind == kind for row in inputs.leads) == can_use
            stored = SimpleNamespace(
                projection=SimpleNamespace(sources=(), lines=[SimpleNamespace(approved=[SimpleNamespace(kind=kind)])]),
                draft=SimpleNamespace(deliveries=(), rules=()),
            )
            required = _access_for(stored)
            assert (required <= rights) == can_use
            if can_use:
                _access(conn, ACTOR, required)
            else:
                with pytest.raises(Forbidden):
                    _access(conn, ACTOR, required)
        assert ("lead-times" in rights) == (buying and leads and dispatch and supervision)


class _JobRows(Directory):
    """Inert result rows. All state transitions, live timing and job projection run in the service."""

    def __init__(self, rows, journal, seconds):
        super().__init__("planning", "dispatch")
        self.rows = rows
        self.journal = journal
        self.at = EPOCH + timedelta(seconds=seconds)
        self.clock_reads = 0

    def execute(self, statement, args=()):
        if "dispatch_current" in statement:
            return [dict(row) for row in self.rows]
        if "dispatch_events" in statement:
            return [row for row in self.journal if row["job_id"] in args[0]]
        if "clock_timestamp" in statement:
            self.clock_reads += 1
            return SimpleNamespace(fetchone=lambda: {"at": self.at})
        return super().execute(statement, args)


def _pinned_job(index, state, revision):
    employee = DispatchEmployee(sid=ACTOR.sid, name="Private worker")
    route = DispatchRoute(
        revision="1", operations=(DispatchOperation(name="Fit", work_center="Assembly", worker_sids=(employee.sid,)),)
    )
    ledger = WorkLedger("1.25", route, EPOCH)
    job_id = f"WO-{index:016X}"
    source = dict(
        demand=dict(demand_id="D-1", sales_order="SO-1"),
        part_number="FRAME",
        unit="EA",
        revision=revision,
        generation_id="a" * 64,
        policy_revision="1",
        bom_fingerprint="b" * 64,
        quantity="1.25",
        build_on="2027-01-04",
        required_on="2027-01-10",
        components=[dict(line_id="a/b", part_number="SEAL", quantity="0.375", unit="EA")],
    )
    if state:
        ledger.record(
            employee, EPOCH + timedelta(seconds=2), DispatchStart(kind="start", operation_id=1), supervise=False
        )
    if state == 2:
        ledger.record(
            employee,
            EPOCH + timedelta(seconds=5),
            DispatchStop(kind="pause", operation_id=1, reason="Hold"),
            supervise=False,
        )
    elif state >= 3:
        ledger.record(
            employee,
            EPOCH + timedelta(seconds=5),
            DispatchOutput(kind="finish", operation_id=1, good="1.25"),
            supervise=False,
        )
    if state == 4:
        ledger.record(employee, EPOCH + timedelta(seconds=8), DispatchApprove(kind="approve"), supervise=True)
    row = dict(
        job_id=job_id,
        version=ledger.version,
        released_at=EPOCH,
        assigned_sids=[employee.sid],
        active_sids=list(ledger.active),
        snapshot=dict(source=source, route=route.model_dump(mode="json")),
        progress=ledger.progress(EPOCH).model_dump(mode="json"),
    )
    events = [
        dict(
            job_id=job_id,
            version=int(e.version),
            actor_sid=e.actor.sid,
            actor_name=e.actor.name,
            occurred_at=e.at,
            action=e.action.model_dump(mode="json"),
        )
        for e in ledger.events
    ]
    # A later cursor cannot alter a read pinned to the previous job row.
    events.append(
        dict(
            job_id=job_id,
            version=ledger.version + 1,
            actor_sid=employee.sid,
            actor_name=employee.name,
            occurred_at=EPOCH + timedelta(seconds=9),
            action={"kind": "approve"},
        )
    )
    return row, events


def test_batched_dispatch_projection_pins_one_read_clock_and_never_promotes_unapproved_finish_to_completion():
    for revision, second in product(("", "  ", "B"), (10, 61, 86401)):
        releases = [_pinned_job(n + 1, n, revision) for n in range(5)]
        db = _JobRows([row for row, _ in releases], [event for _, events in releases for event in events], second)
        full = released_jobs_for_system(db)
        assert db.clock_reads == 1
        assert [item["elapsed_seconds"] for item in full] == [second, second, second, 5, 5]
        assert [item["active_seconds"] for item in full] == [0, second - 2, 3, 3, 3]
        assert [item["waiting_seconds"] for item in full] == [second, 2, second - 3, 2, 2]
        narrow = read_inputs(db, ACTOR)
        assert db.clock_reads == 2 and narrow.jobs_state == "available"
        assert [item.job_id for item in narrow.jobs] == [row["job_id"] for row, _ in releases]
        assert [job.completed_at for job in narrow.jobs] == [None] * 4 + [full[-1]["finished_at"]]
        assert full[-1]["finished_at"] != full[-1]["approved_at"]
        for job in narrow.jobs:
            assert job.revision == (revision.strip() or None)
            assert job.quantity == "1.25" and job.components[0].quantity == "0.375"
            assert job.components[0].line_id == "a/b"
            assert set(job.model_dump()) == {
                "job_id",
                "part_number",
                "revision",
                "quantity",
                "required_on",
                "released_at",
                "completed_at",
                "components",
            }


class _PlanRows(Directory):
    def __init__(self, rows):
        super().__init__("planning", supervised=("planning",))
        self.rows = rows
        self.requested = set()

    def execute(self, statement, args=()):
        if "schedule_current" in statement:
            return SimpleNamespace(fetchall=lambda: self.rows)
        if "employee_credentials" in statement:
            self.requested.update(args[0])
            return [dict(sid=sid, display_name="Employee", account_name=None) for sid in args[0]]
        return super().execute(statement, args)


def test_restricted_booking_projection_resolves_only_visible_names_and_masks_every_other_field():
    # Exercise the adaptation of database rows even if a future query returns
    # a populated detail for a row whose visibility bit is false.
    for length in (0, 1, 39, 40, 41):
        for frequency in (1, 2, 3, 42):
            rows = [
                dict(
                    scenario_id=UUID(int=n + 1),
                    revision=3,
                    action="firm",
                    visible=bool(n % frequency),
                    name=f"Scenario {n}",
                    reason=f"Reason {n}",
                    actor_sid=f"S-1-5-21-1-2-3-{2000 + n}",
                    recorded_at=EPOCH,
                    source_check=None,
                )
                for n in range(length)
            ]
            conn = _PlanRows(rows)
            ordinary, restricted, more = current_plans(conn, ACTOR, "Operator", 0)
            assert more == (length > 40)
            visible = [row for row in rows[:40] if row["visible"]]
            assert conn.requested == {row["actor_sid"] for row in visible}
            assert [e.name for e in ordinary] == [row["name"] for row in visible]
            assert all(e.actor_name == "Employee" for e in ordinary)
            assert [row.model_dump(mode="json") for row in restricted] == [
                {"scenario_id": str(row["scenario_id"]), "revision": "3"} for row in rows[:40] if not row["visible"]
            ]


def test_planning_pages_preserve_every_order_and_put_unknown_dates_after_the_last_valid_day(sealed):  # noqa: F811
    for count, reverse in product((2, 39, 40, 41, 81), (True, False)):
        due = [None, "9999-12-31", *["2027-01-05"] * (count - 2)]
        orders = [sale(str(100 + i), due=day) for i, day in enumerate(due)]
        planning = owner([dict(PARTNO="FRAME", PART_ASSY="P")], orders[::-1] if reverse else orders)
        rows = []
        for offset in range(0, count + 40, 40):
            page = run_schedule(planning, sealed, ScheduleRequest(find=ScheduleSearch(kind="order", offset=offset)))
            assert page.total == count
            assert len(page.sources) == max(0, min(40, count - offset))
            rows.extend(page.sources)
        assert len({row.demand_id for row in rows}) == count
        assert [row.required_on for row in rows] == ["2027-01-05"] * (count - 2) + ["9999-12-31", None]
        assert {row.reference for row in rows} == {str(100 + i) for i in range(count)}


def test_schedule_build_and_component_work_follow_only_the_uncovered_root_quantity(sealed):  # noqa: F811
    for on_hand, duration, due in product(range(5), (1, 2.25), ("2027-01-15", None)):
        planning = owner(
            [
                dict(PARTNO="FRAME", PART_ASSY="A", ONHAND=on_hand, LTIME=duration),
                dict(PARTNO="SEAL", PART_ASSY="P", LTIME=1),
            ],
            [sale(quantity=3, due=due)],
            (("FRAME", "SEAL", 2, "10", "", None, None),),
        )
        before = planning.inventory().to_dict()
        result = run_schedule(planning, sealed, ScheduleRequest(draft=scope()))
        assert before == planning.inventory().to_dict()
        root, *children = result.lines
        needed = max(0, 3 - on_hand)
        assert root.gross == "3" and root.shortage == str(needed)
        assert ("missing_date" in result.blockers) == (due is None)
        if needed:
            assert len(children) == 1
            assert children[0].parent_id == root.line_id and children[0].gross == str(2 * needed)
            assert root.action == "make" and root.lead_source == "pcmrp"
            expected_days = 1 if duration == 1 else 3
            assert root.lead_days == len(root.timing.booked) == expected_days
        else:
            assert not children and root.action == "covered" and not root.timing.booked


def test_structured_occurrences_keep_slash_peers_and_repeated_components_under_their_real_parent(sealed):  # noqa: F811
    for prefix, shuffled, quantity in product(("A", "A/B"), (False, True), (1, 3)):
        peer = prefix + "/C"
        parts = [
            dict(PARTNO="FRAME", PART_ASSY="A", LTIME=1),
            dict(PARTNO=prefix, PART_ASSY="A", UNIT="EA", LTIME=1),
            dict(PARTNO=peer, PART_ASSY="P", UNIT="EA", LTIME=2),
            dict(PARTNO="SEAL", PART_ASSY="P", LTIME=1),
        ]
        rows = [
            ("FRAME", prefix, 1, "10", "", None, None),
            ("FRAME", peer, 1, "10", "", None, None),
            (prefix, "SEAL", 1, "20", "", None, None),
            (prefix, "SEAL", 2, "20", "", None, None),
        ]
        plan = owner(
            parts[::-1] if shuffled else parts,
            [sale(quantity=quantity, due="2027-01-18")],
            tuple(rows[::-1] if shuffled else rows),
        )
        before = plan.inventory().to_dict()
        for changed_date in (None, "2027-01-19"):
            draft = scope(
                required_on=changed_date,
                rules=tuple(PartRule(part_number=n, center="Bench", days=1) for n in ("FRAME", prefix)),
            )
            result = run_schedule(plan, sealed, ScheduleRequest(draft=draft))
            by_name = {item.part_number: item for item in result.lines}
            root, made, bought = by_name["FRAME"], by_name[prefix], by_name[peer]
            nested = [item for item in result.lines if item.part_number == "SEAL"]
            assert len(result.lines) == 5 and len({item.line_id for item in result.lines}) == 5
            assert made.parent_id == bought.parent_id == root.line_id
            assert set(root.predecessors) == {made.line_id, bought.line_id}
            assert set(made.predecessors) == {item.line_id for item in nested}
            assert all(item.parent_id == made.line_id for item in nested)
            assert sorted(int(item.gross) for item in nested) == [quantity, 2 * quantity]
            assert bought.timing.need_by == root.timing.latest_start
            assert made.timing.finite_finish < root.timing.finite_start
            assert before == plan.inventory().to_dict()
