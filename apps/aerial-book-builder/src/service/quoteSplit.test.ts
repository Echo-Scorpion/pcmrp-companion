import { expect, it } from 'vitest';
import type { QuoteDetail, QuoteReply } from './generated/types.gen';
import { compareQuoteLine } from './quoteComparison';
import { splitBids, splitPreview } from './quoteSplit';

const reply: QuoteReply = {
  part_number: '007',
  supplier_id: 'A',
  revision: '1',
  recorded_at: '2031-05-01T10:00:00Z',
  currency: 'USD',
  price: '12',
  order_units: '10',
  quoted_total: '120',
  minimum_units: '7',
  price_basis: 'unit',
  units_per_pack: '1',
  freight: '17',
  lot_charge: '0',
  tax_percent: '0',
  discount_percent: '0',
};
const line = { part_number: '007', description: 'Bracket', stock_unit: 'EA', quantity: '10' };
const other: QuoteReply = {
  ...reply,
  supplier_id: 'B',
  price: '21',
  price_basis: 'pack',
  units_per_pack: '3',
  minimum_units: null,
  order_units: '4',
  revision: '2',
  quoted_total: '84',
};
const request: QuoteDetail = {
  request_id: '23',
  created_at: reply.recorded_at,
  lines: [line],
  suppliers: [{ supplier_id: 'A', name: 'First' }],
  replies: [reply],
  supplier_totals: [],
  comparisons: [
    {
      request_id: '24',
      suppliers: [{ supplier_id: 'B', name: 'Second' }],
      line_count: 2,
      lines: [line],
      replies: [other],
    },
  ],
};
const eligible = (edits: Partial<QuoteReply> = {}) =>
  splitBids(
    compareQuoteLine(
      {
        ...request,
        comparisons: [{ ...request.comparisons![0], replies: [{ ...other, ...edits }] }],
      },
      line,
    ).bids,
  );
const [first, second] = eligible();
const a = { bid: first, quantity: '6', freight: '3' };
const b = { bid: second, quantity: '4', freight: '5' };

it('allocates requested stock before independently repricing minimums, packs and freight', () => {
  const review = splitPreview(line, a, b);
  expect(review.remainder).toBe('0');
  expect(review.first).toMatchObject({
    units: '7',
    stock: '7',
    excess: '1',
    amount: '84',
    delivered: '87',
  });
  expect(review.second).toMatchObject({
    units: '2',
    stock: '6',
    excess: '2',
    amount: '42',
    delivered: '47',
  });
  expect(review.input).toEqual({
    supplier_id: 'A',
    freight_override: '3',
    lines: [{ request_id: '23', part_number: '007', reply_revision: '1' }],
    split_award: {
      first_quantity: '6',
      second_quantity: '4',
      second_supplier_id: 'B',
      second_request_id: '24',
      second_reply_revision: '2',
      second_freight: '5',
    },
  });
});

it('reports uncovered stock without counting pack surplus and refuses missing freight or duplicate winners', () => {
  const partial = splitPreview(line, a, { ...b, quantity: '3.5' });
  expect(partial.remainder).toBe('0.5');
  expect(partial.input).toBeUndefined();
  expect(splitPreview(line, a, { ...b, quantity: '5' }).remainder).toBe('-1');
  expect(splitPreview(line, a, { ...b, freight: '' }).input).toBeUndefined();
  expect(splitPreview(line, a, { ...b, bid: first }).input).toBeUndefined();
  expect(splitPreview(line, a, { ...b, freight: '0' }).input).toBeDefined();
  expect(eligible({ award_block: 'specification' })).toHaveLength(1);
  expect(eligible({ valid_until: '2001-01-01' })).toHaveLength(1);
});

it('keeps a separate currency and does not infer unknown charges', () => {
  const bid = eligible({ currency: 'EUR', tax_percent: null })[1];
  const preview = splitPreview(line, a, { ...b, bid });
  expect(preview.second?.delivered).toBeNull();
  expect(preview.second?.amount).toBe('42');
  expect(preview.input).toBeDefined();
});
