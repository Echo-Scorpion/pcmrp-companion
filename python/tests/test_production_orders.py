"""Exercise the real make-requirement collector; never copy production math."""

from book_builder.production_documents import ProductionDocuments
from pcmrp.models import BomNode, TicketType


def _make_node(
    part_number: str,
    ticket_type: TicketType,
    qty_required: float,
    on_hand: float,
    net_needed: float,
    part_assy: str = "A",
    children: list[BomNode] | None = None,
) -> BomNode:
    """Helper to create a BomNode with sensible defaults for testing."""
    return BomNode(
        part_number=part_number,
        description=f"Test {part_number}",
        model_no="",
        rev_level="",
        level=1,
        qty_per=qty_required,
        qty_required=qty_required,
        on_hand=on_hand,
        effective_available=on_hand,
        part_assy=part_assy,
        locate="",
        uom="EA",
        item_number="",
        refdesmemo="",
        net_needed=net_needed,
        ticket_type=ticket_type,
        children=children or [],
    )


def _requirements(nodes, **kwargs):
    return ProductionDocuments.__new__(ProductionDocuments)._collect_make_requirements(nodes, **kwargs)


def test_aggregation_sums_planned_net_instead_of_recalculating_stock():
    nodes = [
        _make_node("PART-X", TicketType.FAB, qty_required=5, on_hand=10, net_needed=3),
        _make_node("PART-X", TicketType.FAB, qty_required=5, on_hand=10, net_needed=5),
    ]
    assert _requirements(nodes) == {"PART-X": 8}


def test_zero_net_occurrence_does_not_erase_later_requirement():
    nodes = [
        _make_node("PART-Y", TicketType.WELD, qty_required=3, on_hand=20, net_needed=0),
        _make_node("PART-Y", TicketType.WELD, qty_required=4, on_hand=20, net_needed=2),
    ]
    assert _requirements(nodes) == {"PART-Y": 2}


def test_single_node_uses_planned_net_requirement():
    assert _requirements([_make_node("PART-Z", TicketType.ASSEMBLY, 10, 6, 4)]) == {"PART-Z": 4}


def test_purchased_type_is_excluded():
    assert _requirements([_make_node("BUY", TicketType.PURCHASED, 5, 0, 5)]) == {}


def test_subassembly_type_is_excluded():
    assert _requirements([_make_node("SUB", TicketType.SUB_ASSEMBLY, 2, 0, 2)]) == {}


def test_children_are_collected_recursively():
    child = _make_node("CHILD", TicketType.FAB, 3, 1, 2)
    parent = _make_node("PARENT", TicketType.ASSEMBLY, 1, 0, 1, children=[child])
    assert _requirements([parent]) == {"PARENT": 1, "CHILD": 2}


def test_nonassembly_source_part_is_excluded():
    assert _requirements([_make_node("RAW", TicketType.FAB, 10, 0, 10, part_assy="P")]) == {}


def test_three_occurrences_keep_their_combined_net():
    nodes = [_make_node("PART-M", TicketType.WELD, n + 1, 5, n) for n in (1, 2, 3)]
    assert _requirements(nodes) == {"PART-M": 6}


def test_work_order_type_filter_applies_before_aggregation():
    nodes = [_make_node("WELD", TicketType.WELD, 2, 0, 2), _make_node("FAB", TicketType.FAB, 3, 0, 3)]
    assert _requirements(nodes, work_order_types={"FAB"}) == {"FAB": 3}
