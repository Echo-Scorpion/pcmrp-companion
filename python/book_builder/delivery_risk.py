"""Display the planner's actual purchase allocations without reallocating supply."""

from pcmrp.production_planning import quantity_total


def purchase_source_id(supply_id):
    """The native PO and line own a date lock across every accepted arrival."""
    return supply_id.partition(":arrival:")[0]


def replenishment_basis(part, capture, number):
    """Show only dates of uncovered orders. The shelf reserve has no customer deadline."""
    evidence = part["evidence"]
    short = {line["demand_id"] for line in evidence["shortages"]}
    dates = {
        line["need_by_date"] for line in evidence["demands"] if line["demand_id"] in short and not line.get("kind")
    }
    flag = str(capture.part_records[number].get("PART_ASSY") or "").strip().upper()
    return {
        "part_assy": flag if flag in ("P", "A") else None,
        "sourcing": capture.sourcing[number],
        "first_order_need": min((day for day in dates if day), default=None),
        "has_undated_order": None in dates,
    }


def _timing_bucket(reasons):
    # A missed receipt may also be late for the build. Count it once and
    # retain every reason in the allocation detail.
    if "purchase_delivery_overdue" in reasons:
        return "overdue"
    if "purchase_delivery_after_need" in reasons:
        return "after_need"
    return "unknown_date" if reasons else "by_need"


def _purchase_allocations(evidence):
    # The planner compares each open line to every relevant root, including
    # roots served by other sources. Only an actual allocation is at risk.
    warnings = {
        source["supply_id"]: {
            warning["planning_demand_id"]: warning["reason_codes"] for warning in source["timing_warnings"]
        }
        for source in evidence["supply"]
        if source["kind"] == "purchase_line" and source["open_commitment"]
    }
    if not warnings:
        return
    demands = {line["demand_id"]: line for line in evidence["demands"]}
    for allocation in evidence["allocations"]:
        if allocation["supply_id"] in warnings:
            demand = demands[allocation["demand_id"]]
            reasons = warnings[allocation["supply_id"]].get(demand["planning_demand_id"], ())
            yield allocation, demand, reasons, _timing_bucket(reasons)


def _deficit_requirements(evidence):
    # The ledger charges negative stock to one occurrence, not to every
    # order for the part. Preserve the material quantity on that occurrence.
    if not evidence["inventory_deficits"]:
        return
    quantities = {line["demand_id"]: line["quantity"] for line in evidence["demands"]}
    for deficit in evidence["inventory_deficits"]:
        yield deficit, quantity_total((quantities[deficit["demand_id"]], deficit["quantity"]))


def date_lock_conflict(evidence, locked_ids):
    """A native date restriction matters only for its own allocated customer need."""
    checks = {"purchase_delivery_after_need", "purchase_delivery_date_missing", "demand_need_date_missing"}
    return any(
        purchase_source_id(allocation["supply_id"]) in locked_ids
        and not demand.get("kind")
        and not checks.isdisjoint(reasons)
        for allocation, demand, reasons, _ in _purchase_allocations(evidence)
    )


def explain_delivery(evidence, locked_ids=frozenset()):
    """Annotate the exported detail copy, leaving the shared ledger untouched."""
    for source in evidence["supply"]:
        if (
            source["kind"] == "purchase_line"
            and source["open_commitment"]
            and purchase_source_id(source["supply_id"]) in locked_ids
        ):
            source["mrp_date_locked"] = True
    for allocation, _, reasons, bucket in _purchase_allocations(evidence):
        allocation["timing_reasons"] = list(reasons)
        allocation["timing_bucket"] = bucket
    for deficit, required in _deficit_requirements(evidence):
        deficit["required_quantity"] = required


def _first_demand(needs, evidence):
    # The planning day on a shelf target is not an order deadline. Keep the
    # root identity with its date, even when the only affected need is undated.
    if not needs:
        return None
    demand = min(needs, key=lambda line: (line["need_by_date"] is None, line["need_by_date"], bool(line.get("kind"))))
    result = {
        "demand_id": demand["demand_id"],
        "planning_demand_id": demand["planning_demand_id"],
        "kind": demand.get("kind"),
        "need_by_date": demand["need_by_date"],
    }
    for deficit, required in _deficit_requirements(evidence):
        if deficit["demand_id"] == demand["demand_id"]:
            result.update(inventory_deficit=deficit["quantity"], required_quantity=required)
    return result


def delivery_risk(part):
    amounts = {"after_need": [], "overdue": [], "unknown_date": [], "held": []}
    needs = []
    for allocation, demand, _, bucket in _purchase_allocations(part["evidence"]):
        if bucket == "by_need":
            continue
        amounts[bucket].append(allocation["quantity"])
        needs.append(demand)
    # A spare held line does not put a stock-covered build at risk. When a
    # shortage or timing risk exists, show the entire blocked balance once.
    if part["to_make"] or any(amounts.values()):
        amounts["held"] = [
            source["quantity"]
            for source in part["evidence"]["supply"]
            if source.get("open_commitment") and "purchase_supply_hold" in source["reason_codes"]
        ]
    if not any(amounts.values()):
        return None
    totals = {key: quantity_total(values) for key, values in amounts.items()}
    return {
        **totals,
        "allocated_purchase_supply": part["allocated_purchase_supply"],
        "first_demand": _first_demand(needs, part["evidence"]),
    }
