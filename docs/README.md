# PCMRP Companion documentation

[Project home](../README.md) · [Glossary](../CONTEXT.md) · [Find the code](#find-the-code) · [Search locally](open-source/documentation.md)

Start with one decision. In [order 100](open-source/planning.md) there are enough seals on order, yet the assembly will finish late. Follow the receipt to the work center to see why, then [change its date](open-source/getting-started.md#run-the-planner) and calculate the result yourself.

## Learn a workflow

| Task | Guide | What you can verify |
| --- | --- | --- |
| Decide whether to buy more | [Plan a sales order](open-source/planning.md) | Stock retained, material allocated, date needed and finite finish |
| Compare two designs | [Read an assembly comparison](open-source/assemblies.md) | Common components and differences in quantity or structure |
| Review an accounting handoff | [Reconcile four documents](open-source/reconciliation.md) | Signed amounts, rounding, references and a repeated document |
| Interpret working terms | [Manufacturing glossary](../CONTEXT.md) | Meanings of a source, a snapshot, a decision and a release |
| Check a teaching example | [Course catalog](analysis/2026-12-25-courses.md) and [workflow register](analysis/2026-12-25-gembadocs-parity.md) | Which examples, tests and observations support each claim |

The examples use fictional inputs or reviewed sample assemblies. Connecting an installation to a site, publishing a package and approving a change to a source record are separate operator decisions.

## Find the code

Read [Architecture](open-source/architecture.md) to identify the active runtime. Several desktop modes share a repository and have different data paths.

| Area | Entry point | Follow it to |
| --- | --- | --- |
| Desktop | [App guide](../apps/aerial-book-builder/README.md) and [startup](../apps/aerial-book-builder/src/main.tsx) | [Service workspace](../apps/aerial-book-builder/src/service/ServiceApp.tsx) or [original desktop](../apps/aerial-book-builder/src/App.tsx) |
| Windows transport | [Tauri routing](../apps/aerial-book-builder/src-tauri/src/remote.rs) | [Native client](../crates/pilot-client/README.md) and [service bridge](../scripts/probes/service-bridge/README.md) |
| Windows workers | [Service and fixture guide](../scripts/service/README.md) | [Recovery selection](../scripts/service/README.md#test-receipt-dates-and-recovery-selection) and [offline compilation](../scripts/service/README.md#prepare-windows-fixtures) |
| Service and pilot APIs | [Contract guide](../contracts/README.md) | [Service routes](../python/book_builder/service/api.py) and [client generation](../scripts/probes/policy-service/README.md) |
| Planning | [Python guide](../python/README.md) and [manufacturing rules](../python/pcmrp/README.md) | [Material timing](../python/book_builder/service/schedule_materials.py) and [finite capacity](../python/book_builder/service/schedule_capacity.py) |
| Source and saved work | [Source publication](../python/book_builder/service/source_publication.py) | [Scenario history](../python/book_builder/service/schedule_repository.py) and [recovery tests](../python/tests/failure_modes/README.md) |
| Engineering | [Record ownership](decisions/010-pcmrp-coexistence-and-write-boundaries.md) | [Release review](../scripts/bom-writer/ProductionRelease.md) and [report limits](decisions/012-bounded-report-work.md) |

## Make a change

1. Read the [roadmap](../ROADMAP.md) and [contribution guide](../CONTRIBUTING.md). Start with a reproducible case.
2. Find the [decision behind the behavior](agents/domain.md) and [run a focused test](open-source/testing.md). For API changes, [compare both generated clients](../contracts/README.md#check-a-change).
3. [Update the guide and build the handbook](open-source/documentation.md). Check [what CI covers](open-source/source-checks.md), [how to review changes](open-source/maintenance.md) and [how release notes work](open-source/releases.md).

For a setup problem or an unexpected result, see [Support](../SUPPORT.md). Send sensitive reports through the [security policy](../SECURITY.md).
