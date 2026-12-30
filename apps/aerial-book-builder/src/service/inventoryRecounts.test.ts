import { expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sidecarCall } from '../hooks/useSidecar';
import { readCountReviews, recordRecount } from './client';
import type { CountReviews, RecountCommand } from './generated/types.gen';
import { CountCaseCard } from './CountReviewPanel';
import {
  recountRejection,
  verifiedReview,
  observedCommand,
  confirmedCase,
} from './inventoryRecounts';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const basis = {
  expected_context: context,
  part_number: 'FAB-001',
  policy_revision: '1',
  generation_id: 'b'.repeat(64),
};
const identity = '11111111-1111-4111-8111-000000000002';
const opening = 'a'.repeat(64);
const review: CountReviews = {
  contract: 'companion-v1',
  context,
  part_number: basis.part_number,
  generation_id: basis.generation_id,
  policy_revision: '1',
  areas: { STORES: '0', AREA7: '3' },
  more_cases: false,
  cases: [
    {
      area: 'STORES',
      case_id: '31',
      requested_at: '2026-12-16T10:10:00Z',
      mine: true,
      reason: 'possible_receipt',
      generation_id: opening,
      policy_revision: '1',
      opening_balance: '-2',
      current_balance: '0',
      changed: true,
      movements: [
        {
          field: 'onhand',
          change: '2',
          generation_id: basis.generation_id,
          captured_at: '2026-12-17T11:00:00Z',
        },
      ],
      more_movements: false,
      receipts: [{ po_number: '000516', item_number: '0001', unit: 'EA', change: '2' }],
      receipts_complete: true,
      observation: null,
    },
  ],
};

it('presents opening, comparison and possible receipt separately, with no adjustment action', () => {
  const item = review.cases[0];
  const html = renderToStaticMarkup(createElement(CountCaseCard, { item }));
  expect(html).toContain('Stores');
  expect(html).toContain('-2 → 0');
  expect(html).toContain('PO 000516');
  expect(html).toContain('received +2 EA');
  expect(html).toContain('Stores +2');
  expect(html).not.toContain('Post adjustment');
  expect(verifiedReview(review, basis)).toBe(true);
  expect(verifiedReview({ ...review, policy_revision: '2' }, basis)).toBe(false);
  expect(verifiedReview({ ...review, areas: { STORES: '-2' } }, basis)).toBe(false);
  expect(verifiedReview({ ...review, cases: [{ ...item, changed: false }] }, basis)).toBe(false);
});

it('explains a missing area in each open case without implying receipt access', () => {
  for (const affected of ['STORES', 'AREA2', 'AREA20']) {
    for (const current_balance of [null, '0']) {
      const item = {
        ...review.cases[0],
        area: affected,
        current_balance,
        receipts: [],
        receipts_complete: null,
      };
      const html = renderToStaticMarkup(createElement(CountCaseCard, { item }));
      expect(html.includes('This area has no captured balance')).toBe(current_balance === null);
      expect(html).not.toContain('matching PO totals');
      expect(html).toContain('Stores +2');
    }
  }
});

it('accepts only whole or millionth stock inputs within the full physical count width', () => {
  for (const whole of ['0', '1', '999999999999', '1000000000000']) {
    for (let precision = 0; precision <= 7; precision++) {
      const amount = precision ? whole + '.' + '1'.repeat(precision) : whole;
      const expected = whole.length <= 12 && precision <= 6;
      const command = observedCommand(basis, review.cases[0], amount);
      expect(command !== null).toBe(expected);
      if (expected) expect(command?.quantity).toBe(amount);
      for (const invalid of ['-' + amount, amount + ' ', '+' + amount, [amount]]) {
        expect(observedCommand(basis, review.cases[0], invalid as string)).toBeNull();
      }
    }
  }
});

it('keeps a captured balance immutable under policy changes across every recount slot', () => {
  const areas = ['STORES', ...Array.from({ length: 19 }, (_, i) => 'AREA' + (i + 2))];
  const current = { ...basis, policy_revision: '2' };
  for (const area of areas) {
    for (const amount of ['-0.000001', '0', '9999999.999999']) {
      const item = {
        ...review.cases[0],
        generation_id: current.generation_id,
        area,
        opening_balance: amount,
        current_balance: amount,
        movements: [],
        receipts: [],
      };
      const page = { ...review, policy_revision: '2', areas: { [area]: amount }, cases: [item] };
      expect(verifiedReview(page, current)).toBe(true);
      const observation = observedCommand(current, item, '0')!;
      expect(observation).toMatchObject({ area, expected_balance: amount, quantity: '0' });
      for (const wrong of ['1', null]) {
        const revised = {
          ...page,
          areas: wrong === null ? {} : { [area]: wrong },
          cases: [{ ...item, current_balance: wrong }],
        };
        expect(verifiedReview(revised, current)).toBe(false);
        const later = { ...revised, generation_id: 'c'.repeat(64) };
        expect(verifiedReview(later, { ...current, generation_id: later.generation_id })).toBe(
          true,
        );
      }
    }
  }
});

it('rejects any observation contradicting the opening capture even when later stock has moved', () => {
  for (const units of ['0', '1', '3.125']) {
    for (const balance of ['-2', '-1', '0']) {
      const observation = {
        recorded_at: '2026-12-16T11:00:00Z',
        generation_id: opening,
        policy_revision: '1',
        balance,
        quantity: units,
        variance: String(Number(units) - Number(balance)),
      };
      const cases = [{ ...review.cases[0], observation }];
      expect(verifiedReview({ ...review, cases }, basis)).toBe(balance === '-2');
    }
  }
});

it('refuses duplicate personal work and ambiguous comparison identities without excluding coworkers', () => {
  const item = review.cases[0];
  for (const mine of [true, false]) {
    const extra = { ...item, case_id: '32', mine };
    expect(verifiedReview({ ...review, cases: [item, extra] }, basis)).toBe(!mine);
  }
  for (const field of ['movements', 'receipts'] as const) {
    const duplicated = { ...item, [field]: [...item[field], ...item[field]] };
    expect(verifiedReview({ ...review, cases: [duplicated] }, basis)).toBe(false);
  }
  for (const field of ['area', 'reason', 'generation_id'] as const) {
    const coerced = { ...item, [field]: [item[field]] };
    expect(verifiedReview({ ...review, cases: [coerced] }, basis)).toBe(false);
  }
});
it('records only a personal open case against the newly compared area amount', () => {
  const item = review.cases[0];
  expect(observedCommand(basis, item, '-1')).toBeNull();
  expect(observedCommand(basis, { ...item, mine: false }, '3')).toBeNull();
  const count = observedCommand(basis, item, '1.5')!;
  expect(count).toEqual({
    ...basis,
    operation: 'observe',
    area: 'STORES',
    case_id: '31',
    quantity: '1.5',
    expected_balance: '0',
  });
  expect(confirmedCase(review, count, '31')).toBe(false);
  const observation = {
    recorded_at: '2026-12-17T11:05:00Z',
    generation_id: basis.generation_id,
    policy_revision: '1',
    balance: '0',
    quantity: '1.5',
    variance: '1.5',
  };
  const saved = { ...review, cases: [{ ...item, observation }] };
  expect(verifiedReview(saved, basis)).toBe(true);
  expect(confirmedCase(saved, count, '31')).toBe(true);
  expect(confirmedCase(saved, { ...count, quantity: '7' }, '31')).toBe(false);
  expect(
    verifiedReview(
      { ...review, cases: [{ ...item, observation: { ...observation, variance: '3.5' } }] },
      basis,
    ),
  ).toBe(false);
});
it('uses an uncached signed service read and never replays an unconfirmed count automatically', async () => {
  const invoke = vi.mocked(sidecarCall);
  const response = (value: unknown, status = 200) => ({
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify(value)),
  });
  invoke.mockResolvedValue(response(review));
  const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
  expect((await readCountReviews({ headers, body: basis })).data).toEqual(review);
  await readCountReviews({ headers, body: basis });
  const request: RecountCommand = {
    ...basis,
    area: 'STORES',
    operation: 'request',
    reason: 'possible_receipt',
  };
  invoke.mockResolvedValue(response({ error: 'capacity' }, 503));
  expect(
    (
      await recordRecount({
        headers: { ...headers, 'X-PCMRP-Command-Id': identity },
        body: request,
      })
    ).response?.status,
  ).toBe(503);
  expect(invoke.mock.calls.map(([name, args]) => [name, args?.path, args?.commandId])).toEqual([
    ['service.http', '/inventory/count-reviews', ''],
    ['service.http', '/inventory/count-reviews', ''],
    ['service.http', '/inventory/recount', identity],
  ]);
});

it('clears a pending attempt only for a known count rejection', () => {
  for (const reason of ['stale_inventory', 'count_already_open', 'count_unavailable']) {
    expect(recountRejection(reason)).toBe(reason);
    for (const bad of [reason + ' ', reason.toUpperCase(), { reason }, [reason]])
      expect(recountRejection(bad)).toBeUndefined();
  }
  for (const bad of [0, false, null, undefined, 'unknown_recount_outcome', 'toString', '__proto__'])
    expect(recountRejection(bad)).toBeUndefined();
});
