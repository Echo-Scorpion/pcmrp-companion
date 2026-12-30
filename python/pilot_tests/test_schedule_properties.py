"""Bounded checks on the production scheduler. No network, employee or database service."""

from collections import Counter
from datetime import date, timedelta
from itertools import permutations, product

import pytest

from book_builder.service.schedule_capacity import InvalidSchedule, Operation, WorkCalendar, compare_capacity

MONDAY = date(2028, 2, 28)


def day(offset):
    return (MONDAY + timedelta(days=offset)).isoformat()


def test_known_release_precedes_unknown_even_on_the_last_valid_date():
    shop = WorkCalendar(name="Press", owner="Production", capacity=1)
    for due in ("2029-01-02", "9999-12-31"):
        for known, undated in (("A", "B"), ("B", "A")):
            work = (
                Operation(known, "make", 1, "Press", due=due),
                Operation(undated, "make", 1, "Press"),
            )
            for order in permutations(work):
                result = compare_capacity("2027-01-04", order, (shop,))
                assert result[known].latest_start == due
                assert result[undated].latest_start is None
                assert result[known].finite_start == "2027-01-04"
                assert result[undated].finite_start == "2027-01-05"


def test_calendar_rank_oracle_includes_every_nonempty_workweek_and_reservation_multiplicity():
    # Select the Nth open date in a finite window. Every nonempty mask
    # yields at least eleven usable days after removing the two closures.
    dates = [day(i) for i in range(-70, 70)]
    for mask in range(1, 128):
        weekdays = tuple(i + 1 for i in range(7) if mask & (1 << i))
        center = WorkCalendar(name="Mill", owner="Team", capacity=2, weekdays=weekdays, closed=(day(-1), day(1)))
        working = [d for d in dates if date.fromisoformat(d).isoweekday() in weekdays and d not in center.closed]
        ahead = [d for d in working if d >= day(0)]
        past = [d for d in working if d <= day(6)]
        # One firm booking leaves a slot, two use both. An overbooked
        # historical date remains unavailable even with a smaller new plan.
        firm = (ahead[0], ahead[1], ahead[1], ahead[2], ahead[2], ahead[2])
        available = [d for d in ahead if firm.count(d) < center.capacity]
        for length in (1, 2, 4):
            task = Operation("cut", "make", length, "Mill", due=day(6))
            dates_for_cut = compare_capacity(day(0), (task,), (center,), reserved={"Mill": firm})["cut"]
            assert dates_for_cut.latest_start == past[-length]
            assert dates_for_cut.forward_finish == ahead[length - 1]
            assert dates_for_cut.booked == tuple(available[:length])
            assert dates_for_cut.finite_start == available[0]
            assert dates_for_cut.finite_finish == available[length - 1]
            assert dates_for_cut.capacity_wait == (2 if length > 1 else 0)
            assert dates_for_cut.conflicts == (("firm",) if length > 1 else ())
            span = (date.fromisoformat(available[length - 1]) - MONDAY).days + 1
            assert span == length + dates_for_cut.capacity_wait + dates_for_cut.calendar_wait


def test_three_operation_graph_feasibility_matches_all_topological_orders():
    # Unlike production's topological sorter, the oracle tries all six
    # possible finish orders, including graphs with loops and disconnected jobs.
    jobs = ("cut", "coat", "ship")
    pairs = tuple(product(jobs, repeat=2))
    center = WorkCalendar(name="Bay", owner="Shop", capacity=2, weekdays=tuple(range(1, 8)))
    for bits in range(1 << len(pairs)):
        links = [edge for i, edge in enumerate(pairs) if bits & (1 << i)]
        feasible = any(all(order.index(a) < order.index(b) for a, b in links) for order in permutations(jobs))
        operations = tuple(
            Operation(k, "job", 1, "Bay", tuple(a for a, b in links if b == k), due=day(5)) for k in jobs
        )
        if not feasible:
            with pytest.raises(InvalidSchedule, match="cycle"):
                compare_capacity(day(0), operations, (center,))
            continue
        result = compare_capacity(day(0), operations, (center,), reserved={"Bay": (day(0),)})
        used = Counter([day(0)])
        for key in jobs:
            assert len(result[key].booked) == 1
            used.update(result[key].booked)
        assert max(used.values()) <= center.capacity
        for a, b in links:
            assert result[a].finite_finish < result[b].finite_start
            assert result[a].latest_start < result[b].latest_start
        # Changing input enumeration must not change priority ties or booking evidence.
        assert result == compare_capacity(day(0), operations[::-1], (center,), reserved={"Bay": (day(0),)})


def test_mixed_supply_deadlines_match_calendar_join_at_every_make_and_receipt_boundary():
    center = WorkCalendar(name="Bench", owner="Floor", capacity=1, weekdays=tuple(range(1, 8)))
    for make_days, receipt_offset, due_offset in product(range(4), (None, 0, 1, 2, 3, 4), range(5)):
        receipt = day(receipt_offset) if receipt_offset is not None else None
        operations = (
            Operation("balance", "make", make_days, "Bench", receipts=(receipt,)),
            Operation("fit", "job", 1, "Bench", ("balance",), day(due_offset)),
        )
        dates = compare_capacity(day(0), operations, (center,))
        source, fit = dates["balance"], dates["fit"]
        assert source.need_by == day(due_offset)
        assert source.build_by == (day(due_offset - 1) if make_days else None)
        assert source.latest_start == day(due_offset - make_days)
        assert source.booked == tuple(day(i) for i in range(make_days))
        if receipt is None:
            assert source.finite_finish is source.days_late is None
            assert fit.finite_finish is fit.forward_finish is None
            assert fit.limiting == "balance" and not fit.booked
        else:
            # Direct receipts are available at opening. A job occupies its last day.
            ready = max(make_days, receipt_offset)
            assert fit.finite_start == fit.forward_start == day(ready)
            assert fit.days_late == source.days_late == max(0, ready - due_offset)


def test_calendar_translates_by_whole_weeks_across_years_and_isolates_unrelated_work():
    def plan(shift, extra):
        work = WorkCalendar(name="Line", capacity=1, owner="A", closed=(day(shift + 3),))
        second = WorkCalendar(name="Other", capacity=1, owner="B")
        tasks = [
            Operation("bar", "buy", 1, receipts=(day(shift + 2),)),
            Operation("cut", "make", 3, "Line", ("bar",), due=day(shift + 8)),
            Operation("weld", "make", 2, "Line", due=day(shift + 4)),
            Operation("ship", "job", 1, "Line", ("cut", "weld"), day(shift + 9)),
        ]
        if extra:
            tasks.append(Operation("independent", "job", 7, "Other", due=day(shift)))
        return compare_capacity(day(shift), tasks, (work, second), reserved={"Line": (day(shift),)})

    base = plan(0, False)
    for weeks in (-60, -9, 0, 1, 44, 105):
        shifted = plan(7 * weeks, True)
        for key, previous in base.items():

            def move(value, weeks=weeks):
                return (date.fromisoformat(value) + timedelta(weeks=weeks)).isoformat() if value else None

            expected = previous.model_dump()
            for name in (
                "need_by",
                "build_by",
                "latest_start",
                "forward_start",
                "forward_finish",
                "finite_start",
                "finite_finish",
            ):
                expected[name] = move(expected[name])
            expected["booked"] = tuple(map(move, previous.booked))
            assert shifted[key].model_dump() == expected
