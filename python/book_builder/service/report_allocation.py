"""Read-only explanations from one canonical Report calculation, before display filters."""

import json
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field

from .policy_values import Identity, Model, PartNumber

Quantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]*)(\.[0-9]+)?$", max_length=512)]
ZERO = Decimal(0)


def _number(value):
    return Decimal(str(value))


def _text(value):
    return format(value.normalize(), "f") if value else "0"


class ReportContribution(Model):
    sales_order: Identity
    required: Quantity
    to_make: Quantity


class ReportReceipt(Model):
    supply_id: Identity
    quantity: Quantity
    available_date: Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")] | None
    timing: Literal["expected", "undated", "overdue", "after_need", "need_unknown"]


class ReportMaterial(Model):
    part_number: PartNumber
    required: Quantity
    on_hand: Quantity
    supports: Quantity
    limiting: bool
    receipts: tuple[ReportReceipt, ...]


class ReportExplanation(Model):
    part_number: PartNumber
    contributions: Annotated[tuple[ReportContribution, ...], Field(max_length=500)]
    unassigned_required: Quantity
    unassigned_to_make: Quantity
    allocated_elsewhere: Quantity
    material_starts: Quantity | None
    materials: tuple[ReportMaterial, ...]

    def check_row(self, row, orders):
        assigned = {group.sales_order for group in self.contributions}
        if self.part_number != row.part_number or len(assigned) != len(self.contributions) or not assigned.issubset(orders):
            raise ValueError("Report contribution scope differs")
        for field_name, unassigned, expected in (
            ("required", self.unassigned_required, row.qty_required),
            ("to_make", self.unassigned_to_make, row.net_needed),
        ):
            total = sum((_number(getattr(group, field_name)) for group in self.contributions), _number(unassigned))
            if total != _number(expected):
                raise ValueError("Report contributions differ from the canonical row")
        if bool(self.materials) != (self.material_starts is not None):
            raise ValueError("Report material limit has no evidence")
        if self.materials:
            starts = _number(self.material_starts)
            if (
                starts % 1
                or starts > _number(row.net_needed)
                or len({item.part_number for item in self.materials}) != len(self.materials)
            ):
                raise ValueError("Report material limit differs")
            for item in self.materials:
                if (
                    not starts <= _number(item.supports) <= _number(row.net_needed)
                    or _number(item.supports) % 1
                    or _number(item.on_hand) > _number(item.required)
                ):
                    raise ValueError("Report material evidence differs")


def _timing(expected, today, need):
    if not expected:
        return "undated"
    if expected < today:
        return "overdue"
    if not need:
        return "need_unknown"
    return "after_need" if expected > need else "expected"


@dataclass
class _Usage:
    required: Decimal = ZERO
    stock: Decimal = ZERO
    blocked: Decimal = ZERO
    limiting: bool = False
    receipts: dict = field(default_factory=lambda: defaultdict(Decimal))

    def apply(self, child, allocations, sources, today, need):
        # The planner already settled negative BOM occurrences within this build.
        # A receipt that first repairs negative inventory is only partly usable.
        self.required += _number(child["qty_required"])
        deficit = _number(child["inventory_deficit"])
        key = child["demand_id"], child["part_number"]
        for allocation in allocations.pop(key, ()):
            source = sources[allocation["supply_id"]]
            quantity = _number(allocation["quantity"])
            used = min(quantity, deficit)
            deficit -= used
            quantity -= used
            if not quantity:
                continue
            if source["kind"] == "inventory_area":
                self.stock += quantity
            elif source["kind"] == "purchase_line":
                expected = source["available_date"]
                self.receipts[(source["supply_id"], expected, _timing(expected, today, need))] += quantity


def _material_limits(plan, rows):
    sources = {source["supply_id"]: source for source in plan["evidence"]["supply"] if source["eligible"]}
    allocations = defaultdict(list)
    for row in plan["evidence"]["allocations"]:
        if row["kind"] == "selected_demand" and row["supply_id"] in sources:
            allocations[row["demand_id"], row["part_number"]].append(row)
    totals = defaultdict(lambda: defaultdict(_Usage))
    capacity, starts = defaultdict(Decimal), defaultdict(Decimal)
    for selection in plan["selections"]:
        children = defaultdict(list)
        for node in selection["nodes"]:
            children[tuple(node["path"][:-1])].append(node)
        for parent in (selection["root_planning"], *selection["nodes"]):
            part = parent["part_number"]
            if part not in rows or not rows[part]["net_needed"] or not parent["to_make"]:
                continue
            quantity = _number(parent["to_make"])
            usage = defaultdict(_Usage)
            for child in children[tuple(parent["path"])]:
                if child["qty_required"] > 0:
                    usage[child["part_number"]].apply(
                        child, allocations, sources, plan["as_of_date"], selection["need_by_date"]
                    )
            # Do not pool another build's allocations. Count whole starts within this occurrence.
            whole = quantity // 1
            supported = {
                name: min(whole, quantity * value.stock // value.required) for name, value in usage.items()
            }
            limit = min(supported.values(), default=whole)
            capacity[part] += whole
            starts[part] += limit
            for name, value in usage.items():
                summary = totals[part][name]
                summary.required += value.required
                summary.stock += value.stock
                summary.blocked += whole - supported[name]
                summary.limiting |= supported[name] == limit and limit < whole
                for key, amount in value.receipts.items():
                    summary.receipts[key] += amount
    return {
        part: (
            _text(starts[part]),
            tuple(
                ReportMaterial(
                    part_number=name,
                    required=_text(value.required),
                    on_hand=_text(value.stock),
                    supports=_text(capacity[part] - value.blocked),
                    limiting=value.limiting,
                    receipts=tuple(
                        ReportReceipt(supply_id=key[0], available_date=key[1], timing=key[2], quantity=_text(amount))
                        for key, amount in value.receipts.items()
                    ),
                )
                for name, value in sorted(components.items(), key=lambda pair: (-pair[1].blocked, pair[0]))
            ),
        )
        for part, components in totals.items()
    }


def explain_rows(plan, items, sales_orders):
    """Expose only selected Sales Orders. Root and unproved quantities stay unassigned."""
    rows = {item["part_number"]: item for item in items}
    limits = _material_limits(plan, rows)
    orders = set(sales_orders)
    totals = defaultdict(lambda: defaultdict(lambda: [ZERO, ZERO]))
    competing = defaultdict(Decimal)
    for allocation in plan["evidence"]["allocations"]:
        if allocation["kind"] == "competing_demand":
            competing[allocation["part_number"]] += _number(allocation["quantity"])
    for selection in plan["selections"]:
        order = selection["sales_order"]
        if order not in orders:
            continue
        for node in (selection["root_planning"], *selection["nodes"]):
            part = node["part_number"]
            if part in rows:
                pair = totals[part][order]
                pair[0] += _number(node["qty_required"])
                # A bought assembly may have a shortage, but never a Report To Make.
                if rows[part]["net_needed"] > 0:
                    pair[1] += _number(node["to_make"])

    explanations = {}
    for part, row in rows.items():
        required, make = _number(row["qty_required"]), _number(row["net_needed"])
        assigned = totals[part]
        gross = sum((pair[0] for pair in assigned.values()), ZERO)
        net = sum((pair[1] for pair in assigned.values()), ZERO)
        if gross > required or net > make:
            assigned, gross, net = {}, ZERO, ZERO
        starts, materials = limits.get(part, (None, ()))
        explanations[part] = ReportExplanation(
            part_number=part,
            contributions=tuple(
                ReportContribution(sales_order=order, required=_text(pair[0]), to_make=_text(pair[1]))
                for order, pair in assigned.items()
                if any(pair)
            ),
            unassigned_required=_text(required - gross),
            unassigned_to_make=_text(make - net),
            allocated_elsewhere=_text(competing[part]),
            material_starts=starts,
            materials=materials,
        )
    return explanations


def retain_explanations(result, plan, sales_orders, *, maximum):
    """Optional detail must never use space needed for the original bounded table."""
    remaining = maximum - len(json.dumps(result, allow_nan=False).encode()) - 32
    if remaining <= 0:
        return
    details = {}
    for part, explanation in explain_rows(plan, result["view"]["items"], sales_orders).items():
        value = explanation.model_dump(mode="json")
        cost = len(json.dumps({part: value}, allow_nan=False).encode())
        if cost <= remaining:
            details[part] = value
            remaining -= cost
    if details:
        result["explanations"] = details
