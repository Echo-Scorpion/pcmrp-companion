"""Independent cash-flow identity for physical units in the canonical material plan.

One ordinary stock item, no subassembly and two competing sales lines. A receipt dedicated
to one order cannot fill the shelf or its neighbor's uncovered balance. Quantities are
expressed in exact thousandths here so the oracle does not reuse production Decimal helpers.
"""

from dataclasses import replace
from decimal import Decimal
from itertools import product
from random import Random

from pcmrp.production_planning import (
    AVAILABLE,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    PurchaseSupplySnapshot,
    plan_inventory,
)

PART = "UNIT-1"
DATE = "2026-01-02"


def snapshot(a, b, ordered, received, minimum, first, second, *, scale=1, maximum=0):
    bins = (("STORES", a), ("PAINT", b), ("REJECT", 88 * scale), ("OTHER", -91 * scale))
    return PlanningSnapshot(
        "synthetic",
        DATE,
        InventoryAreaPolicy(
            "1",
            (
                InventoryAreaRule("STORES", AVAILABLE),
                InventoryAreaRule("PAINT", AVAILABLE),
                InventoryAreaRule("REJECT", "HELD"),
            ),
        ),
        (PartSnapshot(PART, "P", "Test item", 992, minimum / scale, maximum / scale),),
        (),
        tuple(InventoryAreaQuantity(PART, slot, n / scale) for slot, n in bins),
        (
            PurchaseSupplySnapshot("open", PART, ordered / scale, received / scale, DATE, "PARTIAL"),
            PurchaseSupplySnapshot("hold", PART, 102, 0, DATE, "OPEN", held=True),
            PurchaseSupplySnapshot("blanket", PART, 104, 0, DATE, "OPEN", blanket_released=False),
            PurchaseSupplySnapshot("closed", PART, 108, 0, DATE, "CLOSED"),
            PurchaseSupplySnapshot("pegged", PART, 110, 0, DATE, "OPEN", peg_demand_id="other-job"),
        ),
        tuple(
            DemandSnapshot(f"line-{i}", f"order-{i}", PART, demand / scale, DATE)
            for i, demand in enumerate((first, second))
            if demand
        ),
    )


def assert_matches(model, a, b, ordered, received, minimum, first, second, scale):
    row = plan_inventory(model).view["parts"][PART]

    def units(field):
        actual = Decimal(str(row[field])) * scale
        assert actual == actual.to_integral(), (field, actual, model)
        return int(actual)

    stock = a + b
    supply = max(0, ordered - received)
    orders = first + second
    target = orders + minimum
    assert units("order_demand") == orders, model
    assert units("shelf_demand") == minimum, model
    assert units("planning_eligible_on_hand") == stock, model
    assert units("inventory_deficit") == max(0, -stock), model
    assert units("to_make") == max(0, target - stock - supply), model
    assert units("planning_available") == max(0, stock + supply - target), model
    used = min(max(0, stock) + supply, target + max(0, -stock))
    assert units("allocated_supply") == used, model
    assert units("allocated_purchase_supply") == max(0, used - max(0, stock)), model
    assert all(r["supply_id"] not in {"hold", "blanket", "closed", "pegged"} for r in row["evidence"]["allocations"])


def test_two_bins_one_floor_and_competing_orders_conserve_available_units():
    for values in product((-2, 0, 2), (-1, 0, 1), (0, 3), (0, 1, 4), (0, 2), (0, 1), (0, 3)):
        floor = values[4]
        for cap in (0, floor + 15):
            model = snapshot(*values, maximum=cap)
            assert_matches(model, *values, 1)


def test_splitting_orders_or_reordering_bins_cannot_change_a_shared_shortage():
    rng = Random(4636931)
    for _ in range(256):
        args = (rng.randrange(-99999, 99999), rng.randrange(-99999, 99999), *(rng.randrange(100000) for _ in range(5)))
        cap = args[4] + 88000
        model = snapshot(*args, scale=1000, maximum=cap)
        assert_matches(model, *args, 1000)
        single = (*args[:5], args[5] + args[6], 0)
        changed = snapshot(*single, scale=1000)
        reversed_bins = replace(changed, inventory=tuple(reversed(changed.inventory)))
        assert_matches(reversed_bins, *single, 1000)
