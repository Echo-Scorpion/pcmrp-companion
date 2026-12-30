# Purchase order and receiving fixtures

This directory contains a native writer for a **detached rehearsal company**, an independent table reader and tests for purchase and receipt history. The public source preview supplies no configured company. Start with the synthetic checks below. They create temporary test tables and need no posting helper.

## Follow one line through an amendment

Suppose one pack contains two stock units. The buyer orders three packs and the receiver takes delivery of one. Moving the promised date must leave the quantities intact. A later quantity increase changes only the outstanding commitment.

| Step | Packs ordered | Packs received | Stock units still due | Stock units added to Stores |
| --- | ---: | ---: | ---: | ---: |
| Issue the order | 3 | 0 | 6 | 0 |
| Receive one pack | 3 | 1 | 4 | 2 |
| Move the expected date | 3 | 1 | 4 | 2 |
| Increase the order to five packs | 5 | 1 | 8 | 2 |
| Close the remaining four packs | 5 | 1 | 0 | 2 |

Closing the balance preserves the original receipt. A final open quantity of zero could also hide an incorrect intermediate change. Compare each step, including the original line identity, receiving document and applicable dates. The [amendment checks](test_order_revisions.py) cover this sequence.

## Run the synthetic comparisons

From the repository root, use Python 3.13 with the project’s test dependencies, including pytest, `dbf` and time zone data for `zoneinfo`.

```sh
python -m pytest -q scripts/purchase-writer/test_order_revisions.py
python -m pytest -q scripts/purchase-writer/test_receipt_qualification.py
python -m pytest -q scripts/purchase-writer/test_reconciliation_properties.py
```

[receipt_tables.py](receipt_tables.py) reads the evidence independently. [receipt_qualification.py](receipt_qualification.py) compares the expected events with the observed rows. [order_revisions.py](order_revisions.py) checks amendments and closure. See the [reconciliation properties](test_reconciliation_properties.py) for examples where a later matching balance must preserve an earlier discrepancy.

## Distinguish the actions

| Action | What should change |
| --- | --- |
| Issue | Assign the order and line identities. Preserve the approved unit, pack ratio, cost and requested date. |
| Amend or close | Keep the line identity and already received quantity. Update the remaining commitment. |
| Receive | Record the receiving document, packing slip, quantity, area and prior stock basis. Identify quantities in purchase units and inventory units explicitly. |
| Accept after inspection | Move accepted units from inspection hold to Stores with a linked transfer. Avoid counting a second delivery. |
| Return | Keep the original receiver. Link the negative receiving record to the original delivery and account for the affected quantity. |
| Correct | Verify that the held receipt is still reversible and its basis unchanged. Reconcile the revised receipt and outstanding quantity together. |

A supplier credit, a replacement request and a new paid order are separate events. An expected replacement alone provides no new incoming supply. Check freight at the order level across partial deliveries. A physical match does not authorize an extra charge or establish a financial posting.

## Compare evidence safely

Start with expected order lines and events recorded independently of the rows being checked. Preserve leading zeros in identifiers. Keep capture identities, observation order and units explicit. For a complete history, retain the relevant purchase, part master, receiving and stock transfer state after each step, including deleted records that reserve identifiers.

A final-state comparison can verify a narrower result when intermediate images are missing. Report exactly what was observed. It cannot reconstruct missing history, prove operator approval or establish accounting effects. Keep source captures and generated records outside the public repository.

## If a reply is lost

Preserve the original operation identity, recorded intent, prior state, journal and any later changes. Reconcile the original attempt against the same isolated company before considering a retry. A similar packing slip, another user’s receipt or a newer revision cannot prove that the original action completed.

The native writer and [recording tests](test_receipt_recording.py) require separate platform and fixture preparation. Never exercise the writer against live records. See [write boundaries](../../docs/decisions/010-pcmrp-coexistence-and-write-boundaries.md) and [purchase supply policy](../../docs/decisions/011-configurable-inventory-area-planning.md).
