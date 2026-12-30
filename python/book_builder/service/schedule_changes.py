"""What-if edits on immutable copies. Only the canonical planner assigns supply."""

from collections import defaultdict
from dataclasses import dataclass, replace
from decimal import Decimal

from .schedule_capacity import InvalidSchedule
from .schedule_sources import amount
from .schedule_values import ScheduleImpact


def _number(text):
    value = Decimal(text)
    if Decimal(str(float(value))) != value:
        raise InvalidSchedule("Quantity exceeds source precision")
    return value


def _move_supply(snapshot, moves, original):
    revised = []
    reduction = defaultdict(Decimal)
    found = set()
    identities = {row.supply_id for row in snapshot.purchase_supply}
    for row in snapshot.purchase_supply:
        move = moves.get(row.supply_id)
        if not move:
            revised.append(row)
            continue
        evidence = original.get(row.part_number, {}).get("evidence", {})
        current = [s for s in evidence.get("supply", ()) if s["supply_id"] == row.supply_id]
        moved = _number(move.quantity)
        remainder = row.outstanding_quantity - moved
        if (
            len(current) != 1
            or not current[0]["eligible"]
            or not current[0].get("open_commitment")
            or remainder < 0
            or move.available_on < snapshot.as_of_date
        ):
            raise InvalidSchedule("Only eligible open units can move to a future receipt")
        found.add(row.supply_id)
        # Both portions carry the original demand peg, hold and release terms.
        new_id = row.supply_id
        if remainder and move.keep_balance:
            new_id = "proposal:" + row.supply_id
            if new_id in identities:
                raise InvalidSchedule("Ambiguous receipt identity")
            revised.append(replace(row, quantity_ordered=Decimal(str(row.quantity_ordered)) - moved))
        else:
            reduction[row.part_number] += remainder
        revised.append(
            replace(
                row, supply_id=new_id, quantity_ordered=moved, quantity_received=0, available_date=move.available_on
            )
        )
    if found != moves.keys():
        raise InvalidSchedule("Unknown purchase line")
    return tuple(revised), reduction


def simulate(snapshot, draft, links, original):
    minimums = {r.part_number: _number(r.minimum) for r in draft.rules if r.minimum is not None}
    if not draft.deliveries and not minimums and not draft.required_on:
        return snapshot
    demands = snapshot.demands
    if draft.required_on:
        demands = tuple(
            replace(d, need_by_date=draft.required_on) if d.demand_id == draft.demand_ids[0] else d for d in demands
        )
    purchases = snapshot.purchase_supply
    reduction = {}
    if draft.deliveries:
        if not links.purchasing:
            raise InvalidSchedule("Purchasing access is required for receipt proposals")
        purchases, reduction = _move_supply(snapshot, {m.supply_id: m for m in draft.deliveries}, original)
    parts = snapshot.parts
    if minimums or reduction:
        # Preserve any pre-existing master / line discrepancy when resizing.
        parts = tuple(
            replace(
                part,
                minimum_stock=minimums.get(part.part_number, part.minimum_stock),
                aggregate_on_order=Decimal(str(part.aggregate_on_order)) - reduction.get(part.part_number, 0),
            )
            if part.part_number in minimums or part.part_number in reduction
            else part
            for part in parts
        )
    return replace(snapshot, parts=parts, demands=demands, purchase_supply=purchases)


@dataclass
class _Position:
    gross: Decimal = Decimal(0)
    gap: Decimal = Decimal(0)
    stock: Decimal = Decimal(0)
    purchased: Decimal = Decimal(0)
    receipt: str | None = None
    missing: bool = False


def _positions(row):
    evidence = row["evidence"]
    sources = {r["supply_id"]: r for r in evidence["supply"]}
    owners = {}
    result = defaultdict(_Position)
    for demand in evidence["demands"]:
        demand_id = demand["planning_demand_id"]
        owners[demand["demand_id"]] = demand_id
        result[demand_id].gross += Decimal(str(demand["quantity"]))
    for shortage in evidence["shortages"]:
        result[owners[shortage["demand_id"]]].gap += Decimal(str(shortage["quantity"]))
    for claim in evidence["allocations"]:
        supply = sources[claim["supply_id"]]
        item = result[owners[claim["demand_id"]]]
        if supply["kind"] == "inventory_area":
            item.stock += Decimal(str(claim["quantity"]))
        else:
            item.purchased += Decimal(str(claim["quantity"]))
            day = supply["available_date"]
            if not day:
                item.missing = True
            else:
                item.receipt = max(day, item.receipt or "")
    return result


def impacts(original, revised):
    if original is revised:
        return ()
    changed = []
    for number, row in revised.items():
        if number not in original or (not row["evidence"]["demands"] and not original[number]["evidence"]["demands"]):
            continue
        before, after = _positions(original[number]), _positions(row)
        for key in sorted(before.keys() | after.keys()):
            old, new = before[key], after[key]
            if old == new:
                continue
            if len(changed) >= 1000:
                raise InvalidSchedule("This proposal affects too many builds. Narrow the scope.")
            changed.append(
                ScheduleImpact(
                    part_number=number,
                    demand_id=key,
                    before=amount(old.gap),
                    after=amount(new.gap),
                    prior_gross=amount(old.gross),
                    next_gross=amount(new.gross),
                    prior_stock=amount(old.stock),
                    next_stock=amount(new.stock),
                    prior_supply=amount(old.purchased),
                    next_supply=amount(new.purchased),
                    prior_receipt=None if old.missing else old.receipt,
                    next_receipt=None if new.missing else new.receipt,
                )
            )
    return tuple(changed)
