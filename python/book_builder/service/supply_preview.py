"""Read-only supply trace and what-if. Every allocation comes from the inventory planner."""

from collections import defaultdict
from dataclasses import replace
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field, model_validator

from book_builder.delivery_risk import explain_delivery, purchase_source_id
from pcmrp.production_planning import plan_inventory, quantity_total
from pcmrp.purchase_supply import purchase_identity

from .policy_values import Identity, Model, PartNumber

StockAmount = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,9})(\.[0-9]{1,6})?$")]
MAX_NEEDS = 500


class SupplyProposal(Model):
    snapshot_id: Identity
    open_quantity: StockAmount
    move_quantity: StockAmount = "0"
    move_date: date | None = None

    @model_validator(mode="after")
    def valid_split(self):
        moved = Decimal(self.move_quantity)
        if (moved > 0) != (self.move_date is not None) or moved > Decimal(self.open_quantity):
            raise ValueError("A dated portion must be positive and within the proposed open quantity")
        return self


class SupplyPreviewQuery(Model):
    part_number: PartNumber
    supply_id: Annotated[str, Field(min_length=1, max_length=1024)]
    proposal: SupplyProposal | None = None


class LineBalance(Model):
    open_quantity: float
    unallocated: float
    short: float


class BuildCoverage(Model):
    applied: float
    moved: float
    short: float
    after_need: float
    overdue: float
    unknown_date: float
    line_warnings: tuple[str, ...]


class BuildUse(Model):
    demand_id: str
    planning_demand_id: str
    sales_order: str | None
    root_part_number: str | None
    kind: Literal["minimum_stock", "inventory_deficit"] | None
    quantity: float
    inventory_deficit: float
    need_by_date: date | None
    current: BuildCoverage
    proposed: BuildCoverage | None


class SupplyPreview(Model):
    state: Literal["ready", "blocked", "unresolved", "changed", "invalid"]
    snapshot_id: str
    as_of_date: date
    part_number: str
    stock_unit: str | None
    supply_id: str
    available_date: date | None = None
    mrp_date_locked: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    peg_demand_id: str | None = None
    reasons: tuple[str, ...] = ()
    current: LineBalance | None = None
    proposed: LineBalance | None = None
    needs: tuple[BuildUse, ...] = ()
    total: int = 0


def attach_planned_arrivals(snapshot, rows):
    """Join a buyer page to the actual schedule admitted by this plan.

    Native dates and quantities stay intact. An explicit empty schedule means
    that portions exist but cannot be reconciled to this history row.
    """
    active = defaultdict(list)
    for row in rows:
        if row["status"] in ("open", "partial"):
            active[purchase_identity(row["po_number"], row["item_number"])].append(row)
    if not active:
        return
    groups = defaultdict(list)
    for line in snapshot.purchase_supply:
        parent = purchase_source_id(line.supply_id)
        if parent in active:
            groups[parent].append(line)
    for parent, lines in groups.items():
        if all(line.supply_id == parent for line in lines):
            continue
        matches = active[parent]
        for row in matches:
            row["planning_arrivals"] = []
        if len(matches) != 1:
            continue
        (row,) = matches
        if (
            not row["stock_open"]
            or len({line.available_date for line in lines}) != len(lines)
            or any(
                line.part_number != row["part_number"]
                or not line.available_date
                or line.supply_id != f"{parent}:arrival:{line.available_date}"
                or line.outstanding_quantity <= 0
                for line in lines
            )
            or sum(line.outstanding_quantity for line in lines) != Decimal(row["stock_open"])
        ):
            continue
        row["planning_arrivals"] = [
            {
                "supply_id": line.supply_id,
                "day": line.available_date,
                "stock_quantity": format(line.outstanding_quantity.normalize(), "f"),
            }
            for line in sorted(lines, key=lambda item: item.available_date)
        ]


def _what_if(snapshot, line, proposal):
    # Keep all original receipts and restrictions. Only a moved, still-open portion
    # gets a second identity, used inside the temporary ledger and never persisted.
    remainder = Decimal(proposal.open_quantity) - Decimal(proposal.move_quantity)
    ordered = Decimal(str(line.quantity_received)) + remainder
    if Decimal(str(float(ordered))) != ordered:
        return None
    moved_id = None
    replacements = [] if remainder == 0 else [replace(line, quantity_ordered=float(ordered))]
    if proposal.move_date:
        moved_id = line.supply_id + "#preview" if remainder else line.supply_id
        if any(other is not line and other.supply_id == moved_id for other in snapshot.purchase_supply):
            return None
        received = 0 if remainder else line.quantity_received
        moved = Decimal(proposal.move_quantity) + Decimal(str(received))
        if Decimal(str(float(moved))) != moved:
            return None
        replacements.append(
            replace(
                line,
                supply_id=moved_id,
                available_date=proposal.move_date.isoformat(),
                quantity_ordered=float(moved),
                quantity_received=received,
            )
        )
    scenario = replace(
        snapshot,
        purchase_supply=tuple(row for row in snapshot.purchase_supply if row is not line) + tuple(replacements),
        _encoding=None,
    )
    return plan_inventory(scenario).part(line.part_number), moved_id


def _coverage(part, supply_id, moved_id=None):
    evidence = part["evidence"]
    explain_delivery(evidence, frozenset())
    amounts = defaultdict(lambda: defaultdict(list))
    warnings = defaultdict(set)
    for shortage in evidence["shortages"]:
        amounts[shortage["demand_id"]]["short"].append(shortage["quantity"])
    for allocation in evidence["allocations"]:
        row = amounts[allocation["demand_id"]]
        if allocation["supply_id"] in (supply_id, moved_id):
            row["applied"].append(allocation["quantity"])
            warnings[allocation["demand_id"]].update(allocation.get("timing_reasons", ()))
        if allocation["supply_id"] == moved_id:
            row["moved"].append(allocation["quantity"])
        # Count risk over ALL supplies on this need. A new allocation from
        # a different PO can still leave the build late.
        if allocation.get("timing_bucket") in ("overdue", "after_need", "unknown_date"):
            row[allocation["timing_bucket"]].append(allocation["quantity"])
    lines = [row for row in evidence["supply"] if row["supply_id"] in (supply_id, moved_id)]
    balance = LineBalance(
        open_quantity=quantity_total(row["quantity"] for row in lines),
        unallocated=quantity_total(row["remaining_quantity"] for row in lines),
        short=part["to_make"],
    )
    return balance, {
        row["demand_id"]: BuildCoverage(
            line_warnings=tuple(sorted(warnings[row["demand_id"]])),
            **{
                key: quantity_total(amounts[row["demand_id"]][key])
                for key in ("applied", "moved", "short", "after_need", "overdue", "unknown_date")
            },
        )
        for row in evidence["demands"]
    }


def _builds(snapshot, evidence, current, proposed):
    roots = {row.demand_id: row for row in snapshot.demands}
    deficits = {row["demand_id"]: row["quantity"] for row in evidence["inventory_deficits"]}
    rows = []
    for demand in evidence["demands"]:
        key = demand["demand_id"]
        before, after = current[key], proposed.get(key)
        if not before.applied and (after is None or after == before):
            continue
        root = roots.get(demand["planning_demand_id"])
        rows.append(
            BuildUse(
                demand_id=key,
                planning_demand_id=demand["planning_demand_id"],
                sales_order=root.sales_order if root else None,
                root_part_number=root.root_part_number if root else None,
                kind=demand.get("kind"),
                quantity=demand["quantity"],
                inventory_deficit=deficits.get(key, 0),
                need_by_date=date.fromisoformat(demand["need_by_date"]) if demand["need_by_date"] else None,
                current=before,
                proposed=after,
            )
        )
    rows.sort(key=lambda row: (row.need_by_date is None, row.need_by_date, row.demand_id))
    return rows


def preview_supply(snapshot, inventory, locked_ids, query: SupplyPreviewQuery, *, stock_unit=None):
    number, supply_id = query.part_number, query.supply_id
    base = dict(
        snapshot_id=snapshot.snapshot_id,
        as_of_date=date.fromisoformat(snapshot.as_of_date),
        part_number=number,
        stock_unit=stock_unit or snapshot.part_records.get(number, {}).get("UOM") or None,
        supply_id=supply_id,
    )
    proposal = query.proposal
    if proposal and proposal.snapshot_id != snapshot.snapshot_id:
        return SupplyPreview(state="changed", **base)
    lines = [row for row in snapshot.purchase_supply if row.supply_id == supply_id]
    if len(lines) != 1 or lines[0].part_number != number or number not in inventory.view["parts"]:
        return SupplyPreview(state="unresolved", **base)
    line = lines[0]
    part = inventory.part(number)
    source = next((row for row in part["evidence"]["supply"] if row["supply_id"] == supply_id), None)
    if not source or not source.get("open_commitment"):
        return SupplyPreview(state="unresolved", **base)
    current, before = _coverage(part, supply_id)
    proposed, after = None, {}
    state = "ready" if source["eligible"] else "blocked"
    if proposal and state == "ready":
        if proposal.move_date and proposal.move_date < base["as_of_date"]:
            return SupplyPreview(state="invalid", **base)
        scenario = _what_if(snapshot, line, proposal)
        if scenario is None:
            return SupplyPreview(state="invalid", **base)
        proposed, after = _coverage(scenario[0], supply_id, scenario[1])
        if before.keys() != after.keys():
            # Do not present mismatched occurrences as a like-for-like comparison.
            return SupplyPreview(state="invalid", **base)
    needs = _builds(snapshot, part["evidence"], before, after)
    return SupplyPreview(
        state=state,
        **base,
        available_date=date.fromisoformat(line.available_date) if line.available_date else None,
        peg_demand_id=line.peg_demand_id,
        mrp_date_locked=True if purchase_source_id(supply_id) in locked_ids else None,
        reasons=tuple(source["reason_codes"]),
        current=current,
        proposed=proposed,
        needs=tuple(needs[:MAX_NEEDS]),
        total=len(needs),
    )
