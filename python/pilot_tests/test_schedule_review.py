"""Pure decision tests. A forecast never grants authority to issue a supplier order."""

from uuid import uuid4

import pytest

from book_builder.service.api_contract import ServiceContext
from book_builder.service.schedule import prepare_run, validate_decision
from book_builder.service.schedule_api import ScheduleCommand, ScheduleConflict
from book_builder.service.schedule_capacity import WorkCalendar
from book_builder.service.schedule_links import LinkedInputs, SalesDemand
from book_builder.service.schedule_materials import run_schedule
from book_builder.service.schedule_values import PartRule, ScheduleDraft, ScheduleRequest
from book_builder.service.source_check import UNVERIFIED, SourceCheck
from pilot_tests.test_schedule_materials import frame, owner, scope, sealed  # noqa: F401

CONTEXT = ServiceContext(instance_id=str(uuid4()), actor_sid="S-1-5-21-1-2-3-1001")
VERIFIED = SourceCheck(
    outcome="unchanged", checked_at="2027-01-04T12:00:00Z", last_success_at="2027-01-04T12:00:00Z", overdue=False
)


def command(action):
    return ScheduleCommand(
        action=action, reason="Checked", scenario_id=str(uuid4()), expected_revision="1", expected_context=CONTEXT
    )


def test_native_simulation_can_be_reviewed_but_never_firmed_or_approved_with_an_overdue_check(sealed):  # noqa: F811
    request = ScheduleRequest(draft=scope())
    plan = run_schedule(frame(), sealed, request)
    run = prepare_run("a" * 64, "1", VERIFIED, request, plan, False)
    validate_decision(command("review"), run)
    assert "captured_only" in run.firm_restrictions
    with pytest.raises(ScheduleConflict, match="schedule_not_linked"):
        validate_decision(command("firm"), run)
    for check in (
        UNVERIFIED,
        VERIFIED.model_copy(update={"overdue": True}),
        VERIFIED.model_copy(update={"outcome": "failed"}),
    ):
        with pytest.raises(ScheduleConflict, match="schedule_unverified"):
            validate_decision(command("review"), run.model_copy(update={"check": check}))
    unresolved = prepare_run("a" * 64, "1", VERIFIED, request, run_schedule(frame(None), sealed, request), False)
    with pytest.raises(ScheduleConflict, match="schedule_blocked"):
        validate_decision(command("review"), unresolved)


def test_firm_uses_the_actual_private_release_and_fingerprints_calendars_approved_policy_and_busy_days(sealed):  # noqa: F811
    planning = owner([dict(PARTNO="MOTOR", PART_ASSY="A", LTIME=2)], [])
    sales = (
        SalesDemand(
            line_id="released", order_number="P", quantity="1", part_number="MOTOR", unit="EA", required_on="2027-01-20"
        ),
    )
    draft = ScheduleDraft(
        demand_ids=("sales:released",),
        calendars=(WorkCalendar(name="Lathe", owner="Shop", capacity=1),),
        rules=(PartRule(part_number="MOTOR", center="Lathe"),),
    )
    request = ScheduleRequest(draft=draft, links=LinkedInputs(sales_state="available", sales=sales))

    def preview(query, policy="1"):
        return prepare_run("b" * 64, policy, VERIFIED, query, run_schedule(planning, sealed, query), False)

    run = preview(request)
    assert not run.firm_restrictions
    validate_decision(command("review"), run)
    validate_decision(command("firm"), run)
    assert run.preview_id != preview(request, "2").preview_id
    changed = preview(request.model_copy(update={"reserved": {"Lathe": ("2027-01-04",)}}))
    assert changed.preview_id != run.preview_id and changed.inputs_id != run.inputs_id
    hypothetical = draft.model_copy(update={"required_on": "2027-01-22"})
    moved = preview(request.model_copy(update={"draft": hypothetical}))
    assert "simulated_commitment" in moved.firm_restrictions
    with pytest.raises(ScheduleConflict, match="schedule_not_linked"):
        validate_decision(command("firm"), moved)


def test_signed_in_actor_must_retain_access_to_receive_a_scoped_preview(sealed, monkeypatch):  # noqa: F811
    import json
    from contextlib import nullcontext
    from types import SimpleNamespace
    from uuid import UUID

    from book_builder.service.admission import CONTRACT, ServiceRequest
    from book_builder.service.schedule import execute_schedule
    from book_builder.service.store import Forbidden
    from pilot_tests.test_schedule_links import ACTOR, Directory

    class Access:
        directory = Directory("planning")
        read_count = 0

        def transaction(self, *, write=False):
            assert not write
            return nullcontext(self.directory)

        def state(self, _connection, *, lock):
            assert not lock
            self.read_count += 1
            return dict(
                active_generation="b" * 64,
                policy_revision=1,
                cursor=1,
                instance_id=UUID(CONTEXT.instance_id),
                source_instance_id=UUID(CONTEXT.instance_id),
            )

    access = Access()
    revoked = False

    def selection(actor, query):
        assert actor == ACTOR
        plan = run_schedule(frame(), sealed, query)
        if revoked:
            access.directory.allowed.clear()
        return dict(
            generation_id="b" * 64,
            policy_revision="1",
            freshness={"offline": False},
            result=plan.model_dump(mode="json"),
        )

    monkeypatch.setattr("book_builder.service.schedule.planning_as_of_date", lambda: "2027-01-04")
    data = dict(
        expected_context=CONTEXT.model_dump(),
        generation_id="b" * 64,
        policy_revision="1",
        draft={"demand_ids": ["demand:100:FRAME:1"]},
    )
    request = ServiceRequest(
        "POST", "/schedule/preview", json.dumps(data).encode(), "application/json", CONTRACT, "", ""
    )

    def preview():
        return execute_schedule(access, SimpleNamespace(schedule=selection), None, ACTOR, CONTEXT, request)

    status, reply = preview()
    assert status == 200 and reply["run"]["check"]["outcome"] == "unverified"
    assert reply["run"]["projection"]["lines"][0]["shortage"] == "3"
    revoked = True
    with pytest.raises(Forbidden):
        preview()
    assert access.read_count == 4
