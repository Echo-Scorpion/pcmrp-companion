import { expect, test } from 'vitest';
import type { MaterialCostChange, MaterialEstimate, PackEstimate } from './generated/types.gen';
import { materialCostTotals, offerIdentity, choiceKey } from './bomMaterialCosts';

const pack: PackEstimate = {
  request_id: '10',
  revision: '2',
  supplier_id: 'V1',
  supplier_name: 'Fixture',
  recorded_date: '2026-12-01',
  valid_until: '2026-12-17',
  currency: 'USD',
  price: '15.23',
  basis: 'pack',
  units_per_pack: '10',
  minimum_units: null,
  discount_percent: '10',
  order_units: '1',
  stock_quantity: '10',
  extra: '6',
  total: '13.707',
  lead_days: 8,
  estimated_date: '2026-12-25',
  days_late: 5,
};
const change: MaterialCostChange = {
  part_number: 'SPECIAL',
  unit: 'EA',
  first_need: '2026-12-20',
  demand: [],
  purchases: [],
  before: { quantity: 0, reasons: [], offers: [] },
  after: { quantity: 4, reasons: [], offers: [pack] },
};
const comparison: MaterialEstimate = {
  action: 'material_estimate',
  as_of: '2026-12-17',
  prices_visible: true,
  warnings: [],
  rows: [
    change,
    {
      ...change,
      part_number: 'STANDARD',
      before: { quantity: 4, reasons: [], offers: [{ ...pack, total: '5.08' }] },
      after: change.before,
    },
  ],
};

test('quoted purchase delta retains decimals and covers removed parts as well as additions', () => {
  expect(materialCostTotals(comparison, {})).toEqual({
    currency: 'USD',
    before: '5.08',
    after: '13.707',
    delta: '8.627',
  });
});

test('multiple offers require a choice, and mixed currency, missing price and unverified structure cannot produce a total', () => {
  const rows = structuredClone(comparison.rows);
  const other = { ...pack, request_id: '12', currency: 'CAD' };
  rows[0].after.offers.push(other);
  const review = { ...comparison, rows };
  expect(materialCostTotals(review, {})).toMatchObject({ issue: expect.stringMatching(/Choose/) });
  const key = choiceKey('SPECIAL', 'after');
  expect(materialCostTotals(review, { [key]: offerIdentity(other) })).toMatchObject({
    issue: expect.stringMatching(/currenc/),
  });
  expect(materialCostTotals(review, { [key]: offerIdentity(pack) })).toMatchObject({
    delta: '8.627',
  });
  rows[0].after.offers = [];
  expect(materialCostTotals(review, {})).toHaveProperty('issue');
  expect(
    materialCostTotals({ ...comparison, warnings: ['One missing parent'] }, {}),
  ).toHaveProperty('issue');
  expect(materialCostTotals({ ...comparison, prices_visible: false }, {})).toHaveProperty('issue');
});
