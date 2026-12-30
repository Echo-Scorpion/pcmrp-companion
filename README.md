# PCMRP Companion Suite

PCMRP Companion helps manufacturing teams trace an order through inventory, purchasing, engineering and production. Planners can compare schedules against a snapshot of the source records and save scenarios separately.

**Can we finish eight frames by Wednesday?** Ten frames are on the shelf, but five must stay in reserve. Building the other three takes six seals. A purchase order covers all six, and they arrive on Friday. The buyer needs to check the delivery date before placing another order. The planner needs a new finish estimate.

[Follow the order from shelf to schedule](docs/open-source/planning.md) or [run the example checks](docs/open-source/getting-started.md).

**Source preview** · This preview includes application code, fictional planning exercises and an assembly example derived from real data. It includes no desktop installer or configured business environment.

## What you can explore

| Question | Start here |
| --- | --- |
| Which parts are short after existing stock and supply are applied? | Inventory, Shortages and Purchasing MRP |
| Which receipt or work center sets the finish date? | Planning and Lead Times |
| How do supplier terms compare, and what is still on order? | Supplier Quotes and Purchase orders |
| Where is a component used, and what changes if it is replaced? | Parts, BOM Editor, Bulk Changes and engineering change notices |
| What information should travel with a job? | Book Builder, Production Reports, Work Orders and Drawings |

The available screens depend on the application mode, enabled systems and user permissions. A planning comparison can explain a delay without sending a purchase order, dispatching a job or revising a customer commitment. Separate workflows, such as an authorized bill of materials release, can update connected systems.

## Compare real assembly structures

[Explore 25 de-identified bills of materials](docs/open-source/assemblies.md) with Python 3.13 or newer. The example preserves all 452 component lines. It replaces serials and part IDs with stable labels. No additional packages are required.

~~~sh
python scripts/bom_analysis.py --compare A01 A02
~~~

Expect 21 distinct structures. A01 contains three components absent from A02. A02 contains four absent from A01. Try A17 and A23 to see a matching pair.

## Try a focused check

The Windows desktop pairs React and TypeScript with a Rust host built on Tauri. Python handles planning, and the shared service stores decisions in PostgreSQL.

For a first check, start at the repository root with **Node.js 24 and npm**. The test runs in Node with fictional data and needs no running service, database, Windows desktop or customer files.

```sh
cd apps/aerial-book-builder
npm ci
npm run test:unit -- src/service/planningCapacity.test.ts --maxWorkers=1
```

Expect seven tests covering release order, dependencies, calendar closures, reservations and scheduling controls. The [developer guide](docs/open-source/getting-started.md) also shows how to check the actual material calculation in Python. Desktop installation is a separate process.

## Documentation

| Guide | What it covers |
| --- | --- |
| [Planning an order](docs/open-source/planning.md) | Read the numbers, spot a late receipt and distinguish a preview from a decision. |
| [Getting started](docs/open-source/getting-started.md) | Set up a small development environment and reproduce the fictional example. |
| [Architecture](docs/open-source/architecture.md) | Follow a request from React through Tauri to Python and identify where records live. |
| [Testing](docs/open-source/testing.md) | Choose checks for a change and understand the limits of each result. |
| [Source checks](docs/open-source/source-checks.md) | Understand the public test jobs, workflow coverage and platform limits. |
| [Maintaining releases](docs/open-source/releases.md) | Prepare release notes, verify a candidate and document what was shipped. |

## Contributing

A useful first contribution is a small fictional case that exposes a planning mistake. Include the quantity, unit, dates, expected decision and the check that reproduces it. Keep business records, site settings and credentials out of examples and reports.

See [Contributing](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). For a sensitive report, follow the [security policy](SECURITY.md).

## License

Project code is licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for attribution. Third-party components retain their respective licenses.
