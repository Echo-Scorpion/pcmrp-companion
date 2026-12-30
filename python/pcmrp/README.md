# Shared manufacturing data and planning rules

The `pcmrp` package reads source tables, builds snapshots and calculates requirements for desktop and service callers. The [worked order](../../docs/open-source/planning.md) illustrates how stock, a protected minimum and a late receipt affect a schedule.

| Task | Starting point |
| --- | --- |
| Read source tables or query a snapshot | [DBF reader](reader.py), [snapshot](snapshot.py), [snapshot reader](snapshot_reader.py) |
| Understand a part or work order type | [Models](models.py), [classification](classifier.py), [shipout rules](shipout.py) |
| Expand a bill of materials | [Build requirements](bom_requirements.py) |
| Apply supply to competing requirements | [Planning inputs](planning_inputs.py), [production planning](production_planning.py) |
| Interpret purchase quantities and units | [Supply](purchase_supply.py), [sizing](purchase_sizing.py), [units](purchase_units.py) |
| Locate Companion-owned state | [Local database](db.py), [PostgreSQL adapter](postgres.py) |

## Keep quantities explainable

Trace a requested quantity to the exact demand, stock allocation and eligible receipt. Reuse the planning result for reports and scheduling. Summing on-hand and on-order columns in a new caller would lose the reservation and allocation evidence.

The source reader leaves DBF records unchanged. Companion stores its own settings and observations separately. See the [write boundaries](../../docs/decisions/010-pcmrp-coexistence-and-write-boundaries.md) for the distinction between a preview and an authorized release.

The [getting-started guide](../../docs/open-source/getting-started.md) runs the [synthetic material test](../pilot_tests/test_schedule_materials.py) with an in-memory database.
