import { expect, it } from 'vitest';
import type { QuoteDetail, QuoteLine, QuoteReply } from './generated/types.gen';
import { compareQuoteLine } from './quoteComparison';
import { bestBasket, currentReply } from './purchaseProjection';
import { coverage, requestIssue, responseState, reviewLine } from './quoteReview';
import { replyFields, replyLine } from './quoteTerms';

const spec = { document: 'BR-007', revision: 'C' };
const line: QuoteLine = {
  part_number: '007',
  description: 'Bracket',
  stock_unit: 'EA',
  quantity: '12',
  specification: spec,
  reviewed_for: ['A', 'B', 'C'],
  needs: [
    { need_by: '2031-05-08', quantity: '4' },
    { need_by: '2031-05-18', quantity: '8' },
  ],
};
const offer: QuoteReply = {
  part_number: '007',
  supplier_id: 'B',
  revision: '1',
  recorded_at: '2031-05-01T10:00:00Z',
  currency: 'USD',
  price: '12',
  order_units: '12',
  quoted_total: '144',
  price_basis: 'unit',
  units_per_pack: '1',
  freight: '0',
  lot_charge: '0',
  tax_percent: '0',
  discount_percent: '0',
  specification: spec,
  arrival_date: '2031-05-12',
};
const suppliers = ['A', 'B', 'C'].map((supplier_id) => ({
  supplier_id,
  name: 'Shop ' + supplier_id,
}));
const request: QuoteDetail = {
  request_id: '17',
  created_at: offer.recorded_at,
  suppliers,
  lines: [line, { ...line, part_number: '008' }],
  replies: [offer],
  supplier_totals: [],
  follow_up: { response_due: '2031-05-04', owner: 'Buyer desk' },
  activities: ['007', '008'].map((part_number, i) => ({
    part_number,
    supplier_id: 'A',
    kind: 'decline',
    event_id: String(i + 1),
    reply_revision: null,
    counter_price: null,
  })),
};

it('follows up only with the partial and silent suppliers after a documented decline', () => {
  const statuses = suppliers.map(({ supplier_id }) =>
    responseState(request, supplier_id, '2031-05-05'),
  );
  expect(statuses.map((s) => s.label)).toEqual(['Declined', 'Incomplete', 'Awaiting reply']);
  expect(statuses.map((s) => s.overdue)).toEqual([false, true, true]);
  expect(statuses.map((s) => s.open)).toEqual([[], ['008'], ['007', '008']]);
  expect(responseState(request, 'B', '2031-05-04').overdue).toBe(false);
});

it('binds approval to recipients and keeps the exact supplier copy and dated stock', () => {
  const groups = [
    { lines: [line], suppliers: suppliers.slice(0, 2) },
    { lines: [line], suppliers: suppliers.slice(2) },
  ];
  expect(requestIssue(groups, request.follow_up)).toBe('');
  expect(requestIssue(groups.slice(0, 1), request.follow_up)).toMatch(/review/i);
  expect(requestIssue(groups, { owner: '', response_due: '2031-05-04' })).toMatch(/owner/i);
  expect(reviewLine(line, groups[0].suppliers).reviewed_for).toEqual(['A', 'B']);
  expect(reviewLine(line, [{ supplier_id: 'D', name: 'New recipient' }]).reviewed_for).toEqual([]);
  expect(requestIssue([{ lines: [{ ...line, quantity: '11.99' }], suppliers }], null)).toMatch(
    /exceed/i,
  );
  expect(
    requestIssue(
      [{ lines: [{ ...line, specification: { ...spec, document: '../../draft' } }], suppliers }],
      null,
    ),
  ).toMatch(/document/i);
});

it('retains the supplier reference, never silently accepting a different revision', () => {
  const blocked = {
    ...offer,
    specification: { ...spec, revision: 'B' },
    award_block: 'specification',
  } as const;
  const values = replyLine(replyFields(blocked), '007', '1', '4').value;
  expect(values?.specification?.revision).toBe('B');
  expect(values?.arrival_date).toBe('2031-05-12');
  expect(values?.expected_activity).toBe('4');
  expect(currentReply(blocked)).toBe(false);
  const other = { ...offer, supplier_id: 'C', price: '14', quoted_total: '168' };
  const { lowest, bids } = compareQuoteLine({ ...request, replies: [blocked, other] }, line);
  expect(lowest).toBeUndefined();
  expect(bids.find((b) => b.reply === blocked)?.amounts).toBeNull();
});

it('shows four of twelve at risk, with lead-time assumptions and no invented arrival', () => {
  expect(coverage(line, offer, '2031-05-01')).toMatchObject({
    arrival: '2031-05-12',
    atRisk: '4',
    undated: '0',
  });
  const undated = { ...line, needs: line.needs?.slice(0, 1) };
  const withoutDate = { ...offer, arrival_date: null };
  expect(coverage(undated, withoutDate, '2031-05-01')).toMatchObject({
    arrival: null,
    atRisk: null,
    undated: '8',
  });
  const onTime = coverage(line, { ...withoutDate, lead_days: 8 }, '2031-04-30');
  expect(onTime).toMatchObject({ arrival: '2031-05-08', atRisk: '0' });
  expect(onTime?.assumption).toMatch(/8 calendar days/);
  expect(coverage(line, { ...withoutDate, lead_days: 0 }, '2031-05-08')?.atRisk).toBe('0');
});

it('keeps a different build schedule out of competing offers even when total demand is equal', () => {
  const alternate = { ...line, needs: [{ need_by: '2031-05-18', quantity: '12' }] };
  const compared = compareQuoteLine(
    {
      ...request,
      comparisons: [
        {
          request_id: '18',
          lines: [alternate],
          line_count: 1,
          suppliers: [{ supplier_id: 'D', name: 'Shop D' }],
          replies: [{ ...offer, supplier_id: 'D', price: '8', quoted_total: '96' }],
        },
      ],
    },
    line,
  );
  expect(compared.lowest).toBeUndefined();
  expect(compared.bids.find((b) => b.requestId === '18')?.comparable).toBe(false);
});

it('does not rank a basket when quotes volunteer conflicting revisions on a legacy request', () => {
  const legacy = { ...line, specification: undefined, reviewed_for: undefined };
  const other = {
    ...offer,
    supplier_id: 'C',
    specification: { ...spec, revision: 'B' },
    price: '14',
    quoted_total: '168',
  };
  const bids = [offer, other];
  const old = {
    ...request,
    lines: [legacy],
    suppliers: suppliers.slice(1),
    activities: [],
    replies: bids,
    supplier_totals: bids.map((bid) => ({
      supplier_id: bid.supplier_id,
      currency: bid.currency,
      quoted_lines: 1,
      total_lines: 1,
      quoted_total: bid.quoted_total,
      delivered_total: bid.quoted_total,
    })),
  };
  expect(compareQuoteLine(old, legacy).lowest).toBeUndefined();
  expect(bestBasket(old)).toBeUndefined();
});
