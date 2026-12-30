"""Apply accepted arrival dates only to the same independently captured open balance."""

import json
from collections import defaultdict
from dataclasses import replace
from decimal import Decimal
from hashlib import sha256

from .purchase_supply import purchase_identity


def purchase_facts(connection, parts):
    """Read identity evidence once per batch using the existing part index."""
    if not connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_purchase_history'"
    ).fetchone():
        return {}
    numbers = sorted(set(parts))
    matched = {}
    for start in range(0, len(numbers), 400):
        batch = numbers[start : start + 400]
        for record in connection.execute(
            "SELECT po_number,item_number,part_number,supplier_id,unit,stock_unit,ordered,received,"
            "stock_open,due_date,order_date FROM source_purchase_history "
            f"WHERE part_number IN ({','.join('?' for _ in batch)}) AND status IN ('open','partial')",
            batch,
        ):
            key = purchase_identity(record["po_number"], record["item_number"])
            # Never let a duplicate become a match by filtering for the preferred supplier.
            matched[key] = None if key in matched else dict(record)
    return matched


def fingerprint(facts):
    return sha256(json.dumps(facts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def arrival_parts(line, portions):
    """Partition only the remaining stock units. Receipts stay on the native PO."""
    quantities = {portion["day"]: Decimal(portion["quantity"]) for portion in portions}
    if (
        len(quantities) != len(portions)
        or any(value <= 0 or Decimal(str(float(value))) != value for value in quantities.values())
        or sum(quantities.values()) != line.outstanding_quantity
    ):
        return ()
    return tuple(
        replace(
            line,
            supply_id=f"{line.supply_id}:arrival:{day}",
            quantity_ordered=float(quantity),
            quantity_received=0.0,
            available_date=day,
        )
        for day, quantity in sorted(quantities.items())
    )


def scheduled_supply(connection, supplies, accepted):
    if not accepted:
        return supplies
    groups = defaultdict(list)
    for portion in accepted:
        groups[portion["supply_id"]].append(portion)
    facts = purchase_facts(connection, (item["part_number"] for item in accepted))
    result = []
    for line in supplies:
        proposed = groups.get(line.supply_id)
        observed = facts.get(line.supply_id)
        if proposed and observed:
            signature = fingerprint(observed)
            if all(p["basis"] == signature and p["part_number"] == line.part_number for p in proposed):
                parts = arrival_parts(line, proposed)
                if parts:
                    result.extend(parts)
                    continue
        result.append(line)
    return tuple(result)
