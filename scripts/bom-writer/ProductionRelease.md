# Reviewing an engineering release

[Writer overview](README.md) · [Write boundaries](../../docs/decisions/010-pcmrp-coexistence-and-write-boundaries.md)

In this directory a release means applying an approved engineering change to a specific set of records. Publishing an application version is a separate process. This guide documents the operation contract and recovery questions for code review. It contains no site enrollment or production runbook.

## Match the operation to the approved change

Check the engineering change notice (ECN), source revision, target and affected records together. A request for a narrower operation must never expand its scope because a record is missing.

| Scope | Intended effect |
| --- | --- |
| `existing_bom` | Change components or routing on a populated BOM. |
| `first_bom` | Add the first populated BOM to an existing Assembly master. |
| `new_bom` | Create one Assembly master with its first populated BOM in the same transaction. |
| `create_part` | Create a zero-balance Part or Assembly master. |
| `edit_part` | Change the reviewed description or primary location of an existing master. |
| `edit_part_identity` | Review a stock unit or Part/Assembly status change and any accompanying approved fields. Preserve balances, purchasing terms, historical quantities and existing BOM rows. |
| `convert_first_bom` | Verify the expected Part, change its status to Assembly and save its first populated BOM together. |

The scope names describe distinct paths in the writer. Their availability depends on the target and the approved configuration. Exercising one path cannot establish the others.

## Review evidence

- **Before** — Identify the approved revision and expected source values. Check the operation identity, affected-record list, current source and evidence that recovery is possible.
- **During** — Confirm that the writer compares the source again under its own controls. An unrelated edit, an unexpected existing record or an unavailable table can invalidate the attempt.
- **After** — Compare the saved result with an independent read. Check unchanged fields as carefully as changed ones. A later source refresh must also reflect the intended revision.

## When the outcome is uncertain

Keep the original operation identifier, journal, before and after evidence, and any later edits together. An interrupted reply may follow a completed transaction. Check the recorded attempt and actual records before considering another request.

If the source diverged, return the change for review. If a partial result remains, preserve the evidence and identify the affected records. Validate recovery on an independent copy. Restoring a copy does not confer authority to overwrite a running system.

For synthetic examples, see [journal replay](tests/test_synthetic_journal.py) and [copy recovery](../../python/pilot_tests/test_assembly_copy_recovery_properties.py).
