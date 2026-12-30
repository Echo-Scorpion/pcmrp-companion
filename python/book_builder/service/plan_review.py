"""Bounded facts from one canonical plan. Reviews never change planner inputs."""

import hashlib
import json
from collections import Counter
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AwareDatetime, Field, StringConstraints

from book_builder.delivery_risk import delivery_risk, explain_delivery, purchase_source_id
from pcmrp.purchase_sizing import PartOrderTerms
from pcmrp.sourcing import SupplyMethod

from .api_contract import Digest, Revision
from .policy_values import Identity, Model, PartNumber

MAX_PARTS = 5000
MAX_LINKS = 500
MAX_TEAM_LINKS = 2000
Owner = Literal["Purchasing", "Production", "Inventory", "Engineering"]
Reason = Literal["revised_date", "stock_check", "schedule", "sourcing", "other"]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=400, pattern=r"^[^\x00-\x1f]*$")]


class PlanStamp(Model):
    generation_id: Digest
    policy_revision: Revision
    policy_version: Identity
    snapshot_id: Identity
    as_of_date: date


class PlanReviewQuery(Model):
    part_number: PartNumber | None = None


class PlanEvidenceQuery(PlanReviewQuery):
    """Private view query. Only the service can request additional persisted links."""

    tracked: Annotated[tuple[Digest, ...], Field(max_length=MAX_TEAM_LINKS)] = ()


class PartFacts(Model):
    part_number: str
    stock_unit: str | None
    sourcing: SupplyMethod
    orders: float
    shelf: float
    deficit: float
    eligible_stock: float
    open_purchases: float
    applied_stock: float
    applied_purchases: float
    gap: float
    after_need: float
    unknown_date: float
    overdue: float
    held: float
    first_order_need: date | None
    first_open_receipt: date | None
    demand_signature: Digest
    supply_signature: Digest


class NeedLink(Model):
    key: Digest
    demand_id: str
    planning_demand_id: str
    supply_id: str | None
    quantity: float
    need_by_date: date | None
    available_date: date | None
    mrp_date_locked: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    ambiguous_order_line: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    kind: Literal["minimum_stock", "inventory_deficit"] | None
    reason: Literal["after_need", "unknown_date", "overdue", "shortage"]


class PlanEvidence(Model):
    snapshot_id: Identity
    policy_version: Identity
    as_of_date: date
    items: Annotated[tuple[PartFacts, ...], Field(max_length=MAX_PARTS)]
    total: int
    links: Annotated[tuple[NeedLink, ...], Field(max_length=MAX_LINKS + MAX_TEAM_LINKS)]
    link_count: int


class Handoff(Model):
    role: Owner
    reason: Reason
    next_check: AwareDatetime
    note: Note = ""


class FollowUp(Handoff):
    stamp: PlanStamp
    link: NeedLink
    gap: float
    stock_unit: str | None = None


class PlanChange(Model):
    state: Literal["comparable", "policy_changed", "unit_changed", "no_prior", "missing_part"]
    orders: float | None = None
    shelf: float | None = None
    deficit: float | None = None
    stock: float | None = None
    purchases: float | None = None
    remainder: float | None = None


def _iso(value):
    return date.fromisoformat(value) if value else None


def _links(snapshot, part, locked_ids):
    evidence = part["evidence"]
    explain_delivery(evidence, locked_ids)
    demands = {row["demand_id"]: row for row in evidence["demands"]}
    sources = {row["supply_id"]: row for row in evidence["supply"]}
    # An open line's occurrence number can change when an earlier line ships.
    # This capture has no durable sales item ID. Do not rebind a duplicate
    # SO/part (or a component below it) across snapshots by ordinal.
    counts = Counter((item.sales_order, item.root_part_number) for item in snapshot.demands)
    ambiguous = {
        item.demand_id
        for item in snapshot.demands
        if counts[item.sales_order, item.root_part_number] > 1
    }

    def link(row, reason):
        need = demands[row["demand_id"]]
        supply_id = row.get("supply_id")
        identity = [need["part_number"], need["planning_demand_id"], need["demand_id"], supply_id]
        duplicate = need["planning_demand_id"] in ambiguous
        if duplicate:
            identity.extend(("snapshot_only", snapshot.snapshot_id))
        return NeedLink(
            key=hashlib.sha256(json.dumps(identity).encode()).hexdigest(),
            demand_id=need["demand_id"],
            planning_demand_id=need["planning_demand_id"],
            supply_id=supply_id,
            quantity=row["quantity"],
            need_by_date=_iso(need["need_by_date"]),
            available_date=_iso(sources[supply_id]["available_date"]) if supply_id else None,
            mrp_date_locked=sources[supply_id].get("mrp_date_locked") if supply_id else None,
            ambiguous_order_line=True if duplicate else None,
            kind=need.get("kind"),
            reason=reason,
        )

    for shortage in evidence["shortages"]:
        yield link(shortage, "shortage")
    for allocation in evidence["allocations"]:
        if allocation.get("timing_bucket") in ("after_need", "unknown_date", "overdue"):
            yield link(allocation, allocation["timing_bucket"])


def _facts(number, part, unit, method, risk, locked_ids):
    evidence = part["evidence"]
    demand = sorted(
        (row["demand_id"], row["need_by_date"], row["quantity"])
        for row in evidence["demands"]
        if not row.get("kind")
    )
    supply = sorted(
        (row["supply_id"], row["available_date"], row["quantity"], row["eligible"], row.get("peg_demand_id"))
        + (("mrp_date_locked",) if purchase_source_id(row["supply_id"]) in locked_ids else ())
        for row in evidence["supply"]
        if row.get("open_commitment")
    )
    return PartFacts(
        part_number=number,
        stock_unit=unit,
        sourcing=method,
        orders=part["order_demand"],
        shelf=part["shelf_demand"],
        deficit=part["inventory_deficit"],
        eligible_stock=part["planning_eligible_on_hand"],
        open_purchases=part["open_purchase_supply"],
        applied_stock=float(Decimal(str(part["allocated_supply"])) - Decimal(str(part["allocated_purchase_supply"]))),
        applied_purchases=part["allocated_purchase_supply"],
        gap=part["to_make"],
        after_need=risk.get("after_need", 0),
        overdue=risk.get("overdue", 0),
        unknown_date=risk.get("unknown_date", 0),
        held=risk.get("held", 0),
        first_order_need=_iso(min((row[1] for row in demand if row[1]), default=None)),
        first_open_receipt=_iso(min((row[1] for row in supply if row[1]), default=None)),
        demand_signature=hashlib.sha256(json.dumps(demand).encode()).hexdigest(),
        supply_signature=hashlib.sha256(json.dumps(supply).encode()).hexdigest(),
    )


def review_evidence(snapshot, inventory, connection, number, locked_ids, tracked=()):
    """Only save exceptions. A previously watched part is re-read even after its gap clears."""
    parts = inventory.view["parts"]
    selected = []
    total = 0
    for key in ([number] if number else parts):
        if key not in parts:
            continue
        risk = delivery_risk(parts[key])
        if number or parts[key]["to_make"] > 0 or risk:
            total += 1
            if len(selected) < MAX_PARTS:
                selected.append((key, risk or {}))
    facts = []
    for start in range(0, len(selected), 250):
        batch = selected[start : start + 250]
        terms = PartOrderTerms.read_page(connection, [key for key, _ in batch])
        for key, risk in batch:
            unit = terms[key].stock_unit if key in terms else snapshot.part_records.get(key, {}).get("UOM")
            facts.append(_facts(key, parts[key], unit or None, snapshot.sourcing[key], risk, locked_ids))
    links = []
    link_count = 0
    if number and facts:
        active = set(tracked)
        for link in _links(snapshot, inventory.part(number), locked_ids):
            link_count += 1
            if link_count <= MAX_LINKS or link.key in active:
                links.append(link)
    return PlanEvidence(
        snapshot_id=snapshot.snapshot_id,
        as_of_date=_iso(snapshot.as_of_date),
        policy_version=snapshot.policy.version,
        items=tuple(facts),
        total=total,
        links=tuple(links),
        link_count=link_count,
    )


def _policy_changed(old, new):
    return old.policy_revision != new.policy_revision or old.policy_version != new.policy_version


def changes_since(previous, prior, stamp, current):
    if not current:
        return PlanChange(state="missing_part")
    if not previous or not prior:
        return PlanChange(state="no_prior")
    if _policy_changed(previous, stamp) or prior.sourcing != current.sourcing:
        return PlanChange(state="policy_changed")
    if not current.stock_unit or prior.stock_unit != current.stock_unit:
        return PlanChange(state="unit_changed")

    def change(name):
        return Decimal(str(getattr(current, name))) - Decimal(str(getattr(prior, name)))

    # Explain the movement in actual applied units, never counting a change
    # in gross stock or open PO balances a second time.
    orders, shelf, deficit = change("orders"), change("shelf"), change("deficit")
    stock, purchases = change("applied_stock"), change("applied_purchases")
    return PlanChange(
        state="comparable",
        orders=float(orders),
        shelf=float(shelf),
        deficit=float(deficit),
        stock=float(stock),
        purchases=float(purchases),
        remainder=float(change("gap") - (orders + shelf + deficit - stock - purchases)),
    )


def follow_up_state(pending, stamp, evidence, now):
    current = evidence.items[0] if evidence.items else None
    link = next((row for row in evidence.links if row.key == pending.link.key), None)
    if (
        not current
        or not link
        or ((pending.link.ambiguous_order_line or link.ambiguous_order_line) and pending.stamp != stamp)
        or _policy_changed(pending.stamp, stamp)
        or (pending.stock_unit is not None and pending.stock_unit != current.stock_unit)
    ):
        return "stale"
    if pending.next_check <= now:
        return "expired"
    if pending.gap != current.gap or link != pending.link:
        return "changed"
    return "open"
