"""Examples from the manufacturing workflow, with Monday 4 January 2027 as day one."""

from itertools import permutations

from book_builder.service.schedule_capacity import Operation, WorkCalendar, compare_capacity


def test_parallel_branches_share_only_the_finite_machine_and_delay_final_assembly():
    routes = (
        Operation("frame", "make", 2, "Assembly", ("cut", "weld"), due="2027-01-12"),
        Operation("cut", "make", 3, "Shop"),
        Operation("weld", "make", 5, "Shop"),
    )
    shop = WorkCalendar(name="Shop", owner="Fabrication", capacity=1)
    assembly = WorkCalendar(name="Assembly", owner="Floor", capacity=1)
    result = compare_capacity("2027-01-04", routes, (shop, assembly))
    frame = result["frame"]
    assert frame.latest_start == "2027-01-11"
    assert frame.forward_finish == "2027-01-12"  # 5 parallel workdays and 2 final workdays
    assert frame.finite_finish == "2027-01-15"  # 8 sequential workdays and 2 final workdays
    assert result["weld"].latest_start == "2027-01-04"
    assert result["cut"].latest_start == "2027-01-06"
    assert result["weld"].finite_finish < result["cut"].finite_start
    assert result["cut"].capacity_wait == 5
    assert result["cut"].conflicts == ("weld",)
    assert frame.limiting == "cut"
    assert frame.days_late == 3
    parallel = compare_capacity("2027-01-04", routes, (shop.model_copy(update={"capacity": 2}), assembly))
    assert parallel["frame"].finite_finish == "2027-01-12"
    assert parallel["cut"].capacity_wait == 0


def test_material_usable_on_receipt_and_before_a_later_start_does_not_reserve_capacity_twice():
    work = WorkCalendar(name="Shop", owner="Floor", capacity=1, closed=("2027-01-08",))
    routes = (
        Operation("stock", "covered", 0, receipts=("2027-01-04",)),
        Operation("supply", "buy", 2, receipts=("2027-01-07",)),
        Operation("build", "make", 2, "Shop", ("stock", "supply"), "2027-01-08"),
    )
    dates = compare_capacity("2027-01-05", routes, (work,))
    assert dates["stock"].finite_finish == "2027-01-05"
    assert dates["supply"].latest_start == "2027-01-04"
    assert dates["build"].finite_start == "2027-01-07"
    assert dates["build"].finite_finish == "2027-01-11"
    assert dates["build"].calendar_wait == 3
    assert dates["build"].booked == ("2027-01-07", "2027-01-11")


def test_unknown_material_propagates_and_missing_capacity_does_not_invent_a_finite_date():
    routes = (
        Operation("receipt", "covered", 0, receipts=(None,)),
        Operation("available", "make", 1),
        Operation("build", "make", 2, "Line", ("receipt",)),
    )
    dates = compare_capacity("2027-01-04", routes, (WorkCalendar(name="Line", owner="Floor", capacity=1),))
    assert dates["build"].latest_start is None
    assert dates["build"].limiting == "receipt"
    assert dates["build"].finite_finish is dates["build"].forward_finish is None
    assert dates["available"].forward_finish == "2027-01-04"
    assert dates["available"].finite_finish is None


def test_previously_firm_work_holds_a_center_slot_and_does_not_change_the_unlimited_projection():
    work = WorkCalendar(name="CNC", owner="Machine shop", capacity=1)
    tasks = (Operation("bracket", "make", 2, "CNC", due="2027-01-05"),)
    result = compare_capacity("2027-01-04", tasks, (work,), reserved={"CNC": ("2027-01-05",)})
    assert result["bracket"].forward_finish == "2027-01-05"
    assert result["bracket"].finite_finish == "2027-01-06"
    assert result["bracket"].conflicts == ("firm",)


def test_partial_make_and_direct_receipt_release_material_on_the_later_day_without_an_extra_shift():
    operations = (
        Operation("make-rest", "make", 1, "Shop", receipts=("2027-01-07",)),
        Operation("inspect", "make", 0, "Shop", ("make-rest",)),
        Operation("fit", "make", 1, "Shop", ("inspect",), "2027-01-07"),
    )
    result = compare_capacity("2027-01-04", operations, (WorkCalendar(name="Shop", owner="Floor", capacity=1),))
    assert result["make-rest"].booked == ("2027-01-04",)
    assert result["make-rest"].need_by == "2027-01-07"
    assert result["make-rest"].build_by == result["make-rest"].latest_start == "2027-01-06"
    assert result["make-rest"].days_late == 0
    assert result["inspect"].booked == ()
    assert result["inspect"].need_by == "2027-01-07"
    assert result["fit"].finite_start == result["fit"].forward_finish == "2027-01-07"

    delayed = compare_capacity("2027-01-07", operations, (WorkCalendar(name="Shop", owner="Floor", capacity=1),))
    assert delayed["make-rest"].days_late == 1
    assert delayed["fit"].finite_start == "2027-01-08"


def test_an_earlier_explicit_due_date_limits_both_receipts_and_builds():
    tasks = (
        Operation("sub", "make", 1, "Shop", due="2027-01-05", receipts=("2027-01-06",)),
        Operation("fit", "make", 1, "Shop", ("sub",), "2027-01-07"),
    )
    dates = compare_capacity("2027-01-04", tasks, (WorkCalendar(name="Shop", owner="Floor", capacity=1),))
    sub = dates["sub"]
    assert sub.need_by == sub.build_by == sub.latest_start == "2027-01-05"
    assert sub.days_late == 1
    assert dates["fit"].days_late == 0


def test_cycles_dangling_operations_and_repeated_calendars_cannot_be_scheduled():
    import pytest

    from book_builder.service.schedule_capacity import InvalidSchedule

    first = Operation("a", "make", 2, "CNC", ("b",))
    second = Operation("b", "make", 1, "CNC", ("a",))
    work = WorkCalendar(name="CNC", owner="Machine shop", capacity=1)
    for tasks, centers in (((first,), (work,)), ((first, second), (work,)), ((), (work, work))):
        with pytest.raises(InvalidSchedule):
            compare_capacity("2027-01-04", tasks, centers)


def test_reusing_a_center_on_distinct_days_does_not_raise_a_false_conflict():
    # Regression boundary for the retired replanner, which grouped by resource
    # alone. Consecutive dependencies cannot overlap, in any input order.
    work = WorkCalendar(name="Press", owner="Shop", capacity=1)
    operations = (
        Operation("A", "make", 1, "Press"),
        Operation("B", "make", 1, "Press", ("A",)),
        Operation("C", "make", 1, "Press", ("B",)),
        Operation("D", "make", 1, "Press", ("C",)),
    )
    days = ("2027-01-07", "2027-01-08", "2027-01-11", "2027-01-12")
    for inputs in permutations(operations):
        result = compare_capacity(days[0], inputs, (work,))
        for key, day in zip("ABCD", days, strict=True):
            slot = result[key]
            assert slot.finite_start == slot.finite_finish == day
            assert slot.booked == (day,)
            assert slot.conflicts == () and slot.capacity_wait == 0
