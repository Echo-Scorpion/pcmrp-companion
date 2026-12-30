"""Read the current published Inventory plan without admitting or changing a Book."""

from collections import defaultdict
from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .policy_values import Identity, Model, PartNumber

SAMPLE_SIZE = 8
Parts = Annotated[tuple[PartNumber, ...], Field(max_length=SAMPLE_SIZE)]


class BookSelectionCheck(Model):
    scope: Literal["sales", "aerial"]
    numbers: Annotated[tuple[Identity, ...], Field(min_length=1, max_length=500)]

    @model_validator(mode="after")
    def distinct(self):
        if len({value.strip().upper() for value in self.numbers}) != len(self.numbers):
            raise ValueError("Choose distinct Sales Orders or aerials")
        return self


class BookUnitCheck(Model):
    part_number: PartNumber | None
    sales_order: Identity | None
    need_by: date | None
    status: Literal["assembly", "part", "no_bom", "review", "missing", "order_missing"]
    missing_count: int
    missing_parts: Parts
    shortage_count: int | None
    short_parts: Parts


class BookReadiness:
    """Index the published plan once per view. Never allocate additional demand."""

    def __init__(self, planning):
        snapshot = self.snapshot = planning.capture()
        self.by_order = defaultdict(dict)
        for line in snapshot.sales_records:
            order = str(line.get("SONO") or "").strip()
            root = str(line.get("PARTNO") or "").strip().upper()
            if order and root:
                self.by_order[order][root] = None
        self.first_order = {}
        self.selected_demand = {}
        for demand in sorted(
            snapshot.demands, key=lambda d: (d.need_by_date is None, d.need_by_date or "", d.demand_id)
        ):
            self.first_order.setdefault(demand.root_part_number, demand.sales_order)
            # Book selection collapses duplicate order roots. Match the same first
            # demand as plan_book_unit_trees for both the date and its allocation.
            self.selected_demand.setdefault((demand.sales_order, demand.root_part_number), demand)

        self.children = defaultdict(set)
        for line in snapshot.bom_lines:
            if line.quantity_per:
                self.children[line.parent_part_number].add(line.component_part_number)
        self.short = defaultdict(set)
        for part, row in planning.inventory().view["parts"].items():
            evidence = row["evidence"]
            if not evidence["shortages"]:
                continue
            short = {item["demand_id"] for item in evidence["shortages"]}
            for need in evidence["demands"]:
                if need["demand_id"] in short:
                    self.short[need["planning_demand_id"]].add(part)

    def _unit(self, order, root):
        record = self.snapshot.part_records.get(root)
        demand = self.selected_demand.get((order, root))
        if root is None:
            status = "order_missing"
        elif record is None:
            status = "missing"
        elif str(record.get("PART_ASSY") or "").strip().upper() == "P":
            status = "part"
        elif root not in self.snapshot.material_assemblies:
            status = "review"
        elif not self.children.get(root):
            status = "no_bom"
        else:
            status = "assembly"

        seen = set()
        missing = set()
        pending = [root] if status == "assembly" else []
        while pending:
            parent = pending.pop()
            if parent in seen:
                continue
            seen.add(parent)
            for part in self.children.get(parent, ()):
                if part not in self.snapshot.part_records:
                    missing.add(part)
                elif part in self.snapshot.material_assemblies:
                    pending.append(part)
        short = self.short.get(demand.demand_id, set()) - {root} if demand else set()
        return {
            "sales_order": order,
            "part_number": root,
            "status": status,
            "need_by": demand.need_by_date if demand else None,
            "missing_count": len(missing),
            "missing_parts": sorted(missing)[:SAMPLE_SIZE],
            # Known shortage examples remain useful even if the complete
            # availability picture cannot be established.
            "shortage_count": len(short) if demand and status == "assembly" and not missing else None,
            "short_parts": sorted(short)[:SAMPLE_SIZE],
        }

    def page(self, params):
        selection = params["book_selection"]
        units = []
        for number in selection["numbers"]:
            if selection["scope"] == "sales":
                order = number.strip()
                roots = self.by_order.get(order)
                units.extend((order, root) for root in (roots or [None]))
            else:
                root = number.strip().upper()
                units.append((self.first_order.get(root), root))
        start = params["offset"]
        return {
            "business_date": self.snapshot.as_of_date,
            "items": [],
            "total": len(units),
            "unit_checks": [self._unit(order, root) for order, root in units[start : start + params["limit"]]],
        }
