"""Compare one buyer proposal with the shared, dated inventory allocation."""

from collections import defaultdict
from dataclasses import replace
from decimal import Decimal
from fractions import Fraction

from book_builder.delivery_risk import explain_delivery
from pcmrp.production_planning import PurchaseSupplySnapshot, plan_inventory
from pcmrp.purchase_sizing import PartOrderTerms
from pcmrp.purchase_timing import arrival_parts, fingerprint, purchase_facts


def _amount(number):
    return format(Decimal(str(number)).normalize(), "f")


def _uncovered(plan, part):
    evidence = plan.part(part)["evidence"]
    explain_delivery(evidence)
    demands = {row["demand_id"]: row["planning_demand_id"] for row in evidence["demands"]}
    short = defaultdict(Decimal)
    late = defaultdict(Decimal)
    for row in evidence["shortages"]:
        short[demands[row["demand_id"]]] += Decimal(str(row["quantity"]))
    for row in evidence["allocations"]:
        if row.get("timing_reasons"):
            late[demands[row["demand_id"]]] += Decimal(str(row["quantity"]))
    return short, late


def _changes(roots, original, proposed, part):
    before, prior_late = _uncovered(original, part)
    after, next_late = _uncovered(proposed, part)
    changes = []
    for key in before.keys() | after.keys() | prior_late.keys() | next_late.keys():
        if before[key] == after[key] and prior_late[key] == next_late[key]:
            continue
        demand = roots.get(key)
        changes.append(
            {
                "demand_id": key,
                "sales_order": demand.sales_order if demand else "",
                "root_part": demand.root_part_number if demand else part,
                "need_by": demand.need_by_date if demand else None,
                "short_before": _amount(before[key]),
                "short_after": _amount(after[key]),
                "late_before": _amount(prior_late[key]),
                "late_after": _amount(next_late[key]),
            }
        )
    return sorted(changes, key=lambda row: (row["need_by"] or "9999", row["demand_id"]))


def _same_quantities(line, source, fact):
    # PURCHASE quantities count purchase units. Reconcile both directions
    # against stock units without dividing or rounding a pack conversion.
    try:
        ordered = Fraction(fact["ordered"])
        stock = Fraction(line["ordered_stock"])
        return (
            ordered == Fraction(line["ordered"]) > 0
            and stock == Fraction(str(source.quantity_ordered))
            and Fraction(fact["received"]) * stock == Fraction(str(source.quantity_received)) * ordered
            and Fraction(fact["stock_open"]) == Fraction(line["open_stock"]) == source.outstanding_quantity
        )
    except (TypeError, ValueError, ZeroDivisionError):
        return False


def _matches(line, supplier, source, fact):
    return (
        source is not None
        and fact is not None
        and not source.held
        and source.blanket_released
        and fact["part_number"] == source.part_number == line["part_number"]
        and fact["supplier_id"] == supplier.upper()
        and fact["unit"] == line["purchase_unit"].upper()
        and (fact["stock_unit"] or "").upper() == line["stock_unit"].upper()
        and fact["due_date"] == source.available_date == line["expected"]
        and _same_quantities(line, source, fact)
    )


def _stock_units_match(connection, lines):
    # Agreements and new lines have no open PO of their own. Check units
    # against the same capture as demand, with a single bounded lookup.
    terms = PartOrderTerms.read_page(connection, [line["part_number"] for line in lines])
    return all(
        (part := terms.get(line["part_number"])) is not None and part.stock_unit == line["stock_unit"].upper()
        for line in lines
    )


def _forecast(planning, capture, capacities):
    """Compare unused authority with uncovered requirements. Never allocate a blanket."""
    roots = {row.demand_id: row for row in capture.demands}
    inventory = planning.inventory()
    lines = []
    for capacity in capacities:
        part, expiry = capacity["part_number"], capacity["expires"]
        if part not in inventory.view["parts"]:
            return None
        short, late = _uncovered(inventory, part)
        needs = defaultdict(Decimal)
        for key, amount in short.items():
            demand = roots.get(key)
            day = demand.need_by_date if demand and not demand.stock_target else None
            needs[day] += amount
        undated = needs.pop(None, Decimal(0))
        free = Decimal(capacity["free"])
        available = free if expiry >= capture.as_of_date else Decimal(0)
        required = beyond = Decimal(0)
        first_beyond = exhausted = None
        for day, amount in sorted(needs.items()):
            if day <= expiry:
                required += amount
                if available and not exhausted and required >= available:
                    exhausted = day
            else:
                first_beyond = first_beyond or day
                beyond += amount
        lines.append(
            {
                "part_number": part,
                "stock_unit": capacity["stock_unit"],
                "open_before": capacity["free"],
                "open_after": _amount(free - min(available, required)),
                "risks": [],
                "risk_count": 0,
                "forecast": {
                    "expires": expiry,
                    "issued": capacity["issued"],
                    "reserved": capacity["reserved"],
                    "by_expiry": _amount(required),
                    "uncovered": _amount(max(0, required - available)),
                    "beyond": _amount(beyond),
                    "undated": _amount(undated),
                    "at_risk": _amount(sum(late.values(), Decimal(0))),
                    "exhausted_on": exhausted,
                    "first_beyond": first_beyond,
                },
            }
        )
    return {"business_date": capture.as_of_date, "lines": lines, "basis": {}}


def _change(source, line):
    """Apply only the proposed open balance inside an isolated comparison."""
    remaining = Decimal(line["next_open"])
    if remaining == 0:
        return ()
    if remaining < 0 or not line["next_date"]:
        return None
    ordered = remaining + Decimal(str(source.quantity_received))
    if Decimal(str(float(ordered))) != ordered:
        return None
    return (replace(source, quantity_ordered=float(ordered), available_date=line["next_date"]),)


def compare_purchases(planning, original_supply, connection, query):
    capture = planning.capture()
    if query["kind"] == "agreement":
        if not _stock_units_match(connection, query["capacities"]):
            return None
        return _forecast(planning, capture, query["capacities"])
    result = _compare(planning, capture, original_supply, connection, query)
    if not result and query["kind"] in {"change", "cancel"}:
        # A separate demand check can still be necessary before the next
        # import. Bind that explicit warning to this selection too. It never
        # permits accepting dates for an unmatched PO.
        return {"business_date": capture.as_of_date, "matched": False, "lines": [], "basis": {}}
    return result


def _compare(planning, capture, original_supply, connection, query):
    """Replace matched lines together, then run the same allocator once for the whole proposal."""
    lines = query["lines"]
    if not lines:
        return None
    if not _stock_units_match(connection, [line for line in lines if line.get("addition")]):
        return None
    keys = {line["supply_id"] for line in lines}
    native = {source.supply_id: source for source in original_supply if source.supply_id in keys}
    facts = purchase_facts(connection, (row["part_number"] for row in lines))
    changes = {}
    additions = []
    signatures = {}
    for line in lines:
        key = line["supply_id"]
        if line.get("addition"):
            if query["kind"] != "change" or line["part_number"] not in planning.inventory().view["parts"]:
                return None
            preview = PurchaseSupplySnapshot(key, line["part_number"], 0, 0, None, "OPEN")
            added = _change(preview, line)
            if not added:
                return None
            additions.extend(added)
            continue
        source, fact = native.get(key), facts.get(key)
        if key in changes or not _matches(line, query["supplier_id"], source, fact):
            return None
        signatures[key] = fingerprint(fact)
        if query["kind"] in {"change", "cancel"}:
            changes[key] = _change(source, line)
            if changes[key] is None:
                return None
            continue
        arrivals = line["arrivals"]
        changes[key] = arrival_parts(source, arrivals) if arrivals else (source,)
        if not changes[key]:
            return None
    # Keep each imported line in place, including when a prior accepted
    # schedule already split that one commitment across several dates.
    revised = []
    replaced = set()
    for source in capture.purchase_supply:
        key = source.supply_id.partition(":arrival:")[0]
        if key not in changes:
            revised.append(source)
        elif key not in replaced:
            revised.extend(changes[key])
            replaced.add(key)
    if replaced != changes.keys():
        return None
    revised.extend(additions)
    proposed = plan_inventory(replace(capture, purchase_supply=tuple(revised)))
    roots = {row.demand_id: row for row in capture.demands}
    results = []
    for line in lines:
        part = line["part_number"]
        risks = _changes(roots, planning.inventory(), proposed, part)
        results.append(
            {
                "part_number": part,
                "stock_unit": line["stock_unit"],
                "open_before": line["open_stock"],
                "open_after": line.get("next_open") or line["open_stock"],
                "risk_count": len(risks),
                "risks": risks[:50],
            }
        )
    return {"business_date": capture.as_of_date, "lines": results, "basis": signatures}
