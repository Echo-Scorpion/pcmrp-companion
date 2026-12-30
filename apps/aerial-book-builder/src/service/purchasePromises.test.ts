import { expect, it } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { orderWorkbook } from './purchaseWorkbook';
import {
  checkPortions,
  draftPromises,
  initialSplits,
  matchesConfirmation,
  matchesSplitEvidence,
  promiseTiming,
} from './purchasePromises';

const first = { promised_date: '2027-01-05', stock_quantity: '6' };
const last = { promised_date: '2027-01-08', stock_quantity: '4' };

function splitOrder(open = '10') {
  const order = recordedOrder();
  const line = order.document.lines[0];
  line.expected_date = '2027-01-06';
  order.document.delivery_date = '2027-01-11';
  order.confirmation = {
    reference: 'AC-10',
    acknowledged_on: '2026-12-10',
    promised_date: '2027-01-11',
    split_promises: [last, first].map((portion) => ({ ...portion, line_id: line.line_id })),
  };
  order.balances[0].open_quantity = open;
  return { order, id: line.line_id };
}

it('compares dated stock with the issued line, without replacing the evidence or order date', () => {
  const { order, id } = splitOrder();
  const before = structuredClone(order);
  const timing = promiseTiming(order, id);
  expect(timing).toMatchObject({
    requested: '2027-01-06',
    promised: null,
    total: '10',
    late: '4',
    open: '10',
    review: false,
  });
  expect(timing.portions.map((row) => row.stock_quantity)).toEqual(['6', '4']);
  expect(order).toEqual(before);
  order.issued_document = structuredClone(order.document);
  order.document.lines[0].expected_date = '2027-01-09';
  expect(promiseTiming(order, id).late).toBe('4');
});

it('uses the simple date or the line override without inventing a date or late quantity', () => {
  const { order, id } = splitOrder('4.250');
  delete order.confirmation!.split_promises;
  expect(promiseTiming(order, id)).toMatchObject({ promised: '2027-01-11', late: '4.250' });
  order.confirmation!.lines = [{ line_id: id, promised_date: '2027-01-06' }];
  expect(promiseTiming(order, id)).toMatchObject({ promised: '2027-01-06', late: '0' });
  order.confirmation!.lines = [];
  order.confirmation!.promised_date = null;
  expect(promiseTiming(order, id)).toMatchObject({ promised: null, late: null });
  order.document.lines[0].expected_date = null;
  order.confirmation!.promised_date = first.promised_date;
  expect(promiseTiming(order, id)).toMatchObject({ requested: '2027-01-11', late: '0' });
  order.document.delivery_date = null;
  expect(promiseTiming(order, id)).toMatchObject({ requested: null, late: null });
});

it('leaves open lateness unknown after a partial receipt and reports zero once complete', () => {
  const { order, id } = splitOrder('4');
  expect(promiseTiming(order, id)).toMatchObject({
    open: '4',
    total: '10',
    lateAtConfirmation: '4',
    review: true,
    late: null,
  });
  order.balances[0].open_quantity = '0.000';
  expect(promiseTiming(order, id)).toMatchObject({ total: '10', review: false, late: '0' });
  order.balances = [];
  expect(promiseTiming(order, id)).toMatchObject({ open: null, review: true, late: null });
});

it('keeps exact fractional totals and validates every date and stock quantity before saving', () => {
  const check = (rows: (typeof first)[], open = '10') =>
    checkPortions(rows, open, '2026-12-10', '2027-01-06');
  expect(check([first, last])).toMatchObject({ problem: null, total: '10', late: '4' });
  const fraction = [
    { ...first, stock_quantity: '.000001' },
    { ...last, stock_quantity: '999999999999.999998' },
  ];
  expect(check(fraction, '999999999999.999999')).toMatchObject({
    total: '999999999999.999999',
    late: '999999999999.999998',
    problem: null,
  });
  expect(check([first, last], '10.000001').problem).toContain('0.000001');
  expect(check([first, last], '9.999999').problem).toContain('0.000001');
  expect(check([first, { ...last, promised_date: first.promised_date }]).problem).toMatch(
    /different date/i,
  );
  expect(check([first, { ...last, promised_date: '2026-12-09' }]).problem).toMatch(/acknowledg/i);
  for (const stock_quantity of ['0', '1e2', '-1', '', '0.1234567']) {
    expect(check([first, { ...last, stock_quantity }]).problem).toBeTruthy();
  }
});

it('exports every supplier date but only one balance per line, including an unknown remainder', () => {
  const { order } = splitOrder();
  const sheet = () =>
    orderWorkbook(order).sheets.find((item) => item.name === 'Supplier confirmation')!;
  expect(sheet().rows.map((row) => row.slice(5))).toEqual([
    ['2027-01-06', '2027-01-05', 'EA', 6, 10, 4, 10, 4, 'After requested date'],
    ['2027-01-06', '2027-01-08', 'EA', 4, null, null, null, null, null],
  ]);
  order.balances[0].open_quantity = '4';
  expect(sheet().rows[0].slice(-5)).toEqual([10, 4, 4, null, 'Review remaining dates']);
  order.balances[0].open_quantity = '0';
  expect(sheet().rows[0].slice(-5)).toEqual([10, 4, 0, 0, 'No open stock']);
});

it('preserves every schedule on a tracking edit and clears it only after an explicit conversion', () => {
  const { order, id } = splitOrder();
  const splits = initialSplits(order);
  const day = order.confirmation!.acknowledged_on;
  const original = draftPromises(order, {}, splits, day);
  expect(original).toMatchObject({ changed: false, valid: true, lines: [] });
  expect(original.split_promises).toEqual([first, last].map((row) => ({ ...row, line_id: id })));
  const single = draftPromises(order, { [id]: '2027-01-07' }, {}, day);
  expect(single).toMatchObject({
    changed: true,
    valid: true,
    lines: [{ line_id: id, promised_date: '2027-01-07' }],
    split_promises: [],
  });
  order.balances[0].open_quantity = '4';
  expect(draftPromises(order, {}, splits, day).valid).toBe(false);
  delete order.confirmation!.split_promises;
  expect(draftPromises(order, {}, {}, day).split_promises).toBeUndefined();
});

it('allows a simple date and a split on separate lines without duplicating overrides', () => {
  const { order, id } = splitOrder();
  const second = '4a811111-1111-4222-8333-222222222222';
  order.document.lines.push({ ...order.document.lines[0], line_id: second, part_number: '000072' });
  order.balances.push({ ...order.balances[0], line_id: second });
  order.confirmation!.lines = [{ line_id: second, promised_date: '2027-01-06' }];
  const dates = { [id]: '2027-01-09', [second]: '2027-01-06' };
  const mixed = draftPromises(order, dates, initialSplits(order), '2026-12-10');
  expect(mixed.lines).toEqual(order.confirmation!.lines);
  expect(mixed.changed).toBe(false);
  expect(mixed.valid).toBe(true);
  expect(mixed.split_promises).toHaveLength(2);
});

it('requires a split-aware response with every submitted portion, including an explicit clear', () => {
  const { order } = splitOrder();
  const submitted = structuredClone(order.confirmation!.split_promises!);
  const saved = { order, supports_split_promises: true };
  expect(matchesSplitEvidence(submitted, { order })).toBe(false);
  expect(matchesSplitEvidence(submitted, saved)).toBe(true);
  order.confirmation!.split_promises!.reverse();
  expect(matchesSplitEvidence(submitted, saved)).toBe(true);
  order.confirmation!.split_promises![0].stock_quantity = '7';
  expect(matchesSplitEvidence(submitted, saved)).toBe(false);
  delete order.confirmation!.split_promises;
  expect(matchesSplitEvidence(submitted, saved)).toBe(false);
  expect(matchesSplitEvidence([], saved)).toBe(false);
  order.confirmation!.split_promises = [];
  expect(matchesSplitEvidence([], saved)).toBe(true);
  expect(matchesSplitEvidence(submitted, saved)).toBe(false);
});

it('keeps historical dates but reports no active open or late stock after cancellation', () => {
  const { order, id } = splitOrder();
  order.status = 'cancelled';
  expect(promiseTiming(order, id)).toMatchObject({
    closed: true,
    open: '0',
    late: '0',
    lateAtConfirmation: '4',
    review: false,
  });
  const sheet = orderWorkbook(order).sheets.find((item) => item.name === 'Supplier confirmation')!;
  expect(sheet.rows[0].slice(-5)).toEqual([10, 4, 0, 0, 'Order cancelled']);
  expect(order.balances[0].open_quantity).toBe('10');
});

it('requires review when later receipts net to the same quantity, only on the changed line', () => {
  const { order, id } = splitOrder();
  const splits = initialSplits(order);
  const day = order.confirmation!.acknowledged_on;
  order.split_review_lines = ['different'];
  expect(promiseTiming(order, id).late).toBe('4');
  order.split_review_lines = [id];
  expect(promiseTiming(order, id)).toMatchObject({ open: '10', late: null, review: true });
  const sheet = orderWorkbook(order).sheets.find((item) => item.name === 'Supplier confirmation')!;
  expect(sheet.rows[0].slice(-5)).toEqual([10, 4, 10, null, 'Review remaining dates']);
  expect(draftPromises(order, {}, splits, day)).toMatchObject({ reconfirm: true, valid: true });
});

it('ignores cosmetic changes in quantity spelling and split order', () => {
  const { order, id } = splitOrder();
  const day = order.confirmation!.acknowledged_on;
  const splits = {
    [id]: [
      { ...last, stock_quantity: '4.000' },
      { ...first, stock_quantity: '06' },
    ],
  };
  expect(draftPromises(order, {}, splits, day)).toMatchObject({ changed: false, valid: true });
});

it('requires the whole acknowledgment on the same issue, with no intervening revision', () => {
  const { order } = splitOrder();
  order.status = 'open';
  order.revision = '9007199254740993';
  const second = '4a811111-1111-4222-8333-222222222222';
  const third = '4a811111-1111-4222-8333-333333333333';
  const submitted = {
    ...structuredClone(order.confirmation!),
    tracking: 'TRACK-10',
    lines: [
      { line_id: second, promised_date: '2027-01-07' },
      { line_id: third, promised_date: '2027-01-08' },
    ],
  };
  const after = structuredClone(order);
  after.revision = '9007199254740994';
  after.confirmation = { ...submitted, lines: [...submitted.lines].reverse() };
  const check = (edits = {}) =>
    matchesConfirmation(order, submitted, {
      order: { ...after, ...edits },
      supports_split_promises: true,
    });
  expect(check()).toBe(true);
  for (const edits of [
    { order_id: '99' },
    { po_number: '001222' },
    { status: 'cancelled' },
    { issued_revision: '111' },
    { revision: order.revision },
    { revision: '9007199254740995' },
    { split_review_lines: [order.document.lines[0].line_id] },
  ]) {
    expect(check(edits)).toBe(false);
  }
  for (const change of [
    { tracking: '' },
    { reference: 'Other' },
    { acknowledged_on: '2025-12-10' },
    { promised_date: null },
    { lines: submitted.lines.slice(1) },
    { lines: [submitted.lines[0], submitted.lines[0]] },
    { lines: [{ ...submitted.lines[0], promised_date: '2027-01-09' }, submitted.lines[1]] },
  ]) {
    expect(check({ confirmation: { ...submitted, ...change } })).toBe(false);
  }
});
