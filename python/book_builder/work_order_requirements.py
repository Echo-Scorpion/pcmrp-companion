"""Capture adjusted component pulls before a Work Order is reviewed or printed."""

from decimal import Decimal

from pcmrp.bom_requirements import BuildRequirements, RequirementLine
from pcmrp.models import BomNode, bom_path_segments, flatten_bom_nodes


def _manual_unit_requirements(root: BomNode):
    """Calculate the physical BOM for one manually requested unit, without allocating stock."""
    if not any(node.qty_per < 0 for node in flatten_bom_nodes(root.children)):
        return
    parts = {}
    nodes = {}
    lines = {}

    def index(parent, path):
        parts[parent.part_number] = parent
        segments = bom_path_segments((child.item_number, child.part_number) for child in parent.children)
        occurrences = []
        for child, fallback in zip(parent.children, segments, strict=True):
            segment = child.planning_path_segment or fallback
            child_path = (*path, segment)
            nodes[child_path] = child
            occurrences.append(RequirementLine(child.part_number, child.item_number, child.qty_per, segment))
            index(child, child_path)
        lines[parent.part_number] = occurrences

    index(root, ())
    requirements = {}

    def visit(_part, quantity, path, _item, _source_qty):
        requirements[path] = quantity
        return quantity

    BuildRequirements(lines.__getitem__, lambda part: parts[part].is_made).walk(root.part_number, Decimal(1), visit)
    for path, child in nodes.items():
        yield path, child, requirements.get(path, Decimal(0))


def _retain_total(child: BomNode, quantity: Decimal, total: Decimal):
    child.work_order_total = total if total != Decimal(str(child.qty_per)) * quantity else None


def capture_manual_requirements(root: BomNode, quantity: int):
    """The preview needs unit requirements; the retained packet also needs its printed totals."""
    amount = Decimal(quantity)
    for path, child, required in _manual_unit_requirements(root):
        child.qty_required = float(required)
        if len(path) == 1:
            _retain_total(child, amount, required * amount)


def capture_book_component_totals(assembly: BomNode):
    """Keep the occurrence's build allocation, including credits from other branches of the Book."""
    if assembly.net_needed > 0:
        amount = Decimal(str(assembly.net_needed))
        for child in assembly.children:
            _retain_total(child, amount, Decimal(str(child.qty_required)))
    else:
        # Stock normally suppresses these children. A forced Work Order is a
        # separate request to make the displayed assembly at its printed quantity.
        amount = Decimal(str(assembly.qty_required))
        for path, child, required in _manual_unit_requirements(assembly):
            if len(path) == 1:
                _retain_total(child, amount, required * amount)
