# ADR 004 — Original on-hand and on-order calculation

**Status** · Superseded by [ADR 011](011-configurable-inventory-area-planning.md).

## Historical decision

The first workbook compared material demand for selected assemblies with a simple supply estimate. It combined `ONHAND` and `ONORDER` and allocated that supply once across the selected batch.

```text
estimated supply = ONHAND + ONORDER
remaining requirement = max(0, required quantity − estimated supply)
```

This gave each component an explanation even when a precomputed availability field was stale or covered a different set of orders.

## Why it changed

An open order can arrive after the job needs the part. Some stock may be reserved, excluded by area or already claimed by another requirement. A batch that ignores competing demand can report stock as available twice.

Use [Production Planning](../../python/pcmrp/production_planning.py) for current calculations. The [fictional frame order](../open-source/planning.md) shows why ten units on the shelf can still leave three to build.
