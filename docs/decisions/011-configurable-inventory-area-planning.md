# ADR 011 — Inventory areas and purchase supply

**Status** · Accepted. Supersedes [the original availability estimate](004-inventory-calculation.md).

## Decision

Use a versioned inventory policy and a single allocation across competing requirements. Preserve the source quantities and show which claims consumed them. Calculate coverage and delivery risk separately.

### Inventory areas

Identify an area by its stable source slot, `STORES` or `AREA2` through `AREA20`. An imported label can change independently of the slot. Keep quantities signed.

| Classification | Included in total on hand | Eligible for planning |
| --- | --- | --- |
| Available | Yes | Yes |
| Restricted | Yes | No |
| Excluded | No | No |
| Unreviewed | No | No |

During coexistence, Stores remains available. Review new or changed areas before trusting their quantities. A change to active policy requires an impact comparison across inventory, purchasing, reports and books. Record the selected policy and snapshot with the result. Preserve those versions for work already in progress. Activating a policy leaves the source balances untouched.

### Count stock and receipts once

The [planning engine](../../python/pcmrp/production_planning.py) owns the allocation. Start with eligible on-hand stock and eligible open purchases. Account for competing demand, holds, reservations and earlier allocations. Each available unit can cover only one requirement.

- Calculate open supply in inventory units from distinct issued or released purchase lines. Subtract received quantities. Closed or cancelled lines and unreleased blanket quantities provide no new supply. A held balance can remain visible while unavailable for allocation.
- Respect a purchase explicitly assigned to a sales line. Allocate free supply across eligible requirements according to the planning rules and their need dates.
- Reserve a positive stock minimum once for a part across the complete plan. The target can use eligible stock or free purchases. It cannot take a receipt reserved for another order.
- Track a negative eligible balance as a separate deficit. A balance of −2 with no incoming supply requires two units to reach zero. Keep that correction separate from customer demand and minimum stock.
- Preserve a late, missing or overdue delivery date as a warning. An eligible order can cover quantity while leaving a job late or its finish unknown.

### Expand only the uncovered requirement

For each sales line, apply stock and eligible receipts to the unshipped quantity first. Expand the uncovered quantity of a manufactured assembly through its effective bill of materials. Start and end dates are inclusive at the captured business date.

A source item marked Part can still be made in-house. Its reference BOM does not create component demand while the Part flag applies. Keep that distinction separate from the [make-or-buy decision](../../python/pcmrp/sourcing.py).

A negative component entry can offset a positive requirement for the same part within a build, including entries on other branches. An unmatched subtraction cannot create stock or cancel another order’s demand. Keep signed source quantities visible in the evidence. See [build requirements](../../python/pcmrp/bom_requirements.py).

### Keep display and buying decisions separate

Inventory covers the full plan. Reports select order allocations and Book Builder uses the corresponding unit. An individual work order starts with the quantity entered for that order. Changing a screen filter alone must leave the underlying allocations intact.

[Purchase sizing](../../python/pcmrp/purchase_sizing.py) applies supplier units and order terms to an existing shortage. A shortage of seven each can require one pack of ten. The shortage stays seven. A stock maximum is used to check excess from buying terms. It does not automatically raise the replenishment target to that maximum.

## Examples to preserve

| Inputs | Expected decision |
| --- | --- |
| 10 frames, 5 protected, 8 ordered | Build 3. Two seals per new frame require 6 seals. |
| 6 eligible seals arriving three days after need | Keep the allocation and flag lateness. Avoid an automatic second purchase. |
| 24 on hand, 16 required, minimum 10 and maximum 30 | Replenish 2 before any relevant purchasing terms. |

Follow the [worked order](../open-source/planning.md) and compare [area tests](../../python/pilot_tests/test_inventory_areas.py), [supply conservation](../../python/tests/test_eligible_supply_conservation.py) and [purchase sizing tests](../../python/tests/test_purchase_sizing.py).
