"""Canonical Book planning shared by the desktop and service capture owners."""

from decimal import Decimal
from typing import Any

from pcmrp.models import BomNode, bom_path_segments


def _apply_canonical_book_nodes(
    tree: list[BomNode], planned_nodes: list[dict[str, Any]], exact_shortages: dict[str, Decimal] | None = None
) -> None:
    """Overlay canonical planning outcomes onto a descriptive BOM tree in place."""
    planned_by_path = {tuple(str(segment) for segment in node.get("path", [])): node for node in planned_nodes}

    def walk(nodes: list[BomNode], parent_path: tuple[str, ...]) -> None:
        segments = bom_path_segments((node.item_number, node.part_number) for node in nodes)
        for node, segment in zip(nodes, segments, strict=True):
            path = (*parent_path, node.planning_path_segment or segment)
            planned = planned_by_path.get(path)
            if planned is None:
                # Canonical planning stops cascading demand once a parent
                # assembly is satisfied. Retain qty_per and BOM structure,
                # but do not display gross demand for unneeded manufacture.
                node.qty_required = 0.0
                node.system_demand = 0.0
                node.effective_available = 0.0
                node.net_needed = 0.0
                node.exact_net_needed = Decimal(0)
            else:
                node.qty_required = float(planned["qty_required"])
                node.system_demand = float(planned["competing_demand"])
                node.effective_available = float(planned["planning_available"])
                node.net_needed = float(planned["to_make"])
                node.exact_net_needed = (exact_shortages or {}).get(planned["demand_id"])
            walk(node.children, path)

    walk(tree, ())


def plan_book_unit_trees(
    reader, snapshot, units: list[dict], *, plan_cache=None, additional_unit=False, retained_lines=None
):
    """Use canonical allocation to annotate quantity-one descriptive Book trees."""
    from pcmrp.production_planning import plan_book

    if plan_cache is None:
        plan_cache = {}
    roots = tuple(
        str(unit.get("part_number", "")).strip().upper() for unit in units if str(unit.get("part_number", "")).strip()
    )
    if not roots:
        raise ValueError("No planning roots resolved from request")

    matched_demands = []
    if all(str(unit.get("sales_order", "")).strip() for unit in units):
        remaining_demands = sorted(
            snapshot.demands,
            key=lambda demand: (demand.need_by_date is None, demand.need_by_date or "", demand.demand_id),
        )
        for unit in units:
            sales_order = str(unit.get("sales_order", "")).strip()
            root = str(unit.get("part_number", "")).strip().upper()
            matched = next(
                (
                    demand
                    for demand in remaining_demands
                    if demand.sales_order == sales_order
                    and demand.root_part_number == root
                    and (not unit.get("planning_demand_id") or demand.demand_id == unit["planning_demand_id"])
                ),
                None,
            )
            if matched is None:
                raise ValueError(
                    f"No canonical planning demand matched Sales Order {sales_order} and Part Number {root}"
                )
            matched_demands.append(matched)
            remaining_demands.remove(matched)

    demand_ids = tuple(demand.demand_id for demand in matched_demands)
    cache_key = (snapshot.snapshot_id, roots, demand_ids, additional_unit)
    cached_plan = plan_cache.get(cache_key)
    if cached_plan is None and retained_lines is not None and not additional_unit:
        cached_plan = retained_lines(matched_demands)
    if cached_plan is None:
        planned_book = plan_book(
            snapshot,
            list(roots),
            list(demand_ids) or None,
            additional_unit=additional_unit,
        )
        cached_plan = (planned_book.to_dict(), planned_book.exact_shortages())
        if len(plan_cache) >= 32:
            plan_cache.clear()
        plan_cache[cache_key] = cached_plan
    plan, exact_shortages = cached_plan

    remaining_selections = list(plan.get("selections", []))
    unit_selections = []
    trees: list[list[BomNode]] = []
    for unit in units:
        root = str(unit.get("part_number", "")).strip().upper()
        sales_order = str(unit.get("sales_order", "")).strip()
        selection_index = next(
            (
                index
                for index, selection in enumerate(remaining_selections)
                if str(selection.get("root_part_number", "")).strip().upper() == root
                and (not sales_order or str(selection.get("sales_order", "")).strip() == sales_order)
                and (not unit.get("planning_demand_id") or selection["demand_id"] == unit["planning_demand_id"])
            ),
            None,
        )
        if selection_index is None:
            raise ValueError(f"Canonical planning did not return Part Number {root}")
        selection = remaining_selections.pop(selection_index)
        unit_selections.append(selection)

        trees.append(_annotated_tree(reader, snapshot, root, selection.get("nodes", []), exact_shortages))

    return {**plan, "selections": unit_selections}, trees


def additional_unit_tree(reader, snapshot, inventory, root):
    """Review one extra assembly against its immutable Inventory allocation."""
    nodes = inventory.additional_unit_nodes(root) if inventory.view["snapshot_id"] == snapshot.snapshot_id else None
    if nodes is None:
        _, trees = plan_book_unit_trees(reader, snapshot, [{"part_number": root}], additional_unit=True)
        return trees[0]
    exact = {node["demand_id"]: node["to_make"] for node in nodes}
    return _annotated_tree(reader, snapshot, root, nodes, exact)


def _annotated_tree(reader, snapshot, root, nodes, exact_shortages):
    from book_builder.bom_exploder import BomExploder

    tree = BomExploder(
        reader,
        snapshot.configuration,
        ref_date=snapshot.as_of_date,
        sourcing=snapshot.sourcing,
        include_reference_boms=True,
    ).explode_descriptive(root)
    _apply_canonical_book_nodes(tree, nodes, exact_shortages)
    return tree
