"""Turn a pinned, authoritative Inventory allocation into a dated explanation.

Demand, net component quantities, deficits and eligible receipt claims belong to
Production Planning. This projection only adds timing to those exact claims.
"""

import json
from collections import defaultdict
from decimal import Decimal
from math import ceil

from pcmrp.production_planning import plan_inventory
from pcmrp.purchase_sizing import purchase_sizing

from .schedule_capacity import InvalidSchedule, Operation, compare_capacity
from .schedule_changes import impacts, simulate
from .schedule_sources import ScheduleCatalog, amount, read_terms, stock_unit
from .schedule_values import ScheduleLine, ScheduleProjection, ScheduleReceipt, ScheduleRequest


def _total(rows):
    return sum((Decimal(str(row["quantity"])) for row in rows), Decimal(0))


def _claims(row, line_id, date_locks):
    evidence = row["evidence"]
    allocations = {a["supply_id"]: a["quantity"] for a in evidence["allocations"] if a["demand_id"] == line_id}
    stock = Decimal(0)
    receipts = []
    for entry in evidence["supply"]:
        allocated = allocations.get(entry["supply_id"], 0)
        if entry["kind"] == "inventory_area":
            stock += Decimal(str(allocated))
        elif entry["kind"] == "purchase_line" and entry["quantity"]:
            receipts.append(
                ScheduleReceipt(
                    supply_id=entry["supply_id"],
                    date_locked=entry["supply_id"] in date_locks,
                    allocated=amount(allocated),
                    outstanding=amount(entry["quantity"]),
                    remaining=amount(entry["remaining_quantity"]),
                    available_on=entry["available_date"],
                    eligible=entry["eligible"],
                    pegged_to=entry["peg_demand_id"],
                    reasons=tuple(entry["reason_codes"]),
                )
            )
    return amount(stock), tuple(receipts)


def _node(demand, row, date_locks):
    key = demand["demand_id"]
    evidence = row["evidence"]
    stock, receipts = _claims(row, key, date_locks)
    return dict(
        line_id=key,
        demand_id=demand["planning_demand_id"],
        part_number=demand["part_number"],
        gross=amount(demand["quantity"]),
        deficit=amount(_total(r for r in evidence["inventory_deficits"] if r["demand_id"] == key)),
        shortage=amount(_total(r for r in evidence["shortages"] if r["demand_id"] == key)),
        allocated_stock=stock,
        receipts=receipts,
    )


def _selection(plan, draft, date_locks):
    """Read occurrence identities including repeated items from the same full allocation."""
    nodes = {}
    for row in plan.view["parts"].values():
        for demand in row["evidence"]["demands"]:
            if demand["planning_demand_id"] not in draft.demand_ids:
                continue
            key = demand["demand_id"]
            if key in nodes or len(nodes) >= 1000:
                raise InvalidSchedule("Too many or ambiguous material occurrences")
            nodes[key] = _node(demand, row, date_locks)
    children = defaultdict(list)
    for key, item in nodes.items():
        root = item["demand_id"]
        parent = plan.occurrence_parent(key)
        if (parent is None) != (key == root):
            raise InvalidSchedule("Unresolved component path")
        if parent is not None:
            if parent not in nodes or nodes[parent]["demand_id"] != root:
                raise InvalidSchedule("Unresolved parent")
            children[parent].append(key)
        item["parent_id"] = parent
    for edge in draft.dependencies:
        if edge.before not in nodes or edge.after not in nodes:
            raise InvalidSchedule("This dependency no longer applies to the selected work")
        if edge.before not in children[edge.after]:
            children[edge.after].append(edge.before)
    return nodes, children


def _terms_for_line(snapshot, row, number, terms, lead, rule, action, approved):
    days = ceil(lead["lead_days"])
    basis = lead["lead_source"]
    if rule and rule.days is not None:
        days = rule.days
        basis = "scenario"
    elif rule and rule.use_approved:
        selected = [row for row in approved if row.supplier_id == rule.supplier_id]
        if len(selected) != 1:
            raise InvalidSchedule("The selected approved lead no longer matches")
        days = selected[0].days
        basis = "approved"
    target = row.get("stock_targets", {})
    sizing = purchase_sizing(row, terms.get(number), sourcing=snapshot.sourcing[number])
    quantity = sizing["purchase_quantity"]
    return dict(
        action=action,
        description=snapshot.part_records.get(number, {}).get("DESCRIPT", "") or "",
        unit=stock_unit(snapshot, number, terms),
        on_hand=amount(row["planning_eligible_on_hand"]),
        open_supply=amount(row["open_purchase_supply"]),
        minimum=amount(target.get("minimum", 0)),
        maximum=amount(target["maximum"]) if target.get("maximum") is not None else None,
        total_shortage=amount(row["to_make"]),
        purchase_quantity=amount(quantity) if quantity is not None and action == "buy" else None,
        purchase_unit=sizing["purchase_unit"] if action == "buy" else None,
        configured_days=amount(lead["lead_days"]),
        configured_source=lead["lead_source"],
        lead_days=days,
        lead_source=basis,
        approved=approved,
        center=rule.center if rule and action in ("make", "job") else None,
        supply_issues=tuple(sizing["review_reasons"]),
    )


def _issues(item, timing, as_of):
    issues = list(item["supply_issues"])
    if item["missing_components"]:
        issues.append("missing_component")
    if item["maximum"] is not None and Decimal(item["maximum"]) < Decimal(item["minimum"]):
        issues.append("invalid_target")
    if not timing.need_by:
        issues.append("missing_date")
    if item["action"] == "review":
        issues.append("unknown_sourcing")
    if item["action"] in ("make", "job") and not item["center"]:
        issues.append("missing_center")
    if item["action"] in ("make", "job", "buy") and item["lead_source"] == "global_default":
        issues.append("default_lead")
    if not item["unit"]:
        issues.append("missing_unit")
    for receipt in item["receipts"]:
        if receipt.allocated == "0":
            continue
        if not receipt.available_on:
            issues.append("missing_receipt")
        elif receipt.available_on < as_of:
            issues.append("overdue_receipt")
        elif timing.need_by and receipt.available_on > timing.need_by:
            issues.append("late_receipt")
    if timing.latest_start and timing.latest_start < as_of:
        issues.append("past_release")
    if timing.capacity_wait:
        issues.append("capacity")
    if timing.days_late:
        issues.append("late")
    return tuple(dict.fromkeys(issues))


def _lines(planning, connection, snapshot, plan, request, sources, catalog):
    draft = request.draft
    rows = plan.view["parts"]
    locked = catalog.date_locks.union(
        "proposal:" + move.supply_id for move in draft.deliveries if move.supply_id in catalog.date_locks
    )
    nodes, children = _selection(plan, draft, locked)
    job = sources[0] if sources[0].kind == "job" else None
    if job:
        nodes[job.demand_id].update(part_number=job.part_number, gross=job.quantity, shortage=job.quantity)
    numbers = {item["part_number"] for item in nodes.values()}
    terms = read_terms(connection, numbers)
    leads = planning.resolved_parts(numbers)
    rules = {r.part_number: r for r in draft.rules}
    if set(rules) - numbers:
        raise InvalidSchedule("Check rules for parts outside the material plan")
    approvals = defaultdict(list)
    for lead in request.links.leads:
        approvals[(lead.part_number, lead.kind)].append(lead)
    due = {d.demand_id: d.required_on for d in sources}
    if draft.required_on:
        due[draft.demand_ids[0]] = draft.required_on
    operations = []
    for key, item in nodes.items():
        number = item["part_number"]
        action = snapshot.sourcing[number] if item["shortage"] != "0" else "covered"
        if job and key == job.demand_id:
            action = "job"
        approved = tuple(approvals[(number, "make" if action == "job" else snapshot.sourcing[number])])
        item.update(
            _terms_for_line(snapshot, rows[number], number, terms, leads[number], rules.get(number), action, approved)
        )
        if action == "job":
            item.update(total_shortage=job.quantity, supply_issues=())
        item["missing_components"] = (
            tuple(sorted(catalog.missing.get(number, ())))
            if action == "make" and number in snapshot.material_assemblies
            else ()
        )
        item["predecessors"] = tuple(sorted(children[key]))
        receipts = tuple(
            r.available_on if r.available_on and r.available_on >= snapshot.as_of_date else None
            for r in item["receipts"]
            if r.allocated != "0"
        )
        if item["missing_components"] or number in snapshot.backlog_aerials:
            receipts += (None,)
        operations.append(
            Operation(
                key,
                action,
                item["lead_days"] if action != "covered" else 0,
                item["center"],
                item["predecessors"],
                due.get(key),
                receipts,
            )
        )
    dates = compare_capacity(
        draft.start_on or snapshot.as_of_date, operations, draft.calendars, reserved=request.reserved
    )
    order = {key: i for i, key in enumerate(draft.demand_ids)}
    return tuple(
        ScheduleLine(**nodes[key], timing=dates[key], issues=_issues(nodes[key], dates[key], snapshot.as_of_date))
        for key in sorted(nodes, key=lambda k: (order[nodes[k]["demand_id"]], k))
    )


def run_schedule(planning, connection, request, *, catalog=None):
    catalog = catalog or ScheduleCatalog(planning)
    sources, total, snapshot, warnings, blockers = catalog.select(connection, request)
    lines = ()
    changes = ()
    if request.draft:
        if request.draft.start_on and request.draft.start_on < snapshot.as_of_date:
            raise InvalidSchedule("The forward run cannot begin before the planning date")
        snapshot = simulate(snapshot, request.draft, request.links, catalog.rows)
        plan = catalog.plan if snapshot is catalog.snapshot else plan_inventory(snapshot)
        lines = _lines(planning, connection, snapshot, plan, request, sources, catalog)
        if {line.demand_id for line in lines} != set(request.draft.demand_ids):
            raise InvalidSchedule("A selected demand no longer contributes to the plan")
        selected_parts = {line.part_number for line in lines}
        moved = {m.supply_id for m in request.draft.deliveries}
        if moved.intersection(catalog.date_locks):
            blockers.add("purchase_date_lock")
        if moved and any(
            row.part_number not in selected_parts for row in snapshot.purchase_supply if row.supply_id in moved
        ):
            raise InvalidSchedule("Select a purchase for these parts")
        changes = impacts(catalog.rows, plan.view["parts"])
        blockers.update(s.issue for s in sources if s.issue)
        if not all(source.required_on for source in sources):
            blockers.add("missing_date")
        for line in lines:
            blockers.update(set(line.issues) - {"capacity", "late", "late_receipt", "past_release"})
    centers = {line.center for line in lines if line.center}
    return ScheduleProjection(
        snapshot_id=snapshot.snapshot_id,
        business_date=snapshot.as_of_date,
        source_time=snapshot.source_time,
        sources=sources,
        total=total,
        lines=lines,
        impacts=changes,
        warnings=tuple(warnings),
        blockers=tuple(sorted(blockers)),
        reserved={name: days for name, days in request.reserved.items() if name in centers},
    )


def schedule_page(planning, connection, catalog, params):
    """Bad or oversized scenarios must not terminate the shared, read-only Inventory worker."""
    try:
        request = ScheduleRequest.model_validate_json(json.dumps(params))
        projection = run_schedule(planning, connection, request, catalog=catalog)
        value = projection.model_dump(mode="json")
        if len(json.dumps(value, ensure_ascii=True)) > 4 * 1024 * 1024:
            return {"error": "schedule_limit", "message": "Select a smaller group of orders."}
        return value
    except InvalidSchedule as exc:
        return {"error": "invalid_schedule", "message": str(exc)}
    except (ArithmeticError, ValueError, KeyError):
        return {
            "error": "invalid_schedule",
            "message": "Check material identities, dates, quantities and dependencies.",
        }
