import Big from 'big.js';
import type { HeldReceipt, PurchaseOrderLine } from './generated/types.gen';
import { quoteDecimal } from './supplierQuoteSeed';

type Movement = 'receive_po' | 'accept_receipt' | 'reject_receipt' | 'correct_receipt';
type Units = Pick<PurchaseOrderLine, 'stock_unit' | 'purchase_unit' | 'units_per_purchase'>;

export const manualDraft =
  'A manual supplier can be used for a draft only. Link this supplier and each part in pc/MRP, then start an order from the linked supplier’s reply.';

export function manualSupplier(supplier: string) {
  return supplier.toLowerCase().startsWith('manual:');
}

export function sellerProblem(
  supplier: string,
  lines: readonly (Units & Pick<PurchaseOrderLine, 'part_number' | 'catalog'>)[],
) {
  if (manualSupplier(supplier)) return manualDraft;
  for (const line of lines) {
    // A freshly added reply has no link until the service reads the selected catalog.
    const catalog = line.catalog;
    if (!catalog) continue;
    const ratio = catalog.stock_per_purchase_unit;
    const unit = catalog.purchase_unit;
    if (!ratio && !unit) continue;
    if (!ratio || !unit)
      return line.part_number + ' needs a verified purchase unit and conversion in pc/MRP.';
    if (unit !== line.purchase_unit || !Big(ratio).eq(line.units_per_purchase))
      return (
        line.part_number +
        ' uses ' +
        ratio +
        ' ' +
        line.stock_unit +
        ' per ' +
        unit +
        ' in pc/MRP. Confirm the purchase unit and pack quantity before approval.'
      );
  }
  return null;
}

export function correctionReason(block: HeldReceipt['correction_block']) {
  switch (block) {
    case 'hold_processed':
      return 'Correction unavailable. Part of this receipt was already processed.';
    case 'later_receipt':
      return 'Correction unavailable. A newer receipt exists for this part.';
    case 'minimum_quantity':
      return 'Correction unavailable. This is the smallest quantity pc/MRP can record.';
    default:
      return null;
  }
}

export function initialReceiptQuantity(action: Movement, maximum: string) {
  return action === 'correct_receipt' ? '' : maximum;
}

export function receiptProblem(action: Movement, quantity: string, maximum: string, line: Units) {
  const value = quoteDecimal(quantity, true);
  const correction = action === 'correct_receipt';
  if (!value || (correction ? Big(value).gte(maximum) : Big(value).gt(maximum)))
    return (
      'Enter a positive quantity ' +
      (correction ? 'less than ' : 'up to ') +
      maximum +
      ' ' +
      line.stock_unit +
      '.'
    );
  const scaled = Big(value).times(1000);
  if (Big(value).gte(10_000_000)) return 'Enter fewer than 10 million ' + line.stock_unit + '.';
  if (!scaled.mod(1).eq(0)) return 'Use up to three decimal places for ' + line.stock_unit + '.';
  if (action === 'accept_receipt') return null;
  const ratio = Big(line.units_per_purchase);
  if (Big(value).gte(ratio.times(10_000_000)))
    return 'Enter fewer than 10 million ' + line.purchase_unit + '.';
  if (!scaled.mod(ratio).eq(0))
    return (
      'Use a quantity that converts exactly to ' +
      line.purchase_unit +
      ' with at most three decimals. Each ' +
      line.purchase_unit +
      ' contains ' +
      line.units_per_purchase +
      ' ' +
      line.stock_unit +
      '.'
    );
  return null;
}
