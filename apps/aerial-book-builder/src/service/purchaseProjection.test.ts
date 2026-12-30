import { describe, expect, it } from 'vitest';
import { compareQuoteLine } from './quoteComparison';
import { proposalChanges } from './purchaseChanges';
import { excelDecimal, quoteWorkbook } from './purchaseWorkbook';
import {
  unitPrice,
  purchasingBalance,
  approvalProblem,
  bestBasket,
  offerPreview,
  currentReply,
  bestReply,
  draftRows,
  orderInput,
  prices,
  quoteAward,
} from './purchaseProjection';
import { replyFields, replyLine, sharedReplyFields, zeroBlankCharges } from './quoteTerms';
import type { QuoteDetail, QuoteReply } from './generated/types.gen';

it('distinguishes a closed balance from unknown or excluded incoming stock', () => {
  const closed = { status: 'closed', stock_open: '0', stock_unit: 'EA' } as const;
  expect(purchasingBalance(closed)).toBe('Closed · 0 EA open');
  expect(purchasingBalance({ ...closed, status: 'fulfilled' })).toBe('Received · 0 EA open');
  expect(purchasingBalance({ ...closed, stock_open: null })).toBe('Closed');
  expect(purchasingBalance({ ...closed, status: 'partial', stock_open: '7' })).toBe('7 EA open');
  expect(purchasingBalance({ ...closed, status: 'excluded', stock_open: null })).toBe(
    'Check source',
  );
});

const quote: QuoteReply = {
  part_number: '001',
  supplier_id: 'V1',
  price: '0.000001',
  units_per_pack: '5',
  price_basis: 'pack',
  recorded_at: '2026-12-03T09:00:00Z',
  currency: 'USD',
  order_units: '2',
  quoted_total: '0.000002',
  tax_percent: '0',
  discount_percent: '0',
  freight: '0',
  lot_charge: '0',
  valid_until: '2030-06-15',
  revision: '1',
};
const source: QuoteDetail = {
  request_id: '77',
  created_at: quote.recorded_at,
  lines: [{ part_number: '001', description: 'Part', quantity: '7', stock_unit: 'EA' }],
  suppliers: [{ supplier_id: 'V1', name: 'First' }],
  replies: [quote],
  supplier_totals: [],
};
describe('purchase previews', () => {
  it('compares only common lines across requests and preserves each source in the workbook', () => {
    const other = { ...quote, supplier_id: 'V3', price: '0.10', quoted_total: '0.20' };
    const competing = {
      request_id: '78',
      suppliers: [{ supplier_id: 'V3', name: 'Third' }],
      lines: source.lines,
      line_count: 2,
      replies: [other],
    };
    const compare = (edits = {}) =>
      compareQuoteLine(
        { ...source, comparisons: [{ ...competing, ...edits }] },
        source.lines[0],
        '2029-01-01',
      );
    expect(compare().lowest).toBe(quote);
    expect(compare({ replies: [{ ...other, freight: '7' }] }).lowest).toBeUndefined();
    expect(compare({ replies: [{ ...other, currency: 'CAD' }] }).lowest).toBeUndefined();
    expect(compare({ lines: [{ ...source.lines[0], quantity: '8' }] }).lowest).toBeUndefined();
    expect(compare({ lines: [{ ...source.lines[0], stock_unit: 'FT' }] }).lowest).toBeUndefined();
    expect(compare({ lines: [{ ...source.lines[0], part_number: '002' }] }).bids).toHaveLength(1);
    const request = { ...source, comparisons: [competing] };
    expect(quoteWorkbook(request).sheets[0].rows.map((row) => [row[0], row[1], row[5]])).toEqual([
      ['77', '001', 'V1'],
      ['78', '001', 'V3'],
    ]);
  });
  it('checks the full landed commitment against the individual approval limit without rounding', () => {
    const order = { currency: 'USD', delivered_total: '100', freight_review: false };
    const cap = { amount: '100.00', currency: 'USD' };
    expect(approvalProblem(order, cap)).toBeNull();
    expect(approvalProblem({ ...order, delivered_total: '100.001' }, cap)).toBe(
      'above_approval_limit',
    );
    expect(approvalProblem({ ...order, currency: 'EUR' }, cap)).toBe('approval_currency');
    expect(approvalProblem({ ...order, delivered_total: null }, cap)).toBe(
      'approval_total_unknown',
    );
    expect(approvalProblem({ ...order, freight_review: true }, cap)).toBe('approval_total_unknown');
    expect(approvalProblem({ ...order, delivered_total: null }, null)).toBeNull();
  });
  it('exports the actual stock coverage and delivered comparison without allocating shared charges', () => {
    const offer = {
      ...quote,
      price: '30',
      units_per_pack: '10',
      order_units: '1',
      quoted_total: '30',
      freight: '8',
    };
    const competing = {
      request_id: '78',
      suppliers: [{ supplier_id: 'V3', name: 'Third' }],
      lines: source.lines,
      line_count: 2,
      replies: [
        { ...offer, supplier_id: 'V3', order_units: '2', minimum_units: '2', quoted_total: '60' },
      ],
    };
    const request = { ...source, replies: [offer], comparisons: [competing] };
    const sheet = quoteWorkbook(request).sheets[0];
    expect(sheet.columns.slice(-4)).toEqual([
      'Stock quantity',
      'Excess stock',
      'Delivered line total',
      'Delivery cost review',
    ]);
    expect(sheet.rows[0].slice(-4)).toEqual([10, 3, 38, null]);
    expect(sheet.rows[1].slice(-4)).toEqual([20, 13, null, 'Shared RFQ charges']);
    const incomplete = quoteWorkbook({ ...source, replies: [{ ...offer, freight: null }] });
    expect(incomplete.sheets[0].rows[0].slice(-4)).toEqual([10, 3, null, 'Missing charges']);
    const small = {
      ...offer,
      price: '0',
      quoted_total: '0',
      freight: '0',
      units_per_pack: '7.000001',
    };
    const zero = quoteWorkbook({ ...source, replies: [small] });
    expect(zero.sheets[0].rows[0].slice(-4)).toEqual([7.000001, 0.000001, 0, null]);
  });
  it('compares a delivered total once and never invents missing charges or pack minima', () => {
    const pack = {
      ...quote,
      price: '30',
      units_per_pack: '10',
      order_units: '1',
      quoted_total: '30',
      freight: '8',
    };
    const each: QuoteReply = {
      ...quote,
      supplier_id: 'V2',
      price: '4.50',
      units_per_pack: '1',
      order_units: '7',
      quoted_total: '31.50',
      price_basis: 'unit',
    };
    const replies = [pack, each];
    expect(bestReply(pack, replies, '2029-06-01')).toBe(false);
    expect(bestReply(each, replies, '2029-06-01')).toBe(true);
    expect(bestReply(each, [{ ...pack, freight: null }, each], '2029-06-01')).toBe(false);
    expect(bestReply(each, [{ ...pack, tax_percent: undefined }, each], '2029-06-01')).toBe(false);
    expect(bestReply(each, [{ ...pack, discount_percent: undefined }, each], '2029-06-01')).toBe(
      false,
    );
    expect(bestReply(each, [{ ...pack, lot_charge: null }, each], '2029-06-01')).toBe(false);
    // Freight can apply to an entire basket. Do not charge it per part.
    expect(bestReply(each, replies, '2029-06-01', 2)).toBe(false);
    const offer = { ...pack, minimum_units: '2', discount_percent: '10', tax_percent: '5' };
    const [line] = draftRows({ ...source, replies: [offer] }, 'V1');
    expect(prices(line, '1')).toBeNull();
    expect(prices(line, '2')).toEqual({ amount: '54', stock: '20' });
    expect(unitPrice(offer)).toBe('2.70 USD');
  });
  it('compares full pack totals only within the same part, currency and validity date', () => {
    const other = { ...quote, supplier_id: 'V2', quoted_total: '0.000003' };
    expect(currentReply(quote, '2030-06-15')).toBe(true);
    expect(currentReply(quote, '2030-06-16')).toBe(false);
    expect(bestReply(quote, [quote, other], '2029-12-01')).toBe(true);
    expect(bestReply(quote, [quote, { ...other, currency: 'EUR' }], '2029-12-01')).toBe(false);
    expect(bestReply(quote, [quote, { ...other, part_number: 'OTHER' }], '2029-12-01')).toBe(false);
    expect(bestReply(quote, [quote, { ...other, valid_until: '2021-01-01' }], '2029-12-01')).toBe(
      false,
    );
  });
  it('exports RFQ lines as text IDs and distinguishes missing quotes from a quoted zero', () => {
    const workbook = quoteWorkbook({
      ...source,
      suppliers: [...source.suppliers, { supplier_id: '002', name: 'Second' }],
    });
    const rows = workbook.sheets[0].rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('001');
    expect(rows[0]).toContain(0.000001);
    expect(rows[1]).toContain('Awaiting quote');
    expect(rows[1]).not.toContain(0);
    expect(excelDecimal('888888888888.123456')).toBe('888888888888.123456');
    expect(excelDecimal('0')).toBe(0);
    expect(excelDecimal(null)).toBeNull();
  });
  it('shows per-stock prices even for a tiny pack cost and identifies rounded estimates', () => {
    expect(unitPrice(quote)).toBe('0.0000002 USD');
    expect(unitPrice({ ...quote, price: '18.25' })).toBe('3.65 USD');
    expect(unitPrice({ ...quote, price: '10', units_per_pack: '3' })).toBe('≈ 3.333333 USD');
    expect(unitPrice({ ...quote, price: '0.00' })).toBe('0.00 USD');
  });
  it('retains exact quote identity and a plain decimal preview, never sends client-entered costs', () => {
    expect(quoteAward(source, [quote])).toEqual({
      supplier_id: 'V1',
      lines: [{ part_number: '001', request_id: '77', reply_revision: '1' }],
    });
    const [line] = draftRows(source, 'V1');
    expect(prices(line, '0.5')).toBeNull();
    expect(prices(line, '3')).toEqual({ amount: '0.000003', stock: '15' });
    expect(orderInput({ ...line, purchase_quantity: '3' })).toEqual({
      part_number: '001',
      request_id: '77',
      reply_revision: '1',
      purchase_quantity: '3',
      purchase_unit: 'pack',
      expected_date: null,
    });
  });
});

it('keeps mixed purchase terms intact and prices a complete basket once', () => {
  const fields = replyFields(quote);
  expect(replyLine({ ...fields, minimum_units: '1.5' }, '001', null).issue).toMatch(/whole/);
  expect(replyLine({ ...fields, tax_percent: '100.0001' }, '001', null).value).toBeUndefined();
  const original = {
    ...fields,
    freight: '8.00',
    minimum_units: '2',
    price: '30',
    discount_percent: '10',
    tax_percent: '5',
    units_per_pack: '10',
  };
  const input = replyLine(original, '001', '9').value!;
  expect(offerPreview(input, '7')).toEqual({ units: '2', amount: '54.00 USD' });
  expect(sharedReplyFields([original, fields]).mixed.has('freight')).toBe(true);
  expect(zeroBlankCharges({ ...original, tax_percent: '' })).toMatchObject({
    freight: '8.00',
    discount_percent: '10',
    tax_percent: '0',
  });
  const total = {
    supplier_id: 'V1',
    currency: 'USD',
    quoted_lines: 1,
    total_lines: 1,
    quoted_total: '54',
    delivered_total: '64.70',
  };
  const second = { ...total, supplier_id: 'V2', delivered_total: '66' };
  const complete = {
    ...source,
    replies: [quote, { ...quote, supplier_id: 'V2' }],
    supplier_totals: [total, second],
  };
  const scoped = quoteWorkbook(
    {
      ...complete,
      suppliers: [...source.suppliers, { supplier_id: 'V2', name: 'Second' }],
    },
    'V2',
  );
  expect(scoped.sheets[0].rows.map((row) => row[5])).toEqual(['V2']);
  expect(scoped.sheets[1].rows.map((row) => row[1])).toEqual(['V2']);
  expect(scoped.sheets[1].rows[0][10]).toBe(66);
  expect(bestBasket(complete, '2029-03-01')).toBe(total);
  expect(
    bestBasket(
      { ...complete, supplier_totals: [total, { ...second, delivered_total: undefined }] },
      '2029-03-01',
    ),
  ).toBeUndefined();
  expect(
    bestBasket(
      { ...complete, supplier_totals: [total, { ...second, total_lines: 2 }] },
      '2029-03-01',
    ),
  ).toBeUndefined();
  expect(
    bestBasket(
      { ...complete, supplier_totals: [total, { ...second, currency: 'CAD' }] },
      '2029-03-01',
    ),
  ).toBeUndefined();
});

it('compares proposals to the actual issue by line identity, including replacements and unknown charges', () => {
  const [base] = draftRows(source, 'V1');
  const line = { ...base, line_id: 'L1', stock_quantity: '10', amount: '0.000002' };
  const original = {
    supplier_id: 'V1',
    supplier_name: 'First',
    copy_of: null,
    currency: 'USD',
    total: line.amount,
    lines: [line],
    delivery_date: '2030-01-02',
    related_document: 'SO-111',
  };
  const changed = {
    ...original,
    freight: '0',
    related_document: null,
    delivery_date: '2030-01-03',
    lines: [
      { ...line, line_id: 'L2', part_number: '002' },
      { ...line, purchase_quantity: '3' },
    ],
  };
  expect(proposalChanges(original, changed).map((x) => x.field)).toEqual([
    'Requested delivery',
    'Related document',
    'Freight',
    '001 · Order',
    '002 · Added',
  ]);
  expect(proposalChanges(changed, original).map((x) => x.field)).toContain('002 · Removed');
  expect(proposalChanges(changed, { ...changed, lines: changed.lines.slice().reverse() })).toEqual(
    [],
  );
});
