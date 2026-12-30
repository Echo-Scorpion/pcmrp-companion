# Getting started with a fictional order

[Documentation](../README.md) · [Planning walkthrough](planning.md) · [Testing](testing.md)

Choose one path. None requires a running service, company files, a printer or a Windows desktop. The first dependency install needs registry access or a populated cache.

| Goal | Tools | Start here |
| --- | --- | --- |
| Compare component lists | Python 3.13 or newer | [Assembly example](assemblies.md) |
| Trace four amounts to their documents | Python 3.13 or newer | [Reconciliation example](reconciliation.md) |
| Calculate quantities and finish dates | Python 3.13 and [uv](https://docs.astral.sh/uv/getting-started/installation/) | [Run the planner](#run-the-planner) |
| Inspect the interface fixture or run unit tests | [Node.js 24](https://nodejs.org/) and npm | [Check the interface](#check-the-interface) |
| See the built interface with synthetic data | Node.js 24, npm and Playwright Chromium | [Replay the walkthrough](#replay-the-walkthrough) |
| Search the documentation | A Git checkout, Python 3.13 and uv | [Build the handbook](documentation.md) |

## Get the source

Clone the repository or extract a source archive. Start each section in the folder containing `apps`, `contracts` and `python`. The commands work from a shell such as Bash or PowerShell. On Windows, `py -3.13` can stand in for `python` in the standalone scripts.

```sh
git clone https://github.com/Echo-Scorpion/pcmrp-companion.git
cd pcmrp-companion
```

For published source, choose the tag in the [source changelog](../../CHANGELOG.md) and follow the instructions included with that version. A release archive can predate examples on a development branch.

## Run the planner

The [Python project](../../python/pyproject.toml) uses CPython 3.13. Its Windows printing bridge excludes 3.14. With uv installed, use `uv python install 3.13` if needed. The commands use the [lockfile](../../python/uv.lock) and prepare an isolated environment under `python/.venv`.

```sh
cd python
uv run --locked --extra pilot python -m examples.plan_order
uv run --locked --extra pilot python -m examples.plan_order --receipt 2027-01-05
uv run --locked --extra pilot python -m examples.plan_order --receipt unknown
uv run --locked --extra pilot python -m examples.plan_order --unassigned
```

Every run starts with eight frames due Wednesday, January 6, 2027. Five come from stock. Three need building. Six seals are already on order.

| Change | Forward finish | Finite finish | What a planner learns |
| --- | --- | --- | --- |
| Friday receipt, weekday bench | Jan 11 | Jan 11 | A three-day material delay crosses a weekend. |
| Tuesday receipt | Jan 6 | Jan 6 | A delivery on the need date lets the two-day job finish on time. |
| Unknown arrival | Unknown | Unknown | The quantity is covered. The date is unresolved. |
| No assigned bench | Jan 11 | Unknown | Material timing alone cannot confirm capacity. |

The [example](../../python/examples/plan_order.py) supplies the source records, a two-seal bill of materials, a partially received purchase and a one-slot bench. It creates purchase terms in memory, switches SQLite to query-only mode and calls the same [scheduler](../../python/book_builder/service/schedule_materials.py) used for a comparison. The `pilot` extra supplies dependencies. It starts no pilot service.

To check the calculation and confirm that inventory stays unchanged, continue in `python`.

```sh
uv run --locked --extra pilot --extra dev --group dev python -m pytest -q pilot_tests/test_schedule_materials.py -k shelf_is_reserved_once
```

Expect one selected test to pass. The [material assertions](../../python/pilot_tests/test_schedule_materials.py) check that the receipt covers all six seals once. The [example tests](../../python/pilot_tests/test_planning_example.py) also compare the default command output with the project README.

## Check the interface

Use [Node.js 24](../../apps/aerial-book-builder/.nvmrc). Inspect the [TypeScript fixture](../../apps/aerial-book-builder/tests/fixtures/planningScenario.ts) before installing anything. This prints prepared inputs and results using Node's TypeScript support.

```sh
cd apps/aerial-book-builder
node -e "import('./tests/fixtures/planningScenario.ts').then(({planningScenario}) => console.table(planningScenario.projection.lines, ['part_number','gross','shortage','action']))"
```

| part_number | gross | shortage | action |
| --- | ---: | ---: | --- |
| FRAME | 8 | 3 | make |
| SEAL | 6 | 0 | covered |

Stay in the app directory. Use a fresh checkout because `npm ci` replaces the local dependency directory.

```sh
npm ci
npm run test:unit -- src/service/planningCapacity.test.ts --maxWorkers=1
npm run test:unit -- src/service/productionPlanning.test.ts -t "shows the dated comparison" --maxWorkers=1
```

The first test command runs seven scheduling tests. The second selects one [rendering test](../../apps/aerial-book-builder/src/service/productionPlanning.test.ts). It checks the Friday receipt, the three-day delay and whether the purchasing control is visible. The fixture starts without an assigned bench, so **Finite finish** should be **Unknown**. Vitest renders the components in Node.

## Replay the walkthrough

Start in `apps/aerial-book-builder` after `npm ci`. Install Playwright's Chromium once. On a minimal Linux system, the browser may also need [system libraries](https://playwright.dev/docs/browsers#install-system-dependencies).

```sh
npx playwright install chromium
npm run build
npm run test:walkthrough
```

The [browser test](../../apps/aerial-book-builder/tests/e2e/planningWalkthroughCases.ts) opens the built React workspace on a fresh loopback server. It selects order 100, inspects its purchase receipt and assigns a weekday bench. The [guide fixture](../../apps/aerial-book-builder/tests/e2e/planningGuideFixture.ts) supplies fixed responses at the native boundary. The [Python example](#run-the-planner) calculates the dates independently.

Expect one passing test and four images under `tmp/source-walkthrough/` at the repository root. Run `npm run test:walkthrough -- --headed` on a machine with a display to watch the steps. See the [illustrated order](planning.md) for what to look for.

## When setup fails

| Symptom | What to check |
| --- | --- |
| Node rejects the TypeScript fixture | Check `node --version` and the working directory. It must contain `package.json` and `tests/fixtures`. |
| Vitest finds no matching test | Run from the app directory. The test lives under `src/service`. A run with zero selected cases needs investigation. |
| Python cannot import the example | Run in `python`, check `uv python find 3.13` and keep `--extra pilot`. Use the committed lockfile. |
| Chromium is missing | Install it with the app's locked Playwright version. To try a compatible existing Chromium, set `COMPANION_RECORDING_BROWSER` to its executable for this check only. |
| The walkthrough port is busy | Choose a free loopback port with `COMPANION_GUIDE_PORT`. The default is 1463. The test refuses to reuse a running server. |
| A Vite preview has no inventory | A browser alone has no desktop bridge. Use the isolated walkthrough for the service interface. |

See [Support](../../SUPPORT.md) for a reproducible report. For the runtime modes, see [Architecture](architecture.md).
