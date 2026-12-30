import { expect, it, vi } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { purchasePlanning } from './purchaseClient';
import { matchesImpact } from './purchaseImpactRules';
import type { PurchasePlanningReview } from './generated/types.gen';
import { supplySource } from './purchasingEvidence';

const read = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getPurchaseOrder: read }));

it('keeps both dated quantities linked to the single imported item', () => {
  expect(
    supplySource({
      kind: 'purchase_line',
      supply_id: 'pcmrp-po-line:002071:0001:arrival:2090-01-03',
    }),
  ).toBe('PO 002071 · line 0001 · accepted 2090-01-03');
});

it('checks a planning preview against the selected order, revision, operation and signed in buyer', async () => {
  const order = recordedOrder();
  const buyer = {
    context: { instance_id: '11111111-1111-4111-8111-111111111111', actor_sid: 'test-operator' },
    onAccessLost: vi.fn(),
  };
  const evidence = {
    kind: 'delivery',
    token: 'a'.repeat(64),
    generation_id: 'b'.repeat(64),
    policy_revision: '3',
    business_date: '2026-12-24',
    source_current: true,
    lines: [
      {
        part_number: '000071',
        stock_unit: 'EA',
        open_before: order.balances[0].open_quantity,
        open_after: order.balances[0].open_quantity,
        risks: [],
        risk_count: 0,
      },
    ],
  };
  const reply = {
    order,
    context: buyer.context,
    contract: 'companion-v1',
    supports_planning_review: true,
    planning_review: evidence,
  };
  function review(change: object) {
    read.mockResolvedValueOnce({ response: { status: 200 }, data: { ...reply, ...change } });
    return purchasePlanning(buyer, order, 'delivery', new AbortController().signal);
  }
  expect(await review({})).toEqual(evidence);
  expect(read.mock.calls[0][0].body).toEqual({
    order_id: order.order_id,
    review_revision: order.revision,
    review: 'delivery',
  });
  for (const stale of [
    { order: { ...order, revision: '1' } },
    { order: { ...order, order_id: '9999' } },
    { planning_review: undefined },
    { planning_review: { ...evidence, kind: 'agreement' } },
    { planning_review: { ...evidence, token: '' } },
    { planning_review: { ...evidence, source_current: 'yes' } },
    { planning_review: { ...evidence, generation_id: 'unknown' } },
    { planning_review: { ...evidence, policy_revision: '0' } },
    { planning_review: { ...evidence, business_date: '2026-02-29' } },
    { planning_review: { ...evidence, lines: [] } },
    {
      planning_review: { ...evidence, lines: [{ ...evidence.lines[0], part_number: 'MISMATCH' }] },
    },
    { planning_review: { ...evidence, lines: [{ ...evidence.lines[0], open_after: '9999' }] } },
    { planning_review: { ...evidence, lines: [{ ...evidence.lines[0], risk_count: 3 }] } },
    { planning_review: { ...evidence, lines: [{ ...evidence.lines[0], forecast: {} }] } },
    {
      planning_review: {
        ...evidence,
        lines: [
          {
            ...evidence.lines[0],
            risk_count: 1,
            risks: [{ demand_id: 'SO1', short_before: '-5' }],
          },
        ],
      },
    },
  ]) {
    await expect(review(stale)).rejects.toThrow(/Refresh/);
  }
  await expect(review({ context: { ...buyer.context, actor_sid: 'another' } })).rejects.toThrow(
    /access changed/,
  );
  expect(buyer.onAccessLost).toHaveBeenCalledOnce();
});

const shared = {
  token: 'a'.repeat(64),
  generation_id: 'b'.repeat(64),
  business_date: '2026-12-24',
  source_current: true,
  policy_revision: '2',
};

it('validates remaining stock against the issue and never turns a missing match into an accepted delivery', () => {
  const order = recordedOrder();
  order.issued_document = structuredClone(order.document);
  order.issued_document.lines[0].stock_quantity = '10';
  order.document.lines[0].stock_quantity = '7';
  order.document.change = 'amend_po';
  const line = {
    part_number: '000071',
    stock_unit: 'EA',
    open_before: '6',
    open_after: '3',
    risks: [],
    risk_count: 0,
  };
  const review: PurchasePlanningReview = { ...shared, kind: 'change', lines: [line] };
  expect(matchesImpact(order, review)).toBe(true);
  expect(matchesImpact(order, { ...review, lines: [{ ...line, open_after: '7' }] })).toBe(false);
  expect(matchesImpact(order, { ...review, lines: [] })).toBe(false);
  expect(matchesImpact(order, { ...review, matched: false, lines: [] })).toBe(true);
  expect(matchesImpact(order, { ...review, kind: 'delivery', matched: false, lines: [] })).toBe(
    false,
  );
  order.document.change = 'cancel_po';
  expect(matchesImpact(order, review)).toBe(false);
  expect(matchesImpact(order, { ...review, lines: [{ ...line, open_after: '0' }] })).toBe(true);
});

it('refuses partial coverage when a fully received line is reopened alongside an open one', () => {
  const order = recordedOrder();
  const line = order.document.lines[0];
  const fulfilled = { ...line, line_id: '2', part_number: 'FILLED', stock_quantity: '2' };
  order.document.lines.push(fulfilled);
  order.balances.push({
    ...order.balances[0],
    line_id: '2',
    usable_quantity: '2',
    held_quantity: '0',
    rejected_quantity: '0',
    holds: [],
    open_quantity: '0',
  });
  order.issued_document = structuredClone(order.document);
  order.document.change = 'amend_po';
  const partial: PurchasePlanningReview = {
    ...shared,
    kind: 'change',
    lines: [
      {
        part_number: line.part_number,
        stock_unit: line.stock_unit,
        open_before: '6',
        open_after: '6',
        risks: [],
        risk_count: 0,
      },
    ],
  };
  expect(matchesImpact(order, partial)).toBe(true);
  fulfilled.stock_quantity = '3';
  expect(matchesImpact(order, partial)).toBe(false);
  expect(matchesImpact(order, { ...partial, matched: false, lines: [] })).toBe(true);
});

it('invalidates forecasts when reservations advance without an agreement revision', () => {
  const order = recordedOrder();
  order.document.delivery_date = '2027-01-03';
  const available = { part_number: '000071', committed: '70', reserved: '20', remaining: '10' };
  order.agreement = { balances: [available], release_count: 2, pending_count: 1 };
  const review: PurchasePlanningReview = {
    ...shared,
    kind: 'agreement',
    lines: [
      {
        part_number: '000071',
        stock_unit: 'EA',
        open_before: '10',
        open_after: '2',
        risks: [],
        risk_count: 0,
        forecast: {
          issued: '70',
          reserved: '20',
          expires: '2027-01-03',
          by_expiry: '8',
          beyond: '5',
          uncovered: '0',
          first_beyond: '2027-01-15',
          undated: '2',
          at_risk: '0',
          exhausted_on: null,
        },
      },
    ],
  };
  expect(matchesImpact(order, review)).toBe(true);
  const line = review.lines[0];
  const forecast = line.forecast!;
  for (const change of [
    { by_expiry: '11' },
    { uncovered: '1' },
    { undated: '-1' },
    { first_beyond: '2027-01-03' },
  ])
    expect(
      matchesImpact(order, {
        ...review,
        lines: [{ ...line, forecast: { ...forecast, ...change } }],
      }),
    ).toBe(false);
  available.reserved = '23';
  available.remaining = '7';
  expect(matchesImpact(order, review)).toBe(false);
});
