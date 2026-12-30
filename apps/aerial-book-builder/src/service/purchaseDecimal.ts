import { excelDecimal } from './excelDecimal';
import type { ReceiptOrderAmounts } from './generated/types.gen';

export { excelDecimal };

export const orderAmountColumns = [
  'Merchandise subtotal',
  'Freight',
  'Lot charge',
  'Tax',
  'Delivered total',
  'Freight override',
  'Review freight',
  'Related SO or contract',
];

export function orderAmountCells(doc: ReceiptOrderAmounts) {
  return [
    excelDecimal(doc.total),
    excelDecimal(doc.freight),
    excelDecimal(doc.lot_charge),
    excelDecimal(doc.tax),
    excelDecimal(doc.delivered_total),
    excelDecimal(doc.freight_override),
    doc.freight_review == null ? null : doc.freight_review ? 'Yes' : 'No',
    doc.related_document ?? null,
  ];
}
