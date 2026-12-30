"""Bought reference BOMs must not contribute production demand for a shared component."""

from types import SimpleNamespace

import pytest

from book_builder.production_book_planning import plan_book_unit_trees
from pcmrp.models import DEFAULT_WORK_ORDER_TYPES, book_work_order_groups
from pcmrp.production_planning import plan_inventory
from tests.test_netting_properties import capture


@pytest.mark.parametrize("made_first", [False, True])
def test_purchased_reference_boms_leave_only_the_made_occurrence_of_a_shared_child_in_production(made_first):
    # All quantities and relationships here are synthetic. The native Part has
    # a reference BOM, as does an assembly whose source type specifies purchase.
    parts = (
        {"PARTNO": "ROOT", "PART_ASSY": "A"},
        {"PARTNO": "500165", "PART_ASSY": "P"},
        {"PARTNO": "SUPPLIED", "PART_ASSY": "A", "RAW_PARTTYPE": "PURCHASED"},
        {"PARTNO": "SHOP", "PART_ASSY": "A", "RAW_PARTTYPE": "FAB"},
        {"PARTNO": "PIN", "PART_ASSY": "A", "RAW_PARTTYPE": "FAB"},
    )
    branches = (("500165", 2, 7), ("SUPPLIED", 3, 5), ("SHOP", 4, 3))
    if made_first:
        branches = branches[::-1]
    lines = []
    for item, (parent, units, pins) in enumerate(branches, start=1):
        lines.append(("ROOT", parent, units, str(item), "", "", ""))
        lines.append((parent, "PIN", pins, "1", "", "", ""))
    basis = capture(parts, tuple(lines), ({"SONO": "S", "PARTNO": "ROOT", "QTYORD": 1},))
    retained = [
        (line.parent_part_number, line.quantity_per) for line in basis.bom_lines if line.component_part_number == "PIN"
    ]
    assert sorted(retained) == [("500165", 7), ("SHOP", 3), ("SUPPLIED", 5)]
    inventory = plan_inventory(basis)
    assert inventory.part("500165")["order_demand"] == 2
    assert inventory.part("SUPPLIED")["order_demand"] == 3
    assert inventory.part("PIN")["order_demand"] == 12

    # Present the same source rows to the Book's descriptive reader.
    def components(number, _ref_date=None):
        return [
            {"PARTNO": child, "QTYPER": per, "ITEMNO": item}
            for parent, child, per, item, *_ in lines
            if parent == number
        ]

    reader = SimpleNamespace(get_part=basis.part_records.get, get_bom_components=components)
    report, (tree,) = plan_book_unit_trees(reader, basis, [{"part_number": "ROOT", "sales_order": "S"}])
    assert [node.part_number for node in tree] == [parent for parent, _, _ in branches]
    by_number = {node.part_number: node for node in tree}
    bought = by_number["500165"]
    assert (bought.qty_required, bought.children) == (2, [])
    assert by_number["SUPPLIED"].qty_required == 3
    (reference,) = by_number["SUPPLIED"].children
    (made,) = by_number["SHOP"].children
    assert (reference.part_number, reference.qty_per, reference.qty_required, reference.net_needed) == ("PIN", 5, 0, 0)
    assert (made.part_number, made.qty_per, made.qty_required, made.net_needed) == ("PIN", 3, 12, 12)

    nodes = report["selections"][0]["nodes"]
    paths = [row["path"] for row in nodes if row["part_number"] == "PIN"]
    assert paths == [[f"{1 if made_first else 3}:SHOP", "1:PIN"]]
    items = {row["part_number"]: (row["qty_required"], row["net_needed"]) for row in report["items"]}
    assert "500165" not in items
    assert items["SUPPLIED"] == (3, 0)
    assert items["PIN"] == (12, 12)
    groups = book_work_order_groups(tree, DEFAULT_WORK_ORDER_TYPES)
    assert [node for _, group in groups for node in group] == [by_number["SHOP"], made]
