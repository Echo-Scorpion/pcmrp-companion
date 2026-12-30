# PCMRP Companion Suite

[Documentation](docs/README.md) · [Getting started](docs/open-source/getting-started.md) · [Source checks](https://github.com/Echo-Scorpion/pcmrp-companion/actions/workflows/checks.yml) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md)

PCMRP Companion helps manufacturing teams decide what to build, what to buy and when an order can finish. It connects inventory, purchase receipts, bills of materials and work center calendars so a planner can trace a delay back to the part that caused it.

**[Source preview](CHANGELOG.md)** · The Windows desktop and service are available as source. The examples run without a Windows installation, business records or a database server. This preview includes no installer or configured site.

[![Order 100 needs eight frames by Wednesday. Five come from stock. The other three need six seals that will arrive three days late.](docs/assets/order-100.svg)](docs/open-source/planning.md)

## Try the order

Ten frames are on hand, but five must stay on the shelf. A purchase already covers the seals for the three new frames. **Would buying six more help?**

Run the [fictional order](python/examples/plan_order.py) with [uv](https://docs.astral.sh/uv/getting-started/installation/) and Python 3.13. The first run installs locked dependencies. Start in the repository root.

```sh
cd python
uv run --locked --extra pilot python -m examples.plan_order
```

```text
Order 100 | 8 frames due 2027-01-06
Frames          5 from stock, 3 to build
Seals           6 required, 6 allocated, 0 to buy
Need seals by   2027-01-05
Receipt         2027-01-08 (3 days late)
Forward finish  2027-01-11
Finite finish   2027-01-11 (5 days late)
```

The bench needs two working days. A Friday delivery means assembly runs Friday and Monday. Another order arriving Friday would leave the finish unchanged. Here is the same result in the planning workspace.

[![Order 100 shows a latest start of January 5, a January 11 finish and a five-day delay while waiting for seals.](docs/assets/bench.png)](docs/open-source/planning.md#assign-the-bench)

Try moving the existing delivery to Tuesday.

```sh
uv run --locked --extra pilot python -m examples.plan_order --receipt 2027-01-05
```

The finish moves to **Wednesday, January 6**. The purchase shortage stays at zero. [Follow the comparison on screen](docs/open-source/planning.md) or [try an undated receipt](docs/open-source/getting-started.md#run-the-planner).

## Explore the suite

| Question | Where to look |
| --- | --- |
| Which order used the remaining stock? | [Inventory, shortages and purchasing rules](docs/decisions/011-configurable-inventory-area-planning.md) |
| Which component or work center sets the finish date? | [Planning walkthrough](docs/open-source/planning.md) |
| How do two assemblies differ? | [Compare 25 de-identified bills of materials](docs/open-source/assemblies.md) |
| Do the amounts match the original documents? | [Reconcile a receipt, credit, invoice and correction](docs/open-source/reconciliation.md) |
| Which revision and drawing belong with a job? | [Production books, reports and work orders](docs/decisions/012-bounded-report-work.md) |
| How do procedures, training and shop-floor tasks fit together? | [Lesson catalog](docs/analysis/2026-12-25-courses.md) and [workflow checks](docs/open-source/source-checks.md) |

Screen availability depends on the runtime, enabled systems and permissions. Planning reads a snapshot. Saving a scenario records a separate decision. A reviewed engineering release can change connected records through an authorized writer. See [who owns each change](docs/decisions/010-pcmrp-coexistence-and-write-boundaries.md).

## Start developing

From the repository root, choose the smallest check for your change.

| You have | Try | What to expect |
| --- | --- | --- |
| Python 3.13, no extra packages | `python scripts/bom_analysis.py --compare A01 A02` | 452 component lines in 21 distinct structures. |
| Node.js 24 and npm | [Run the interface checks](docs/open-source/getting-started.md#check-the-interface) | Render a plan in Node with fictional inputs. |
| Python 3.13 and uv | [Build the searchable handbook](docs/open-source/documentation.md) | Browse guides, source references and decisions locally. |
| An API change to review | [Compare the contracts](contracts/README.md) | Check both Python models and generated TypeScript clients. |

[Architecture](docs/open-source/architecture.md) traces a request through React, Tauri and Python. The [repository map](docs/README.md#find-the-code) points to the desktop, service, native client and tests.

## Contribute or get help

Start with a small example, the decision you expected and what you observed. Use fictional quantities, units and dates. See [Contributing](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md) and [Support](SUPPORT.md). Report sensitive concerns through the [security policy](SECURITY.md).

Project code is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution and third-party terms.
