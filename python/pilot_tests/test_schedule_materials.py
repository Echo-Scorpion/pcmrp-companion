"""End-to-end scenario runs on an isolated, synthetic Production Planning owner."""

import sqlite3
from contextlib import nullcontext
from datetime import date
from itertools import permutations

import pytest

from book_builder.production_planning_service import ProductionPlanning
from book_builder.service.schedule_capacity import InvalidSchedule, WorkCalendar
from book_builder.service.schedule_links import ApprovedLead, Component, LinkedInputs, ReleasedJob, SalesDemand
from book_builder.service.schedule_materials import run_schedule
from book_builder.service.schedule_values import (
    PartRule,
    ScheduleDelivery,
    ScheduleDraft,
    ScheduleRequest,
    ScheduleSearch,
)
from pcmrp.planning_inputs import CompanionPlanningInputs, PlanningConfiguration
from pcmrp.production_planning import PurchaseSupplySnapshot
from pcmrp.purchase_sizing import PartOrderTerms


class Source:
    def __init__(self, parts, orders, bom):
        self.parts, self.orders, self.bom = parts, orders, bom

    def planning_read(self):
        return nullcontext()

    def cache_token(self):
        return ("disposable",)

    def get_all_parts(self):
        return self.parts

    def get_all_bom_rows(self):
        return self.bom

    def get_open_sales_orders(self):
        return self.orders

    def get_snapshot_time(self):
        return "2027-01-04T08:00:00Z"


def owner(parts, orders, bom=(), purchases=(), overrides=()):
    config = PlanningConfiguration(
        {},
        ({"name": "ASSEMBLY", "default_lead_time_days": 3}, {"name": "PURCHASED", "default_lead_time_days": 4}),
        overrides,
    )
    return ProductionPlanning(
        snapshot_reader=Source(parts, orders, bom),
        inputs=CompanionPlanningInputs(configuration=config, schedule_orders=(), purchase_orders=()),
        as_of=date(2027, 1, 4),
        source_purchase_supply=purchases,
        retain_book_lines=True,
    )


@pytest.fixture
def sealed():
    connection = sqlite3.connect(":memory:")
    PartOrderTerms.seal(
        connection,
        [
            PartOrderTerms.from_source(n, dict(UNIT="EA", POUNIT="EA"), set())
            for n in ("FRAME", "SEAL", "COVER", "MOTOR", "UTLN100")
        ],
    )
    connection.execute("PRAGMA query_only = ON")
    try:
        yield connection
    finally:
        connection.close()


def sale(order="100", part="FRAME", quantity=8, due="2027-01-06"):
    return dict(SONO=order, PARTNO=part, QTYORD=quantity, DATEREQ=due)


def frame(arrival="2027-01-08"):
    return owner(
        [
            dict(PARTNO="FRAME", PART_ASSY="A", RAW_PARTTYPE="ASSEMBLY", ONHAND=10, MINQTY=5, LTIME=7),
            dict(PARTNO="SEAL", PART_ASSY="P", RAW_PARTTYPE="PURCHASED", ONORDER=6),
        ],
        [sale()],
        (("FRAME", "SEAL", 2, "01", "", None, None),),
        (PurchaseSupplySnapshot("po:1", "SEAL", 9, 3, arrival, "PARTIAL"),),
        ({"part_number": "FRAME", "lead_days": 2},),
    )


def scope(**updates):
    return ScheduleDraft.model_validate(
        {
            "demand_ids": ("demand:100:FRAME:1",),
            "calendars": (WorkCalendar(name="Bench", owner="Floor", capacity=1),),
            "rules": (PartRule(part_number="FRAME", center="Bench"),),
        }
        | updates
    )


def test_shelf_is_reserved_once_and_late_supply_delays_the_job_without_a_second_buy(sealed):
    planning = frame()
    before = planning.inventory().to_dict()
    result = run_schedule(planning, sealed, ScheduleRequest(draft=scope()))
    root, seal = result.lines
    assert (root.part_number, root.gross, root.on_hand, root.minimum, root.shortage) == ("FRAME", "8", "10", "5", "3")
    assert (root.lead_days, root.lead_source) == (2, "override")
    assert (seal.gross, seal.shortage, seal.action) == ("6", "0", "covered")
    assert seal.parent_id == root.line_id and seal.receipts[0].allocated == "6"
    assert (seal.timing.need_by, seal.receipts[0].available_on) == ("2027-01-05", "2027-01-08")
    assert "late_receipt" in seal.issues
    assert (root.timing.latest_start, root.timing.finite_finish) == ("2027-01-05", "2027-01-11")
    assert root.timing.limiting == seal.line_id
    assert before == planning.inventory().to_dict()


@pytest.mark.parametrize(("receipt", "late"), [("2027-01-07", 0), ("2027-01-08", 1)])
def test_partial_build_and_receipt_use_their_own_deadlines(sealed, receipt, late):
    planning = owner(
        [dict(PARTNO="FRAME", PART_ASSY="A"), dict(PARTNO="SEAL", PART_ASSY="A", ONORDER=1)],
        [sale(quantity=1, due="2027-01-07")],
        (("FRAME", "SEAL", 2, "01", "", None, None),),
        (PurchaseSupplySnapshot("po:seal", "SEAL", 1, 0, receipt, "ISSUED"),),
    )
    draft = scope(rules=tuple(PartRule(part_number=part, days=1, center="Bench") for part in ("FRAME", "SEAL")))
    root, seal = run_schedule(planning, sealed, ScheduleRequest(draft=draft)).lines
    assert (seal.action, seal.shortage, seal.receipts[0].allocated) == ("make", "1", "1")
    assert seal.timing.booked == ("2027-01-04",)
    assert seal.timing.build_by == "2027-01-06"
    assert seal.timing.need_by == "2027-01-07"
    assert root.timing.finite_start == seal.timing.finite_finish == receipt
    assert root.timing.days_late == seal.timing.days_late == late
    assert ("late_receipt" in seal.issues) == ("late" in seal.issues) == bool(late)


@pytest.mark.parametrize("proposed", [None, "2027-01-13"])
def test_slash_in_a_peer_part_number_never_becomes_a_nested_occurrence(sealed, proposed):
    planning = owner(
        [
            dict(PARTNO="FRAME", PART_ASSY="A"),
            dict(PARTNO="A", PART_ASSY="A", UNIT="EA"),
            dict(PARTNO="A/B", PART_ASSY="P", UNIT="EA"),
            dict(PARTNO="SEAL/2", PART_ASSY="P", UNIT="EA", ONHAND=1),
        ],
        [sale(quantity=2, due="2027-01-12")],
        (
            ("FRAME", "A", 1, "10", "", None, None),
            ("FRAME", "A/B", 1, "10", "", None, None),
            ("A", "SEAL/2", 1, "20", "", None, None),
        ),
    )
    before = planning.inventory().to_dict()
    draft = scope(
        required_on=proposed,
        rules=(
            PartRule(part_number="FRAME", days=1, center="Bench"),
            PartRule(part_number="A", days=1, center="Bench"),
            PartRule(part_number="A/B", days=4),
            PartRule(part_number="SEAL/2", days=0),
        ),
    )
    result = run_schedule(planning, sealed, ScheduleRequest(draft=draft))
    lines = {line.part_number: line for line in result.lines}
    root, made, bought, nested = (lines[part] for part in ("FRAME", "A", "A/B", "SEAL/2"))
    assert bought.parent_id == made.parent_id == root.line_id
    assert set(root.predecessors) == {made.line_id, bought.line_id}
    assert made.predecessors == (nested.line_id,) and nested.parent_id == made.line_id
    assert made.timing.finite_finish == "2027-01-04"
    assert root.timing.finite_start == bought.timing.finite_finish == "2027-01-08"
    assert bought.timing.need_by == root.timing.latest_start
    assert before == planning.inventory().to_dict()
    assert "parent_id" not in before["parts"]["A/B"]["evidence"]["demands"][0]


def test_target_deficit_and_unreleased_serial_are_distinct_from_open_sales(sealed):
    planning = owner(
        [
            dict(PARTNO="FRAME", PART_ASSY="P", MINQTY=10, MAXQTY=30, ONHAND=24),
            dict(PARTNO="MOTOR", PART_ASSY="P", ONHAND=-2),
            dict(PARTNO="UTLN100", PART_ASSY="P"),
        ],
        [sale(quantity=16), sale("101", "UTLN100", 1, None)],
        (("UTLN100", "MOTOR", 2, "01", "", None, None),),
    )
    options = run_schedule(planning, sealed, ScheduleRequest())
    assert options.total == 4
    assert {row.kind for row in options.sources} == {"order", "target", "deficit"}
    target = run_schedule(planning, sealed, ScheduleRequest(find=ScheduleSearch(kind="target", search="fram")))
    assert [(s.part_number, s.quantity) for s in target.sources] == [("FRAME", "10")]
    serial = next(s for s in options.sources if s.part_number == "UTLN100")
    assert serial.required_on is None and serial.issue == "backlog_aerial"
    choices = ScheduleDraft(demand_ids=tuple(s.demand_id for s in options.sources))
    result = run_schedule(planning, sealed, ScheduleRequest(draft=choices))
    assert sum(int(line.shortage) for line in result.lines if line.part_number == "FRAME") == 2
    motor = next(line for line in result.lines if line.part_number == "MOTOR")
    assert motor.deficit == motor.shortage == "2"
    assert "backlog_aerial" in result.blockers and "missing_date" in result.blockers
    assert len(result.lines) == 4


def test_pilot_lines_keep_exact_open_releases_and_never_count_a_native_copy_twice(sealed):
    planning = owner([dict(PARTNO="SEAL", PART_ASSY="P", ONHAND=10)], [sale(part="SEAL", quantity=8)])

    def linked(line, quantity, order="PILOT", source=None, unit="EA"):
        return SalesDemand(
            line_id=line,
            part_number="SEAL",
            order_number=order,
            source_line_id=source,
            quantity=quantity,
            required_on="2027-01-07",
            unit=unit,
        )

    links = LinkedInputs(
        sales_state="available",
        sales=(
            linked("mirror", "8", source="demand:100:SEAL:1"),
            linked("ambiguous", "8", order="100"),
            linked("one", "30"),
            linked("two", "20.5"),
        ),
    )
    options = run_schedule(planning, sealed, ScheduleRequest(links=links))
    assert [(s.reference, s.quantity) for s in options.sources] == [("100", "8"), ("PILOT", "30"), ("PILOT", "20.5")]
    assert any("linked" in reason for reason in options.warnings)
    result = run_schedule(
        planning, sealed, ScheduleRequest(draft=ScheduleDraft(demand_ids=("sales:one", "sales:two")), links=links)
    )
    assert [line.shortage for line in result.lines] == ["28", "20.5"]
    assert result.lines[0].total_shortage == "48.5"
    assert planning.inventory().part("SEAL")["to_make"] == 0
    with pytest.raises(InvalidSchedule):
        run_schedule(planning, sealed, ScheduleRequest(draft=ScheduleDraft(demand_ids=("sales:mirror",)), links=links))
    wrong = LinkedInputs(sales_state="available", sales=(linked("one", "1", unit="BX"),))
    unmatched = run_schedule(planning, sealed, ScheduleRequest(links=wrong))
    assert next(s for s in unmatched.sources if s.kind == "sales").issue == "unit_mismatch"


def test_configured_precedence_approved_zero_and_manual_override_are_visible_separate_lead_choices(sealed):
    planning = owner(
        [
            dict(PARTNO="FRAME", PART_ASSY="A", RAW_PARTTYPE="ASSEMBLY", LTIME=6.25),
            dict(PARTNO="SEAL", PART_ASSY="P", RAW_PARTTYPE="PURCHASED"),
            dict(PARTNO="COVER", PART_ASSY="P", RAW_PARTTYPE="PURCHASED", LTIME=2),
        ],
        [sale(quantity=1, due="2027-02-01")],
        (("FRAME", "SEAL", 1, "1", "", None, None), ("FRAME", "COVER", 2, "2", "", None, None)),
    )
    links = LinkedInputs(
        purchasing=True,
        leads_state="available",
        leads=(
            ApprovedLead(part_number="SEAL", kind="buy", days=0, supplier_id=None),
            ApprovedLead(part_number="SEAL", kind="make", days=10, supplier_id=None),
            ApprovedLead(part_number="SEAL", kind="buy", days=7, supplier_id="vendor"),
        ),
    )
    base = run_schedule(planning, sealed, ScheduleRequest(draft=scope(), links=links))
    root, seal, cover = base.lines
    assert (root.lead_source, root.configured_days, root.lead_days) == ("pcmrp", "6.25", 7)
    assert (seal.lead_source, seal.lead_days, cover.lead_days) == ("type_default", 4, 2)
    assert [lead.days for lead in seal.approved] == [0, 7]
    assert seal.timing.latest_start == "2027-01-18"
    changed = scope(
        rules=(PartRule(part_number="FRAME", center="Bench", days=1), PartRule(part_number="SEAL", use_approved=True))
    )
    updated = run_schedule(planning, sealed, ScheduleRequest(draft=changed, links=links))
    assert updated.lines[0].lead_source == "scenario"
    assert (updated.lines[1].lead_source, updated.lines[1].lead_days) == ("approved", 0)
    assert updated.lines[1].configured_days == "4"
    assert updated.lines[1].timing.latest_start == "2027-02-01"
    assert planning.resolved_parts()["FRAME"]["lead_days"] == 6.25
    with pytest.raises(InvalidSchedule):
        run_schedule(planning, sealed, ScheduleRequest(draft=changed))


@pytest.mark.parametrize(("arrival", "issue"), [(None, "missing_receipt"), ("2027-01-01", "overdue_receipt")])
def test_undated_and_overdue_receipts_cover_quantity_but_block_a_feasible_date(sealed, arrival, issue):
    result = run_schedule(frame(arrival), sealed, ScheduleRequest(draft=scope()))
    assert result.lines[1].shortage == "0"
    assert issue in result.blockers
    assert result.lines[0].timing.finite_finish is None and result.lines[0].timing.forward_finish is None


def test_unknown_component_held_supply_and_reconciliation_are_exposed_instead_of_promising_a_date(sealed):
    planning = owner(
        [dict(PARTNO="FRAME", PART_ASSY="A"), dict(PARTNO="MOTOR", PART_ASSY="P", ONORDER=12)],
        [sale(quantity=1)],
        (("FRAME", "MOTOR", 2, "1", "", None, None), ("FRAME", "NO-PART", 1, "2", "", None, None)),
        (PurchaseSupplySnapshot("po:held", "MOTOR", 3, 0, "2027-01-06", "ISSUED", held=True),),
    )
    result = run_schedule(planning, sealed, ScheduleRequest(draft=scope()))
    assert {"missing_component", "purchase_supply_reconciliation", "purchase_supply_hold"} <= set(result.blockers)
    assert result.lines[0].missing_components == ("NO-PART",)
    assert result.lines[0].timing.finite_finish is None
    assert result.lines[1].receipts[0].allocated == "0" and result.lines[1].shortage == "2"


@pytest.mark.parametrize("keep_balance", [True, False])
def test_move_four_of_eight_and_compare_the_other_build_while_preserving_the_baseline(sealed, keep_balance):
    planning = owner(
        [dict(PARTNO="SEAL", PART_ASSY="P", ONORDER=8)],
        [sale("A", "SEAL", 4, "2027-01-05"), sale("B", "SEAL", 4, "2027-01-08")],
        purchases=(PurchaseSupplySnapshot("po:12", "SEAL", 10, 2, "2027-01-08", "PARTIAL"),),
    )
    before = planning.inventory().to_dict()
    move = ScheduleDelivery(supply_id="po:12", quantity="4", available_on="2027-01-05", keep_balance=keep_balance)
    draft = ScheduleDraft(demand_ids=("demand:A:SEAL:1",), deliveries=(move,))
    with pytest.raises(InvalidSchedule):
        run_schedule(planning, sealed, ScheduleRequest(draft=draft))
    run = run_schedule(planning, sealed, ScheduleRequest(draft=draft, links=LinkedInputs(purchasing=True)))
    assert run.lines[0].shortage == "0" and run.lines[0].timing.finite_finish == "2027-01-05"
    changes = {change.demand_id: change for change in run.impacts}
    assert changes["demand:A:SEAL:1"].prior_receipt == "2027-01-08"
    assert changes["demand:A:SEAL:1"].next_receipt == "2027-01-05"
    if keep_balance:
        assert "demand:B:SEAL:1" not in changes
    else:
        assert changes["demand:B:SEAL:1"].after == "4"
        assert changes["demand:B:SEAL:1"].next_supply == "0"
    assert planning.inventory().to_dict() == before
    assert planning.capture().purchase_supply[0].outstanding_quantity == 8


def test_moving_a_pegged_line_keeps_its_peg_and_rejects_overdraw_or_a_foreign_line(sealed):
    planning = owner(
        [dict(PARTNO="SEAL", PART_ASSY="P", ONORDER=8)],
        [sale("A", "SEAL", 4, "2027-01-05"), sale("B", "SEAL", 4, "2027-01-08")],
        purchases=(
            PurchaseSupplySnapshot("po:12", "SEAL", 10, 2, "2027-01-08", "PARTIAL", peg_demand_id="demand:B:SEAL:1"),
        ),
    )

    def run(supply_id, quantity):
        move = ScheduleDelivery(supply_id=supply_id, quantity=quantity, available_on="2027-01-05")
        draft = ScheduleDraft(demand_ids=("demand:A:SEAL:1", "demand:B:SEAL:1"), deliveries=(move,))
        return run_schedule(planning, sealed, ScheduleRequest(draft=draft, links=LinkedInputs(purchasing=True)))

    result = run("po:12", "4")
    assert [line.shortage for line in result.lines] == ["4", "0"]
    assert all(r.pegged_to == "demand:B:SEAL:1" for r in result.lines[1].receipts)
    for supply_id, quantity in (("po:12", "8.1"), ("po:other", "2")):
        with pytest.raises(InvalidSchedule):
            run(supply_id, quantity)


def test_moving_a_need_date_reallocates_once_and_a_safety_stock_edit_is_isolated(sealed):
    planning = owner(
        [dict(PARTNO="SEAL", PART_ASSY="P", ONHAND=5, MINQTY=1)],
        [sale("A", "SEAL", 4, "2027-01-05"), sale("B", "SEAL", 4, "2027-01-08")],
    )
    draft = ScheduleDraft(
        demand_ids=("demand:B:SEAL:1",), required_on="2027-01-04", rules=(PartRule(part_number="SEAL", minimum="2.5"),)
    )
    result = run_schedule(planning, sealed, ScheduleRequest(draft=draft))
    assert result.lines[0].shortage == "1.5" and result.lines[0].allocated_stock == "2.5"
    assert result.sources[0].required_on == "2027-01-08"
    assert result.lines[0].timing.need_by == "2027-01-04"
    assert next(i for i in result.impacts if i.demand_id == "demand:A:SEAL:1").after == "4"
    assert planning.inventory().part("SEAL")["stock_targets"]["minimum"] == 1


def test_released_job_uses_pinned_component_totals_without_duplicate_sales_or_completed_jobs(sealed):
    planning = owner(
        [
            dict(PARTNO="FRAME", PART_ASSY="A", RAW_PARTTYPE="ASSEMBLY", REV_LEVEL="B", ONHAND=3),
            dict(PARTNO="SEAL", PART_ASSY="P", ONHAND=1),
        ],
        [sale(quantity=4)],
        (("FRAME", "SEAL", 8, "1", "", None, None),),
    )
    job = ReleasedJob(
        job_id="WO-7",
        part_number="FRAME",
        revision="A",
        quantity="4",
        released_at="2027-01-02T08:00:00Z",
        completed_at=None,
        required_on="2027-01-14",
        components=(Component(line_id="10", part_number="SEAL", quantity="2.5", unit="EA"),),
    )
    completed = job.model_copy(update={"job_id": "done", "completed_at": "2027-01-03T08:00:00Z"})
    links = LinkedInputs(jobs_state="available", jobs=(job, completed))
    options = run_schedule(planning, sealed, ScheduleRequest(find=ScheduleSearch(kind="job"), links=links))
    assert [s.demand_id for s in options.sources] == ["job:WO-7"]
    result = run_schedule(planning, sealed, ScheduleRequest(draft=scope(demand_ids=("job:WO-7",)), links=links))
    assert result.sources[0].revision == "A"
    assert (result.lines[0].action, result.lines[0].gross) == ("job", "4")
    assert (result.lines[1].gross, result.lines[1].shortage) == ("2.5", "1.5")
    assert result.lines[1].total_shortage == "1.5"
    assert {"job_overlap", "revision_changed"} <= set(result.blockers)
    assert planning.inventory().part("SEAL")["to_make"] == 7
    with pytest.raises(InvalidSchedule):
        run_schedule(
            planning, sealed, ScheduleRequest(draft=scope(demand_ids=("job:WO-7", "demand:100:FRAME:1")), links=links)
        )


def test_binding_a_job_to_an_unverified_stock_unit_is_rejected(sealed):
    job = ReleasedJob(
        job_id="j",
        part_number="FRAME",
        revision="A",
        quantity="1",
        released_at="2027-01-02T08:00:00Z",
        completed_at=None,
        required_on="2027-01-14",
        components=(Component(line_id="10", part_number="SEAL", quantity="6", unit="BX"),),
    )
    inputs = LinkedInputs(jobs_state="available", jobs=(job,))
    with pytest.raises(InvalidSchedule):
        run_schedule(frame(), sealed, ScheduleRequest(draft=scope(demand_ids=("job:j",)), links=inputs))


def test_retain_purchase_locks_on_both_pieces_and_show_anonymous_bookings_for_used_centers(sealed):
    from book_builder.service.schedule_sources import ScheduleCatalog

    planning = frame()
    move = ScheduleDelivery(supply_id="po:1", quantity="4", available_on="2027-01-05")
    request = ScheduleRequest(
        draft=scope(deliveries=(move,)),
        reserved={"Bench": ("2027-01-08",), "Other": ("2027-01-09",)},
        links=LinkedInputs(purchasing=True),
    )
    catalog = ScheduleCatalog(planning, date_locks=frozenset({"po:1"}))
    run = run_schedule(planning, sealed, request, catalog=catalog)
    assert run.reserved == {"Bench": ("2027-01-08",)}
    assert run.lines[0].timing.conflicts == ("firm",)
    assert [r.date_locked for r in run.lines[1].receipts] == [True, True]
    assert "purchase_date_lock" in run.blockers
    assert planning.capture().purchase_supply[0].outstanding_quantity == 6


def test_unrepresentable_projections_stop_at_the_worker_and_leave_the_last_plan_reusable(sealed):
    """Move a need or start past a real calendar edge without changing a previous projection."""
    from book_builder.service.schedule_materials import ScheduleCatalog, schedule_page

    def verify(status, days):
        planning = owner(
            [dict(PARTNO="FRAME", PART_ASSY=status, ONHAND=0)],
            [sale(quantity=1)],
        )
        catalog = ScheduleCatalog(planning)
        before = planning.inventory().to_dict()

        def compare(**changes):
            request = ScheduleRequest(
                draft=scope(rules=(PartRule(part_number="FRAME", days=days, center="Bench"),), **changes)
            )
            return schedule_page(planning, sealed, catalog, request.model_dump(mode="json"))

        baseline = compare()
        assert baseline["lines"][0]["shortage"] == "1"
        for edge in ({"required_on": date.min.isoformat()}, {"start_on": date.max.isoformat()}):
            result = compare(**edge)
            assert result["error"] == "invalid_schedule"
            assert "lines" not in result and result["message"]
            assert compare() == baseline
            assert before == planning.inventory().to_dict()

    verify("P", 1)
    verify("A", 2)


def test_only_bom_occurrences_link_to_an_aerial_when_a_sale_also_has_a_spare(sealed):
    # The retired auto-populator attached a standalone line to the first aerial.
    # Two uses of SEAL must remain distinct regardless of sales line order.
    sales = (sale("42", "UTLN100", 1), sale("42", "UTLI200", 1), sale("42", "SEAL", 3))
    expected = {"UTLN100": "1", "UTLI200": "1", "SEAL": "3"}
    for rows in permutations(sales):
        planning = owner(
            [
                dict(PARTNO="UTLN100", PART_ASSY="A", UNIT="EA"),
                dict(PARTNO="UTLI200", PART_ASSY="A", UNIT="EA"),
                dict(PARTNO="SEAL", PART_ASSY="P", UNIT="EA"),
                dict(PARTNO="COVER", PART_ASSY="P", UNIT="EA"),
            ],
            list(rows),
            (
                ("UTLN100", "COVER", 1, "01", "", None, None),
                ("UTLI200", "SEAL", 2, "01", "", None, None),
            ),
        )
        choices = run_schedule(planning, sealed, ScheduleRequest())
        assert len(choices.sources) == 3
        assert {s.part_number: s.quantity for s in choices.sources} == expected
        request = ScheduleDraft(demand_ids=tuple(s.demand_id for s in choices.sources))
        result = run_schedule(planning, sealed, ScheduleRequest(draft=request))
        roots = {row.part_number: row for row in result.lines if row.parent_id is None}
        assert len(result.lines) == 5
        assert {part: line.gross for part, line in roots.items()} == expected
        assert {(line.parent_id, line.part_number, line.gross) for line in result.lines if line.parent_id} == {
            (roots["UTLN100"].line_id, "COVER", "1"),
            (roots["UTLI200"].line_id, "SEAL", "2"),
        }
