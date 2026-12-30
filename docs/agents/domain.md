# Domain documentation

Start with the [project vocabulary](../../CONTEXT.md) and the [fictional planning example](../open-source/planning.md). Use the same terms in tests, user-facing messages and issue descriptions.

## Find a decision

| Question | Decision |
| --- | --- |
| Which process owns a request? | [Desktop host](../decisions/001-tauri-over-electron.md), [sidecar](../decisions/002-python-sidecar-architecture.md) and [IPC](../decisions/003-json-rpc-over-stdio.md) |
| Where does a lookup read its records? | [Local snapshots](../decisions/007-sqlite-snapshot.md) and [reader composition](../decisions/008-composition-pattern.md) |
| What determines a work order type? | [Classification](../decisions/005-ticket-classification.md) and [part types](../decisions/009-part-type-registry.md) |
| Who may change a record? | [Write boundaries](../decisions/010-pcmrp-coexistence-and-write-boundaries.md) |
| How much should be made or bought? | [Inventory areas and supply](../decisions/011-configurable-inventory-area-planning.md) |
| How are report attempts bounded? | [Report and document work](../decisions/012-bounded-report-work.md) |

Two earlier decisions document historical behavior. For [the original availability formula](../decisions/004-inventory-calculation.md), read [011](../decisions/011-configurable-inventory-area-planning.md) before implementing a new calculation. For [the original DBF restriction](../decisions/006-read-only-dbf-access.md), use [010](../decisions/010-pcmrp-coexistence-and-write-boundaries.md) to distinguish snapshot reads from authorized release workflows.

When source behavior and a decision differ, name the affected operation and give a small example. Identify which version or mode you checked. If the proposed change alters a decision, explain the tradeoff and update the relevant tests and documentation together.
