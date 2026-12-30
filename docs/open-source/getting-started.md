# Getting started with a fictional order

[Project overview](../../README.md) · [Planning walkthrough](planning.md) · [Testing](testing.md)

Use a fresh checkout or an extracted source archive of `Echo-Scorpion/pcmrp-companion`. Start in the directory containing `apps` and `python`. The examples use fictional records. Leave company files, database connections, printer settings and deployment credentials out of the checkout.

The commands below follow the checked-in manifests and tests. The results are the assertions to expect. A successful run on your platform is the confirmation.

## Inspect the data

Use Node.js 24, the version recorded in [.nvmrc](../../apps/aerial-book-builder/.nvmrc). From the repository root, print a few fields from the [TypeScript fixture](../../apps/aerial-book-builder/tests/fixtures/planningScenario.ts). This uses Node’s built-in TypeScript support.

```sh
cd apps/aerial-book-builder
node -e "import('./tests/fixtures/planningScenario.ts').then(({planningScenario}) => console.table(planningScenario.projection.lines, ['part_number','gross','shortage','action']))"
```

| part_number | gross | shortage | action |
| --- | ---: | ---: | --- |
| FRAME | 8 | 3 | make |
| SEAL | 6 | 0 | covered |

The table prints a prepared example. To see why the engine proposes three frames and no extra seals, use the [Python check](#calculate-the-material-requirement).

## Check the interface

Stay in `apps/aerial-book-builder`. The first install needs access to the npm registry or an existing package cache. Use a fresh checkout because `npm ci` replaces the local dependency directory.

```sh
npm ci
npm run test:unit -- src/service/planningCapacity.test.ts --maxWorkers=1
npm run test:unit -- src/service/productionPlanning.test.ts -t "shows the dated comparison" --maxWorkers=1
```

The first command after installation runs seven scheduling tests. The second selects one [rendering test](../../apps/aerial-book-builder/src/service/productionPlanning.test.ts). It checks that the planner sees six units, a Friday receipt and a three-day delay on the seal line. The receipt control is hidden when purchasing access is unavailable.

Vitest renders the components to markup in Node. No desktop window opens. An unknown finite finish is expected here because the interface fixture has no assigned work center.

## Calculate the material requirement

Use a new shell at the repository root. This optional path needs Python **3.13** and `uv`. The [Python project](../../python/pyproject.toml) excludes 3.14 because of the Windows printing bridge. The command below uses the [lockfile](../../python/uv.lock) and the service and test dependencies. The first run may download packages and prepare a local virtual environment.

```sh
cd python
uv run --locked --extra pilot --extra dev --group dev python -m pytest -q pilot_tests/test_schedule_materials.py -k shelf_is_reserved_once
```

Expect one selected test to pass. The [test source](../../python/pilot_tests/test_schedule_materials.py) defines the demand, the bill of materials, a partially received purchase and a work center. It builds its order terms in an in-memory SQLite database. It needs no external database, live service or DBF export.

Read the assertions in this order.

1. Of ten frames, five stay on the shelf. Eight required leaves three to build.
2. The open balance on the seal purchase is nine ordered less three received. Those six cover the remaining work.
3. The seals arrive January 8, three days after they are needed. The bench can finish January 11.
4. The inventory calculation is identical before and after the comparison.

## When setup fails

| Symptom | What to check |
| --- | --- |
| Node rejects the TypeScript fixture | Run `node --version` and use Node 24. Check that the current directory contains `package.json` and `tests/fixtures`. |
| Vitest finds no matching test | Run from the app directory. The test lives under `src/service`. The imported example lives under `tests/fixtures`. |
| The Python environment cannot resolve | Check that `uv` can select CPython 3.13 and read the committed lockfile. Report the first resolution error before changing dependency pins. |
| A browser preview has no inventory | Vite alone provides frontend assets. The application’s data-backed screens require a desktop runtime and a configured data source. Use the fixture for an independent first check. |

For the distinction between desktop, service and practice builds, see [Architecture](architecture.md). For a larger change, choose the next checks in [Testing](testing.md).
