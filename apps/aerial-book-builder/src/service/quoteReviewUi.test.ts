import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { QuoteDetail, QuoteReply } from './generated/types.gen';
import { OrderNavigation } from './purchaseNavigation';
import { quoteWorkbook } from './purchaseWorkbook';
import { QuoteRequestDetail, SupplierRfqSheet } from './QuoteRequestDetail';
import { QuoteRequestReview } from './QuoteRequestReview';

const reference = { document: 'BRACKET-01', revision: 'C' };
const line = {
  part_number: '007',
  description: 'Bracket',
  stock_unit: 'EA',
  quantity: '12',
  specification: reference,
  reviewed_for: ['A', 'B'],
  needs: [
    { need_by: '2030-04-10', quantity: '4' },
    { need_by: '2030-04-17', quantity: '8' },
  ],
};
const first: QuoteReply = {
  supplier_id: 'A',
  part_number: line.part_number,
  revision: '1',
  recorded_at: '2026-05-01T13:00:00Z',
  reference: 'PRIVATE-A',
  specification: reference,
  price: '12',
  price_basis: 'unit',
  currency: 'USD',
  units_per_pack: '1',
  order_units: '12',
  quoted_total: '144',
  freight: '5',
  discount_percent: '0',
  tax_percent: '0',
  lot_charge: '0',
  arrival_date: '2030-04-11',
};
const second: QuoteReply = {
  ...first,
  supplier_id: 'B',
  price: '14',
  quoted_total: '168',
  reference: 'PRIVATE-B',
  arrival_date: '2030-04-08',
};
const request: QuoteDetail = {
  request_id: '17',
  created_at: first.recorded_at,
  lines: [line],
  replies: [first, second],
  supplier_totals: [],
  suppliers: [
    { supplier_id: 'A', name: 'First supplier' },
    { supplier_id: 'B', name: 'Second supplier' },
  ],
  follow_up: { response_due: '2030-04-02', owner: 'Internal buyer' },
  activities: [
    {
      event_id: '1',
      supplier_id: 'A',
      part_number: line.part_number,
      kind: 'counter',
      counter_price: '11',
      reply_revision: '1',
    },
  ],
  history: {
    next_offset: null,
    entries: [
      {
        kind: 'counter',
        reply_revision: '1',
        recorded_by: 'Private actor',
        recorded_at: first.recorded_at,
        terms: first,
        evidence: 'Private call notes',
        counter_price: '11',
      },
    ],
  },
};

const show = (record: QuoteDetail, prepare = true) =>
  renderToStaticMarkup(
    createElement(
      OrderNavigation.Provider,
      { value: vi.fn() },
      createElement(QuoteRequestDetail, {
        request: record,
        authority: {
          context: {
            instance_id: '11111111-1111-4111-8111-111111111111',
            actor_sid: 'S-1-5-21-1-2-3-1001',
          },
          onAccessLost: vi.fn(),
        },
        prepare,
        printing: false,
        onSaved: vi.fn(),
        onOpen: vi.fn(),
      }),
    ),
  );

it('prints only reviewed references, the due date and the selected recipient', () => {
  const supplier = request.suppliers[0];
  const sheet = renderToStaticMarkup(createElement(SupplierRfqSheet, { request, supplier }));
  expect(sheet).toContain('First supplier');
  expect(sheet).toContain('Response due 2030-04-02');
  expect(sheet).toContain('BRACKET-01 · Rev C');
  for (const privateText of [
    'Second supplier',
    'PRIVATE-A',
    'PRIVATE-B',
    'Internal buyer',
    'Private call notes',
    'Private actor',
    '2030-04-10',
    '2030-04-11',
    'USD',
    '144',
    '168',
    'counteroffer',
  ])
    expect(sheet).not.toContain(privateText);
  const unreviewed = { ...request, lines: [{ ...line, reviewed_for: ['B'] }] };
  expect(
    renderToStaticMarkup(createElement(SupplierRfqSheet, { request: unreviewed, supplier })),
  ).toBe('');
  expect(
    renderToStaticMarkup(
      createElement(SupplierRfqSheet, {
        request,
        supplier: { ...supplier, name: 'Another supplier' },
      }),
    ),
  ).toBe('');
});

it('renders date coverage beside delivered prices and restricts split awards to buyers', () => {
  const html = show(request);
  expect(html).toContain('149.00 USD delivered');
  expect(html).toContain('4 EA at risk');
  expect(html).toContain('Buyer proposed 11 USD');
  expect(html).toContain('Split award for 007');
  expect(show(request, false)).not.toContain('Split award for 007');
  expect(
    show({ ...request, replies: [first, { ...second, award_block: 'specification' }] }),
  ).not.toContain('Choose 007 from Second supplier');
  const review = renderToStaticMarkup(
    createElement(QuoteRequestReview, {
      lines: [line],
      groups: [{ lines: [line], suppliers: request.suppliers }],
      changeLine: vi.fn(),
      followUp: request.follow_up!,
      setFollowUp: vi.fn(),
    }),
  );
  expect(review).toContain('I reviewed this reference for First supplier, Second supplier');
  expect(review).toContain('Stock needed for 007, build 2');
});

it('keeps supplier prices and dated stock in the buyer workbook without private negotiation notes', () => {
  const book = quoteWorkbook(request);
  const sheet = book.sheets[0];
  const cell = (name: string) => sheet.rows[0][sheet.columns.indexOf(name)];
  expect(cell('Price')).toBe(12);
  expect(cell('Stock at risk by need date')).toBe(4);
  expect(cell('Requested specification')).toBe('BRACKET-01 · Rev C');
  expect(JSON.stringify(book)).not.toContain('Private call notes');
});
