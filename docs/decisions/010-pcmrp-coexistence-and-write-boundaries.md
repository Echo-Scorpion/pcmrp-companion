# ADR 010 — Coexistence and write boundaries

**Status** · Accepted. Supersedes [ADR 006](006-read-only-dbf-access.md).

## Which system owns a result?

During coexistence, PCMRP retains **Record Authority** for its master data and transactions. Companion may hold **Decision Authority** for a named planning or document workflow. Companion owns its policies, settings, overrides, drawing matches, print selections, change requests and evidence of their outcomes.

A snapshot is a **Replica**. Normal comparisons read a verified snapshot. A new capability can be evaluated in shadow mode while the current system remains responsible for actual transactions. See the [domain vocabulary](../../CONTEXT.md) for these distinctions.

## Rules for a write-back

A writer may carry out only a named business operation within its explicitly configured scope. A generic table editor cannot establish the right business effects. The design requires an authorized role for each operation. A high-impact or mass change also requires an administrator, an affected-record list, a preview and confirmation.

1. Record the intended change and approval under a durable operation identifier.
2. Compare the expected state with the current source record immediately before writing.
3. Stop a dependent transaction on a conflict. Independent records can be reported separately, with the expected and observed values.
4. Read the result back independently. Keep the before and after evidence, including any incomplete outcome.
5. Reconcile an uncertain response before retrying. Reusing an operation identifier must never apply the same effect twice.

These are design requirements. Each writer needs its own evidence of locking, index integrity, conflict handling and recovery before concurrent use with an active source system. The source preview gives no authorization to run a writer against operational records.

## A balance change is a different transaction

An **Inventory Balance Adjustment** corrects a quantity at a location. A **Material Issue** or **Production Receipt** can also affect work in progress, job history, cost and traceability. If a workflow cannot establish all required effects, keep that transaction with the current authority.

## Transfer of authority

The accepted design uses one **Suite Cutover** after the required capabilities are ready. It calls for a write freeze, a final verified snapshot, a drained change queue, resolved conflicts, reconciled migration and a recorded cutoff. Each transaction begins and ends under the same authority.

After a cutover, preserve the earlier records for read-only recovery and historical use. A return to the previous authority requires stopping new writes and reconciling intervening transactions first. Replacing an application binary alone cannot accomplish that.

Retirement also depends on access to required history, recovery evidence, business acceptance and the agreed observation period. This decision describes the transition criteria. It makes no claim that a transition has taken place.

See [source publication tests](../../python/pilot_tests/test_source_publication.py), [assembly copy recovery](../../python/pilot_tests/test_assembly_copy_recovery_properties.py) and [the engineering writer boundary](../../scripts/bom-writer/README.md).
