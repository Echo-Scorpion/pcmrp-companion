"""Read-only workflow comparison on two plans from the same immutable Inventory view."""

import json
from typing import Annotated, Literal

from pydantic import Field

from pcmrp.models import is_book_work_order_assembly, resolve_work_order_types
from pcmrp.sourcing import SupplyMethod

from .api_contract import Digest, Revision, ServiceContext
from .policy import Classification, _apply
from .policy_values import Identity, LeadDays, Model, PartNumber


class PreviewAssignments(Model):
    kind: Literal["classify_parts"]
    parts: Annotated[tuple[Classification, ...], Field(min_length=1, max_length=500)]


class PreviewPartLead(Model):
    kind: Literal["set_part_lead"]
    part_number: PartNumber
    days: Annotated[LeadDays, Field(ge=0, le=3650)] | None


class PreviewTypeLead(Model):
    kind: Literal["change_type_default"]
    name: Identity
    days: Annotated[int, Field(ge=0, le=3650)]


Proposal = PreviewAssignments | PreviewPartLead | PreviewTypeLead


class PolicyPreviewQuery(Model):
    expected_context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    snapshot_id: Annotated[str, Field(min_length=1, max_length=128)]
    change: Proposal


class PreviewWork(Model):
    """The service alone supplies the actual workflow preferences. No identity is forwarded."""

    change: Proposal
    hidden_mrp: tuple[Identity, ...] = ()
    hidden_shortages: tuple[Identity, ...] = ()


class PreviewPosition(Model):
    part_type: str
    sourcing: SupplyMethod
    lead_days: float | None
    order_demand: float
    to_make: float
    production: bool
    work_order: bool
    mrp: bool
    shortages: bool


class AffectedInventoryPart(Model):
    part_number: PartNumber
    before: PreviewPosition
    after: PreviewPosition


class BookCandidate(Model):
    sales_order: str
    root_part_number: PartNumber
    need_by: str | None


class PolicyImpact(Model):
    snapshot_id: str
    changed_parts: Annotated[int, Field(ge=0)]
    new_buy: Annotated[int, Field(ge=0)]
    hidden_parts: Annotated[int, Field(ge=0)]
    hidden_mrp: Annotated[int, Field(ge=0)]
    hidden_shortages: Annotated[int, Field(ge=0)]
    order_count: Annotated[int, Field(ge=0)]
    orders: Annotated[tuple[str, ...], Field(max_length=20)]
    next_book: BookCandidate | None
    rows: Annotated[tuple[AffectedInventoryPart, ...], Field(max_length=20)]


class PolicyPreviewResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    impact: PolicyImpact


def _part_set(change):
    if isinstance(change, PreviewAssignments):
        return {row.part_number for row in change.parts}
    if isinstance(change, PreviewPartLead):
        return {change.part_number}
    return set()


def _position(snapshot, resolved, planned, number, flags):
    work_orders, production, hidden_mrp, hidden_shortages = flags
    part_type = resolved["parttype"].strip().upper()
    return {
        "part_type": resolved["parttype"],
        "sourcing": snapshot.sourcing[number],
        "lead_days": resolved["lead_days"],
        "order_demand": planned["order_demand"],
        "to_make": planned["to_make"],
        "production": part_type in production,
        "work_order": is_book_work_order_assembly(
            snapshot.part_records[number].get("PART_ASSY"),
            part_type,
            work_orders,
            made_bom=number in snapshot.material_assemblies,
        ),
        "mrp": part_type not in hidden_mrp,
        "shortages": part_type not in hidden_shortages,
    }


def _candidate(orders, potential):
    choices = [d for d in orders if d.demand_id in potential]
    if not choices:
        return None
    first = min(choices, key=lambda d: (d.need_by_date or "9999-12-31", d.sales_order, d.root_part_number))
    return {"sales_order": first.sales_order, "root_part_number": first.root_part_number, "need_by": first.need_by_date}


def preview_policy(planning, values, params):
    work = PreviewWork.model_validate_json(json.dumps(params))
    change = work.change
    current = planning.capture()
    selected = _part_set(change)
    if not selected.issubset(current.part_records):
        return None
    updated, reason = _apply(values, change.kind, change)
    if reason:
        return None
    # Reuse the exact policy handoff (including any change to BOM traversal).
    # The retained view, policy journal and any prepared document remain untouched.
    revised = planning.with_policy(updated.inputs())
    future = revised.capture()
    old_types, new_types = planning.resolved_parts(), revised.resolved_parts()
    old_rows, new_rows = planning.inventory().view["parts"], revised.inventory().view["parts"]
    registry = current.configuration.list_part_types()
    flags = (
        {name.upper() for name in resolve_work_order_types(None, registry)},
        {t["name"].strip().upper() for t in registry if t.get("show_in_production_orders")},
        {name.strip().upper() for name in work.hidden_mrp},
        {name.strip().upper() for name in work.hidden_shortages},
    )
    totals = dict(changed_parts=0, new_buy=0, hidden_parts=0, hidden_mrp=0, hidden_shortages=0)
    affected, potential = set(), set()
    rows = []
    for number, old in old_rows.items():
        new = new_rows[number]
        if old is new and old_types[number] == new_types[number] and current.sourcing[number] == future.sourcing[number]:
            continue
        before = _position(current, old_types[number], old, number, flags)
        after = _position(future, new_types[number], new, number, flags)
        if before == after:
            continue
        totals["changed_parts"] += 1
        newly_bought = before["sourcing"] != "buy" and after["sourcing"] == "buy"
        totals["new_buy"] += int(newly_bought)
        # Cleared demand is not a hidden row. Count only positive, still-open
        # shortages excluded by the new classification on the unfiltered boards.
        hidden = set()
        for board in ("mrp", "shortages"):
            if old["to_make"] > 0 and new["to_make"] > 0 and before[board] and not after[board]:
                hidden.add(board)
                totals["hidden_" + board] += 1
        totals["hidden_parts"] += int(bool(hidden))
        demand_ids = {d["planning_demand_id"] for item in (old, new) for d in item["evidence"]["demands"]}
        affected.update(demand_ids)
        if (before["work_order"] or after["work_order"]) and any(
            before[key] != after[key] for key in ("part_type", "order_demand", "lead_days", "sourcing", "to_make")
        ):
            potential.update(demand_ids)
        priority = (not (newly_bought or hidden), number not in selected, number)
        if len(rows) < 20 or priority < rows[-1][0]:
            rows.append((priority, {"part_number": number, "before": before, "after": after}))
            rows.sort(key=lambda pair: pair[0])
            del rows[20:]
    demands = [d for d in current.demands if not d.stock_target and d.sales_order and d.demand_id in affected]
    orders = sorted({d.sales_order for d in demands})
    return {
        **totals,
        "snapshot_id": current.snapshot_id,
        "order_count": len(orders),
        "orders": orders[:20],
        "next_book": _candidate(demands, potential),
        "rows": [row for _, row in rows],
    }
