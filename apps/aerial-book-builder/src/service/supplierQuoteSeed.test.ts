import { expect, test } from 'vitest';
import { quoteSeedFromRow } from './supplierQuoteSeed';

const row = {
  partno: 'WASHER',
  descript: 'Washer',
  to_make: 7,
  purchase_sizing: {
    status: 'sized' as const,
    purchase_unit: 'PK',
    purchase_quantity: 1,
    stock_unit: 'EA',
    stock_per_purchase_unit: 10,
    rounded_stock_quantity: 10,
    order_multiple_stock: 10,
    source: 'pcmrp_purchase_package' as const,
    review_reasons: [],
  },
};

test('the quote requests the stock shortage and shows the plan’s rounded buy separately', () => {
  expect(quoteSeedFromRow(row)).toMatchObject({
    part: 'WASHER',
    quantity: '7',
    unit: 'EA',
    fromMrp: true,
    planningHint: 'At selection · 7 EA short · Suggested buy 1 PK (10 EA)',
  });
  expect(
    quoteSeedFromRow({
      ...row,
      purchase_sizing: { ...row.purchase_sizing, status: 'review_units' },
    }).planningHint,
  ).toBeUndefined();
  expect(quoteSeedFromRow({ ...row, to_make: 0 })).toMatchObject({
    quantity: undefined,
    fromMrp: false,
    planningHint: undefined,
  });
});
