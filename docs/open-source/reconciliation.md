# Reconcile four documents before posting

[Documentation](../README.md) · [Example code](../../scripts/reconcile_example.py) · [Review question #14](https://github.com/Echo-Scorpion/pcmrp-companion/issues/14)

Can a reviewer trace every cent back to one document? This exercise uses four fictional documents and one repeated delivery of a supplier credit. It calculates two control totals in memory. It creates no journal, invoice, payment or connection to an accounting system.

## Trace the references

Three units arrive against purchase line `PO-47/1`. The supplier credits one. Separately, shipment line `SHIP-52/1` was invoiced for three units and corrected by one. Keep the purchase and sales sides separate.

| Document | Activity | Calculation in USD | Rounded amount | Adjusts |
| --- | --- | ---: | ---: | --- |
| Receipt R-11 | PO-47/1 | 3 × 4.125 | +12.38 | — |
| Supplier credit SC-12 | PO-47/1 | −1 × 4.125 | −4.13 | R-11 |
| Customer invoice I-21 | SHIP-52/1 | 3 × 9.995 | +29.99 | — |
| Correction CR-22 | SHIP-52/1 | −1 × 9.995 | −10.00 | I-21 |

Use Python 3.13 or newer in the repository root. The script needs only the standard library and accepts no external records.

```sh
python scripts/reconcile_example.py
```

```text
R-11 PO-47/1 +12.38
SC-12 PO-47/1 -4.13 against R-11
I-21 SHIP-52/1 +29.99
CR-22 SHIP-52/1 -10.00 against I-21
SC-12 replay ignored
PO-47/1 total USD 8.25
SHIP-52/1 total USD 19.99
```

The purchase documents net to **$8.25**. The customer documents net to **$19.99**. The repeated credit adds nothing. Both originals remain visible beside their adjustments.

## Policy choices in this exercise

- Each document has one line and a unique reference. The original arrives before any adjustment. Amounts use decimal arithmetic and round to cents on each document, with exact halves rounded away from zero.
- Signs describe increases and reductions to each activity. The two totals serve different purposes. Neither identifies a ledger account or a debit or credit entry.
- The example omits tax, freight, currency conversion, payment terms and valuation rules. A finance owner would need to choose those policies and the point of recognition before considering posting.

## Investigate a difference

| Observation | What to check |
| --- | --- |
| PO total is $4.12 | Subtracting SC-12 twice produces this result. Match the original reference and contents before counting a retry. |
| A second SC-12 says two units | The reference was reused with different contents. The example stops before returning totals. Investigate the change and retain the original. |
| CR-22 points to a receipt or an unknown invoice | The original must exist under the same activity. Stop and resolve the reference. |
| A source uses another rounding policy | Compare unrounded amounts first. Two separate lines of $4.125 would round to $8.26 individually or $8.25 together. Agree on the rule before treating a cent as a discrepancy. |

The [source tests](../../scripts/quality/public_source.py) check the printed example, a replay, a conflicting copy and invalid references. They do not establish approval, matching across systems or recovery after a real submission.
