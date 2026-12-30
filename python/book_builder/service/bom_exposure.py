"""Recompute material exposure on the sealed company plan without changing demand or supply."""

from collections import defaultdict
from decimal import Decimal

from pcmrp.production_planning import inventory_material_positions, quantity_total

from .bom_analysis import MaterialComparisonScope, _material_lines, effective, overlay_snapshot
from .bom_editor import source_structure
from .bom_workspace import reject


def scenarios(reader, as_of, overlays, numbers):
    """Every demand root and competitor participates, including stock targets and order pegs."""
    scope = MaterialComparisonScope(reader.material_snapshot(as_of))
    required = frozenset(numbers)
    baseline = scope.scoped(scope.baseline_numbers | scope.reachable(overlays, overlays) | required)
    proposed = overlay_snapshot(baseline, overlays)
    try:
        before = inventory_material_positions(baseline, demand_parts=required)
        after = inventory_material_positions(proposed, demand_parts=required) if overlays else before
    except ValueError as exc:
        if str(exc).startswith("BOM cycle detected at "):
            reject(409, "recursive_bom")
        raise
    if not required.issubset(before) or not required.issubset(after):
        reject(409, "invalid_bom_component")
    return baseline, before, proposed, after


def by_demand(position):
    totals = defaultdict(Decimal)
    for row in position["evidence"]["demands"]:
        totals[(row["planning_demand_id"], row["need_by_date"], row.get("kind", "sale"))] += Decimal(
            str(row["quantity"])
        )
    return {k: v for k, v in totals.items() if v}


def describe_demand(demands, key, quantity, number):
    reference, need, kind = key
    source = demands.get(reference)
    return dict(
        reference=reference,
        parent=source.root_part_number if source else number,
        sales_order=source.sales_order if source else "",
        quantity=float(quantity),
        need_by=need,
        kind=kind,
    )


def purchase_rows(position):
    for row in position["evidence"]["supply"]:
        if row["kind"] != "purchase_line" or not row["open_commitment"]:
            continue
        # Pegged balances stay separate even if that demand disappears from the scenario.
        # An allocation in a planning walk is not a commitment by the buyer.
        yield dict(
            supply_id=row["supply_id"],
            status=row["status"],
            open_quantity=row["quantity"],
            available_date=row["available_date"],
            peg=row["peg_demand_id"],
            remaining=row["remaining_quantity"],
            counted=bool(row["eligible"] and not row["peg_demand_id"]),
            held="purchase_supply_hold" in row["reason_codes"],
        )


def _possible(rows):
    return quantity_total(r["remaining"] for r in rows if r["counted"])


def _without_occurrences(reader, q, unit):
    omit = defaultdict(dict)
    for choice in q.omit:
        omit[choice.part_number][choice.line_id] = choice
    changed = {}
    for parent, wanted in omit.items():
        source = source_structure(reader, parent, analysis_only=True)
        if source is None:
            reject()
        keep = []
        for row in source[1]:
            selected = wanted.pop(row.line_id, None)
            if selected is None:
                keep.append(row)
                continue
            if (
                row.part_number != q.part_number
                or not effective(row, q.as_of)
                or (row.quantity, row.item_number, row.reference, unit)
                != (selected.quantity, selected.item_number, selected.reference, selected.unit)
            ):
                reject()
        if wanted:
            reject()
        changed[parent] = keep
    return _material_lines(changed, q.as_of)


def supply_exposure(reader, q):
    number = q.part_number
    source = source_structure(reader, number, analysis_only=True)
    if not source or source[0]["source_fingerprint"] != q.source_fingerprint:
        reject()
    unit = reader.stock_units([number]).get(number) or reader.get_part(number).get("UOM") or ""
    lines = _without_occurrences(reader, q, unit)
    _, old, proposed, new = scenarios(reader, q.as_of, lines, {number})
    before, after = old[number], new[number]
    purchases = list(purchase_rows(after))
    demands = {d.demand_id: d for d in proposed.demands}
    demand = [describe_demand(demands, k, v, number) for k, v in by_demand(after).items()]
    if len(purchases) + len(demand) > 20000:
        reject(400, "bom_analysis_limit")
    return dict(
        action=q.action,
        part_number=number,
        unit=unit,
        as_of=q.as_of.isoformat(),
        before_demand=quantity_total((before["order_demand"], before["shelf_demand"])),
        after_demand=quantity_total((after["order_demand"], after["shelf_demand"])),
        open_quantity=after["open_purchase_supply"],
        possible_before=_possible(purchase_rows(before)),
        possible_after=_possible(purchases),
        aggregate_mismatch=any(r["kind"] == "aggregate_on_order" for r in after["evidence"]["supply"]),
        purchases=purchases,
        demand=demand,
    )
