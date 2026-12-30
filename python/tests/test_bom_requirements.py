"""Build-scoped component cancellations in signed pc/MRP BOMs."""

from decimal import Decimal

import pytest

from pcmrp.bom_requirements import BuildRequirements, RequirementLine


def planner(source):
    return BuildRequirements(
        lambda parent: [RequirementLine(part, str(i), qty) for i, (part, qty) in enumerate(source[parent], 1)],
        source.__contains__,
    )


def run(requirements, *, stock=None, root="ROOT", quantity="1", expand_root=True):
    inventory = {part: Decimal(str(amount)) for part, amount in (stock or {}).items()}
    results = {}

    def use(part, qty, path, item, per):
        available = inventory.get(part, Decimal(0))
        used = min(qty, available)
        inventory[part] = available - used
        results[path] = (part, qty, qty - used, item, per)
        return qty - used

    order = requirements.walk(root, Decimal(quantity), use, expand_root=expand_root)
    return [results[path] for path in order], order


def totals(rows, part):
    return sum((qty for pn, qty, _, _, _ in rows if pn == part), Decimal(0))


@pytest.mark.parametrize("order", [[("STD", 1), ("OPT", 1)], [("OPT", 1), ("STD", 1)]])
@pytest.mark.parametrize("positive,negative,expected", [(4, -2, 2), (2, -2, 0), (1, -3, 0)])
def test_nested_option_cancels_only_the_matching_component_in_its_build(order, positive, negative, expected):
    graph = planner({"ROOT": order, "STD": [("LABEL", positive)], "OPT": [("KIT", 1)], "KIT": [("LABEL", negative)]})
    rows, _ = run(graph)
    assert totals(rows, "LABEL") == expected
    assert [(qty, per) for part, qty, _, _, per in rows if part == "LABEL" and per < 0] == [(0, negative)]
    assert totals(run(graph, root="STD")[0], "LABEL") == positive
    assert totals(run(graph, root="OPT")[0], "LABEL") == 0


def test_new_sourcing_reuses_only_lines_and_settles_adjustments_in_its_own_graph():
    source = {"ROOT": [("LABEL", 4), ("KIT", 1)], "KIT": [("LABEL", -2)]}
    calls = []

    def lines(number):
        calls.append(number)
        return [RequirementLine(child, str(i), qty) for i, (child, qty) in enumerate(source[number], 1)]

    make = BuildRequirements(lines, source.__contains__)
    first = run(make)
    assert totals(first[0], "LABEL") == 2
    purchase = make.fresh_walks(is_assembly={"ROOT"}.__contains__)
    assert not purchase.has_adjustments("ROOT")
    assert totals(run(purchase)[0], "LABEL") == 4
    again = purchase.fresh_walks(is_assembly=source.__contains__)
    assert run(again) == run(make) == first
    assert totals(run(purchase)[0], "LABEL") == 4
    assert calls == ["ROOT", "KIT"]


def test_stocked_parent_drives_only_its_uncovered_positive_or_negative_requirements():
    graph = planner({"ROOT": [("STD", 1), ("KIT", 3)], "STD": [("SCREW", 8)], "KIT": [("SCREW", -2)]})
    assert totals(run(graph)[0], "SCREW") == 2
    assert totals(run(graph, stock={"KIT": 2})[0], "SCREW") == 6
    assert totals(run(graph, stock={"KIT": 3})[0], "SCREW") == 8
    assert totals(run(graph, stock={"STD": 1})[0], "SCREW") == 0
    assert totals(run(graph, stock={"ROOT": 1})[0], "SCREW") == 0


def test_adjusted_assemblies_consume_stock_once_and_drive_only_effective_children():
    graph = planner(
        {
            "ROOT": [("BASE", 1), ("OPTION", 1)],
            "BASE": [("ARM", 4)],
            "OPTION": [("ARM", -2)],
            "ARM": [("LINK", Decimal("0.125"))],
        }
    )
    rows, paths = run(graph, stock={"ARM": 1}, quantity="2")
    assert totals(rows, "ARM") == 4
    assert totals(rows, "LINK") == Decimal("0.375")
    assert paths == [
        (),
        ("1:BASE",),
        ("1:BASE", "1:ARM"),
        ("1:BASE", "1:ARM", "1:LINK"),
        ("2:OPTION",),
        ("2:OPTION", "1:ARM"),
    ]


def test_corrected_assembly_disables_its_own_nested_option():
    source = {
        "ROOT": [("BASE", 1), ("OPTION", 1), ("SCREW", 10)],
        "BASE": [("ARM", 1)],
        "OPTION": [("ARM", -1)],
        "ARM": [("SCREW", -4)],
    }
    rows, _ = run(planner(source))
    assert totals(rows, "ARM") == 0
    assert totals(rows, "SCREW") == 10


def test_source_occurrence_paths_survive_duplicate_sibling_lines_and_multiple_credits():
    source = {
        "ROOT": [RequirementLine("ARM", "X", 2), RequirementLine("ARM", "X", 4), RequirementLine("KIT", "", 1, "kept")],
        "KIT": [RequirementLine("ARM", "Z", -4)],
    }
    graph = BuildRequirements(source.__getitem__, source.__contains__)
    rows, paths = run(graph)
    assert paths == [(), ("X:ARM",), ("X:ARM#2",), ("kept",), ("kept", "Z:ARM")]
    assert [qty for pn, qty, *_ in rows if pn == "ARM"] == [2, 0, 0]


def test_a_covered_or_nonmanufactured_root_never_loads_the_bom():
    def missing(_):
        raise AssertionError("covered root should not scan the BOM")

    graph = BuildRequirements(missing, lambda _: True)
    assert run(graph, stock={"ROOT": 1})[1] == [()]
    assert run(graph, expand_root=False)[1] == [()]


def test_cycles_reject_actual_expansion_but_allow_covered_loops_and_preserve_root():
    graph = planner(
        {"ROOT": [("A", 1), ("KIT", 1)], "A": [("B", 1)], "B": [("A", 1)], "KIT": [("P", -3), ("ROOT", -1)]}
    )
    with pytest.raises(ValueError, match="BOM cycle detected"):
        run(graph)
    rows, _ = run(graph, stock={"B": 1})
    assert totals(rows, "ROOT") == 1
    assert totals(rows, "B") == 1
    assert totals(rows, "P") == 0


def test_ordinary_unsigned_walk_preserves_depth_first_callback_order():
    graph = planner({"ROOT": [("A", 1), ("B", 1)], "A": [("C", 2)], "B": [("C", 3)]})
    seen = []

    def visit(part, qty, path, item, per):
        seen.append(path)
        return qty

    assert graph.walk("ROOT", Decimal(1), visit) == seen == [(), ("1:A",), ("1:A", "1:C"), ("2:B",), ("2:B", "1:C")]


def test_an_offsetting_root_component_pair_cannot_cancel_the_order_itself():
    graph = planner({"ROOT": [("BASE", 1), ("OPTION", 1)], "BASE": [("ROOT", 1)], "OPTION": [("ROOT", -1)]})
    rows, _ = run(graph)
    assert [qty for part, qty, *_ in rows if part == "ROOT"] == [1, 0, 0]


def test_completed_walk_does_not_retain_the_ledger_callback_until_garbage_collection():
    import weakref

    graph = planner({"ROOT": [("SUB", 2), ("ITEM", 1)], "SUB": [("ITEM", 1)]})

    def allocate(part, qty, path, item, per):
        return qty

    ledger_callback = weakref.ref(allocate)
    paths = graph.walk("ROOT", Decimal(1), allocate)
    assert [len(path) for path in paths] == [0, 1, 2, 1]
    del allocate
    assert ledger_callback() is None
