import Big from 'big.js';
import type { PurchaseLimit, PurchaseOrder, ReceiptEntry } from './generated/types.gen';
import { approvalProblem } from './purchaseProjection';
import { approvalMessage } from './purchasePosting';

function amount(input: string) {
  const text = input.trim();
  return /^\d{1,11}(?:\.\d{1,2})?$/u.test(text) ? Big(text) : null;
}

export type ShipmentCharge = {
  total?: string;
  extra?: string;
  problem?: string;
};

// An invoice names arrivals. Releases and returns reuse the original Receiver.
export function repeatedReceiver(receipts: ReceiptEntry[]) {
  const seen = new Set<string>();
  for (const row of receipts) {
    if (row.operation !== 'receive_po') continue;
    if (seen.has(row.receiver_number)) return row.receiver_number;
    seen.add(row.receiver_number);
  }
}

export function evaluateCharge(
  order: PurchaseOrder,
  slip: string,
  fee: string | null,
  limit?: PurchaseLimit | null,
): ShipmentCharge {
  const terms = order.freight_summary;
  if (!terms)
    return { problem: 'Update the Companion service to review freight before receiving.' };
  if (terms.remaining == null || repeatedReceiver(order.receipts))
    return { problem: 'Ask Purchasing to reconcile previous receiver freight before receiving.' };
  const extra = fee == null ? Big(0) : amount(fee);
  if (!extra || (fee != null && !extra.gt(0)))
    return { problem: 'Enter the additional charge with up to two decimal places.' };
  const total = Big(terms.remaining).plus(extra);
  if (total.gt('999.99'))
    return {
      problem: 'Freight on one receiver cannot exceed 999.99. Check the charge with Purchasing.',
    };
  if (fee == null) return { total: terms.remaining };
  if (
    order.receipts.some(
      (event) =>
        event.operation === 'receive_po' &&
        event.packing_slip.toUpperCase() === slip.trim().toUpperCase(),
    )
  )
    return {
      problem:
        'This slip already has a receiver. Add a fee only on the first line of a new delivery.',
    };
  const warning = approvalProblem(order.document, limit, extra.plus(terms.extra).toFixed());
  if (warning) return { problem: approvalMessage(warning) ?? 'Check the approval limit.' };
  return { total: total.toFixed(2), extra: extra.toFixed(2) };
}

export function invoiceComparison(receivers: ReceiptEntry[], input: string) {
  if (
    !receivers.length ||
    receivers.some((row) => row.operation !== 'receive_po' || row.freight_charged == null) ||
    repeatedReceiver(receivers)
  )
    return {};
  const assigned = receivers.reduce((total, row) => total.plus(row.freight_charged!), Big(0));
  const invoice = amount(input);
  return {
    assigned: assigned.toFixed(2),
    amount: invoice?.toFixed(2),
    difference: invoice?.minus(assigned).toFixed(2),
  };
}
