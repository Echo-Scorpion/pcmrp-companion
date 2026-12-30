"""Isolated optional-system adapters, no database process or mounted source."""

import sys
from contextlib import nullcontext
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Actor
from book_builder.service.schedule import _access_for, _request
from book_builder.service.schedule_capacity import InvalidSchedule
from book_builder.service.schedule_links import read_inputs
from book_builder.service.schedule_materials import run_schedule
from book_builder.service.schedule_repository import _access, _visible_grants
from book_builder.service.schedule_values import PartRule
from book_builder.service.store import Forbidden
from book_builder.service.systems import employee_systems
from pilot_tests.test_schedule_materials import frame, scope, sealed  # noqa: F401

ACTOR = Actor("S-1-5-21-1-2-3-1001", uuid4())
SALE = dict(
    line_id="release-1",
    order_number="P001",
    part_number="motor",
    quantity="2.5",
    unit="EA",
    required_on="2027-01-05",
    source_line_id=None,
)
LEAD = dict(part_number="MOTOR", kind="make", days=0, supplier_id=None)
JOB = dict(
    job_id="job-1",
    part_number="MOTOR",
    revision="A",
    quantity="1",
    required_on=None,
    released_at="2026-12-21T08:30:00Z",
    completed_at=None,
    components=[dict(line_id="one", part_number="COIL", quantity="0.75", unit="EA")],
)


class Directory:
    def __init__(self, *allowed, purchasing=True, supervised=()):
        self.allowed = set(allowed)
        self.purchasing = purchasing
        self.supervised = supervised

    def transaction(self):
        return nullcontext()

    def execute(self, statement, args=()):
        if "system_changes" in statement:

            def setting(name):
                return dict(
                    system_id=name,
                    mode="everyone" if name in self.allowed else "off",
                    members=[],
                    supervisors=[ACTOR.sid] if name in self.supervised else [],
                    revision=1,
                )

            if not args:
                return SimpleNamespace(fetchall=lambda: [setting(name) for name in self.allowed])
            row = setting(args[0])
        elif "principals" in statement:
            row = dict(role="Operator", enabled=True, purchasing=self.purchasing)
        else:
            pytest.fail("Unexpected adapter lookup")
        return SimpleNamespace(fetchone=lambda: row)


def adapter(monkeypatch, system, function, read):
    monkeypatch.setitem(sys.modules, f"book_builder.service.{system}_links", SimpleNamespace(**{function: read}))


def test_missing_or_denied_adapters_are_visible_but_never_read_out_of_scope(monkeypatch):
    adapter(monkeypatch, "sales", "sales_demand_for_system", lambda _: pytest.fail("Sales grant required"))
    adapter(monkeypatch, "dispatch", "released_jobs_for_system", lambda _: pytest.fail("Dispatch grant required"))
    monkeypatch.setitem(sys.modules, "book_builder.service.observed_lead_links", None)
    with pytest.raises(Forbidden):
        read_inputs(Directory("sales"), ACTOR)
    inputs = read_inputs(Directory("planning", "lead-times"), ACTOR)
    assert inputs.sales_state == inputs.jobs_state == "unavailable_for_employee"
    assert inputs.leads_state == "not_installed"
    assert not (inputs.sales or inputs.jobs or inputs.leads)


def test_read_links_keep_decimal_text_blank_due_dates_released_components_and_real_zero_days(monkeypatch):
    adapter(monkeypatch, "sales", "sales_demand_for_system", lambda _: [SALE])
    adapter(monkeypatch, "observed_lead", "approved_leads_for_system", lambda _: [LEAD])
    adapter(monkeypatch, "dispatch", "released_jobs_for_system", lambda _: [JOB])
    inputs = read_inputs(Directory("planning", "sales", "lead-times", "dispatch", supervised=("dispatch",)), ACTOR)
    assert inputs.sales_state == inputs.jobs_state == inputs.leads_state == "available"
    assert (inputs.sales[0].quantity, inputs.sales[0].part_number) == ("2.5", "MOTOR")
    assert inputs.jobs[0].required_on is None and inputs.jobs[0].components[0].quantity == "0.75"
    assert inputs.leads[0].days == 0


def test_repeated_source_id_is_one_demand_and_conflicting_or_malformed_values_are_unavailable(monkeypatch):
    directory = Directory("planning", "sales", "dispatch", "lead-times", purchasing=False)
    adapter(monkeypatch, "sales", "sales_demand_for_system", lambda _: [SALE, SALE])
    adapter(monkeypatch, "dispatch", "released_jobs_for_system", lambda _: [JOB | {"quantity": 2.5}])
    adapter(
        monkeypatch,
        "observed_lead",
        "approved_leads_for_system",
        lambda _: pytest.fail("Purchasing grant required before looking up observed leads"),
    )
    first = read_inputs(directory, ACTOR)
    assert len(first.sales) == 1
    assert first.jobs_state == "invalid" and not first.jobs
    assert not first.leads and first.leads_state == "unavailable_for_employee"
    adapter(monkeypatch, "sales", "sales_demand_for_system", lambda _: [SALE, SALE | {"quantity": "3"}])
    second = read_inputs(directory, ACTOR)
    assert not second.sales and second.sales_state == "invalid"
    adapter(monkeypatch, "sales", "sales_demand_for_system", lambda _: [SALE | {"required_on": "2027-02-30"}])
    assert read_inputs(directory, ACTOR).sales_state == "invalid"


def test_dispatch_feed_projects_only_the_released_job_facts(monkeypatch):
    # Shape of dispatch_links._job after a worker finishes and before approval.
    job = JOB | dict(
        job_id="WO-0123456789ABCDEF",
        version="5",
        demand_id="SO-1/1",
        sales_order="SO-1",
        unit="EA",
        effective_revision="A",
        generation_id="b" * 64,
        bom_fingerprint="a" * 64,
        policy_revision="2",
        build_on="2026-12-21",
        routing_revision="2",
        status="finished",
        approved_at=None,
        finished_at="2026-12-21T10:00:00Z",
        labor_seconds=1200,
        elapsed_seconds=5400,
        operations=[
            dict(
                operation_id=1,
                name="Assemble",
                work_center="Assembly",
                depends_on=[],
                status="finished",
                good="1",
                scrap="0",
                rework="0",
                finished_at="2026-12-21T10:00:00Z",
                labor_seconds=1200,
            )
        ],
    )
    approved = job | dict(
        job_id="WO-1123456789ABCDEF",
        status="approved",
        completed_at=job["finished_at"],
        approved_at="2026-12-22T08:30:00Z",
    )
    unversioned = job | dict(job_id="WO-2123456789ABCDEF", revision="", effective_revision="")
    adapter(monkeypatch, "dispatch", "released_jobs_for_system", lambda _: [job, approved, unversioned])
    inputs = read_inputs(Directory("planning", "dispatch"), ACTOR)
    assert inputs.jobs_state == "available"
    assert [item.model_dump(mode="json") for item in inputs.jobs] == [
        {field: row[field] for field in JOB} for row in (job, approved, unversioned | {"revision": None})
    ]
    adapter(monkeypatch, "dispatch", "released_jobs_for_system", lambda _: [job | {"components": [{}]}])
    assert read_inputs(Directory("planning", "dispatch"), ACTOR).jobs_state == "invalid"
    adapter(monkeypatch, "dispatch", "released_jobs_for_system", lambda _: [job | {"components": {}}])
    assert read_inputs(Directory("planning", "dispatch"), ACTOR).jobs_state == "invalid"


def test_make_lead_suggestions_require_dispatch_supervision_in_addition_to_purchasing(monkeypatch):
    adapter(monkeypatch, "dispatch", "released_jobs_for_system", lambda _: [])
    adapter(
        monkeypatch,
        "observed_lead",
        "approved_leads_for_system",
        lambda _: [LEAD, LEAD | {"kind": "buy", "supplier_id": "SUP-1"}],
    )
    for rights in ((), ("planning",), ("lead-times",)):
        conn = Directory("planning", "dispatch", "lead-times", supervised=rights)
        inputs = read_inputs(conn, ACTOR)
        assert inputs.leads_state == "buy_only"
        assert [row.kind for row in inputs.leads] == ["buy"]
    denied = Directory("planning", "dispatch", "lead-times", purchasing=False, supervised=("dispatch",))
    assert not read_inputs(denied, ACTOR).leads


def test_submitted_make_lead_rule_cannot_use_a_buy_observation_or_bypass_dispatch(monkeypatch, sealed):  # noqa: F811
    adapter(
        monkeypatch,
        "observed_lead",
        "approved_leads_for_system",
        lambda _: [
            LEAD | {"part_number": "FRAME"},
            LEAD | {"part_number": "FRAME", "kind": "buy", "days": 12},
        ],
    )
    adapter(monkeypatch, "dispatch", "released_jobs_for_system", lambda _: [])
    draft = scope(calendars=(), rules=(PartRule(part_number="FRAME", use_approved=True),))
    systems = ("planning", "dispatch", "lead-times")
    with pytest.raises(Forbidden):
        _request(Directory(*systems, purchasing=False), ACTOR, draft)
    restricted, _ = _request(Directory(*systems, supervised=("planning",)), ACTOR, draft)
    with pytest.raises(InvalidSchedule, match="selected approved lead"):
        run_schedule(frame(), sealed, restricted)
    approved, _ = _request(Directory(*systems, supervised=("dispatch",)), ACTOR, draft)
    made = run_schedule(frame(), sealed, approved).lines[0]
    assert (made.lead_source, made.lead_days) == ("approved", 0)


@pytest.mark.parametrize("kind", ["buy", "make"])
def test_saved_suggestions_need_the_same_grants_to_list_and_reopen(kind):
    line = SimpleNamespace(approved=[SimpleNamespace(kind=kind, supplier_id=None)])
    run = SimpleNamespace(
        projection=SimpleNamespace(sources=(), lines=[line]),
        draft=SimpleNamespace(deliveries=(), rules=()),
    )
    required = _access_for(run)
    for purchasing, lead_times, dispatch_supervisor in (
        (False, True, True),
        (True, False, True),
        (True, True, False),
        (True, True, True),
    ):
        enabled = ("planning", "dispatch") + (("lead-times",) if lead_times else ())
        conn = Directory(*enabled, purchasing=purchasing, supervised=("dispatch",) if dispatch_supervisor else ())
        allowed = _visible_grants(conn, ACTOR, employee_systems(conn, ACTOR, "Operator"))
        can_read = purchasing and lead_times and (kind == "buy" or dispatch_supervisor)
        assert required.issubset(allowed) == can_read
        if can_read:
            _access(conn, ACTOR, required)
        else:
            with pytest.raises(Forbidden):
                _access(conn, ACTOR, required)
        # Earlier saves recorded only "lead-times", even when they contained make evidence.
        if not (purchasing and lead_times and dispatch_supervisor):
            assert "lead-times" not in allowed
            with pytest.raises(Forbidden):
                _access(conn, ACTOR, ["lead-times"])
