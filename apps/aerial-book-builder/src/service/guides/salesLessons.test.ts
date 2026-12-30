import { expect, it, vi } from 'vitest';
import { salesGuideFixture } from '../../../tests/e2e/guideSalesFixture';
import { sidecarCall } from '../../hooks/useSidecar';
import type { SalesChange } from '../generated/types.gen';
import { salesChange, salesDetail, salesList, salesParts, type SalesSession } from '../salesClient';
import { emptyDelivery, emptyLine, emptyOrder, validateDocument } from '../salesState';
import { findGuides, indexGuides } from './guideSearch';
import { guides } from './library';
import { salesCaptions, salesLessons } from './salesLessons';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const seller: SalesSession = {
  context,
  generation: 'b'.repeat(64),
  supervisor: true,
  onAccessLost: () => {
    throw Error('Unexpected sales identity change');
  },
};
const signal = new AbortController().signal;

function exercise(scenario: 'standard' | 'blanket' = 'standard') {
  const respond = salesGuideFixture(scenario);
  vi.mocked(sidecarCall).mockImplementation(async (method, params) => {
    if (method !== 'service.http') throw Error('Unexpected guide transport');
    const data = await respond(String(params?.path), JSON.parse(String(params?.body)), {
      context,
      generation_id: seller.generation,
    });
    return {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: btoa(JSON.stringify(data)),
    };
  });
  return async (change: Omit<SalesChange, 'expected_context'>) => {
    const receipt = await salesChange(seller, { ...change, expected_context: context }, signal);
    return salesDetail(seller, { order_id: receipt.order_id }, signal);
  };
}

it('finds order entry, blanket scheduling and copying as distinct tasks without requiring videos', () => {
  expect(Object.keys(salesCaptions)).toEqual(salesLessons.map(({ id }) => id));
  for (const { id } of salesLessons) {
    expect(salesCaptions[id].length).toBeGreaterThanOrEqual(4);
    expect(salesCaptions[id].length).toBeLessThanOrEqual(12);
    expect(salesCaptions[id].every((text) => text.length > 0 && text.length <= 129)).toBe(true);
  }
  const written = indexGuides(guides, { captions: false });
  const searchable = indexGuides(guides);
  for (const [question, id] of [
    ['How do I enter a new sales order from scratch?', 'new-sales'],
    ['How do I create a sales order?', 'new-sales'],
    ['Why is Confirm order disabled?', 'new-sales'],
    ['Requested promised required dates on a sales order', 'new-sales'],
    ['How do I schedule a blanket release?', 'blanket-sales'],
    ['How do I schedule releases on a sales order?', 'blanket-sales'],
    ['new release against a blanket', 'po-blanket'],
    ['Unscheduled balance on a mixed order', 'blanket-sales'],
    ['Copy an open sales order', 'use-sales'],
    ['Put a sales order on hold', 'hold-sales'],
  ]) {
    expect.soft(findGuides(written, question)[0]?.id, question).toBe(id);
    expect.soft(findGuides(searchable, question)[0]?.id, question).toBe(id);
  }
});

it('starts from a blank draft and checks the required fields before its six units reach planning', async () => {
  const submit = exercise();
  const parts = await salesParts(seller, { query: 'FAB-001' }, signal);
  const { part_number, description, unit } = parts.items[0];
  const line = {
    ...emptyLine(),
    part_number,
    description,
    unit,
    quantity: '6',
    unit_price: '12.50',
    tax_pct: '0',
  };
  const doc = { ...emptyOrder(), ordered_on: '2026-12-07', lines: [line] };
  expect(validateDocument(doc, false)).toBeUndefined();
  expect(validateDocument(doc, true)).toBe('Enter the account number.');
  const order = {
    ...doc,
    account_number: 'DEMO-01',
    customer: 'Sample Equipment',
    customer_po: 'PO-104',
    bill_to: 'Sample Equipment, Accounts',
    ship_to: 'Sample Equipment, East dock',
    terms: 'Net 30',
    currency: 'USD',
  };
  // The review now focuses the first missing field. Check each one in isolation.
  for (const [field, message] of [
    ['account_number', 'Enter the account number.'],
    ['customer', 'Enter the customer name.'],
    ['customer_po', 'Enter the customer PO for this order.'],
    ['bill_to', 'Enter the billing address in Bill to.'],
    ['ship_to', 'Enter the delivery address in Ship to.'],
    ['terms', 'Enter the payment terms.'],
    ['currency', 'Set the currency for this order.'],
  ] as const) {
    expect(validateDocument({ ...order, [field]: '' }, true), field).toBe(message);
  }
  expect(validateDocument(order, true)).toMatch(/requested, promised and required dates/);
  Object.assign(line, {
    requested_on: '2027-01-12',
    promised_on: '2027-01-14',
    required_on: '2027-01-08',
  });
  const draft = await submit({
    action: 'save',
    order_id: null,
    expected_revision: null,
    expected_generation: null,
    reason: '',
    document: order,
  });
  const id = draft.document.lines[0].line_id!;
  expect(draft.origin).toBeNull();
  expect(draft.order).toMatchObject({ status: 'draft', order_number: 'CS-000014' });
  expect(draft.balances[id]).toMatchObject({ projected: '0', first_promised_on: null });
  expect(draft.totals?.total).toBe('75.00');
  const opened = await submit({
    action: 'confirm',
    order_id: draft.order.order_id,
    expected_revision: draft.order.revision,
    expected_generation: draft.generation_id,
    reason: 'Customer accepted six brackets for January 14.',
  });
  expect(opened.order).toMatchObject({
    status: 'open',
    due_on: '2027-01-08',
    order_number: 'CS-000014',
  });
  expect(opened.balances[id]).toMatchObject({ projected: '6', first_promised_on: '2027-01-14' });
});

it('adds a second dated release without moving the regular line or double counting the blanket', async () => {
  const submit = exercise('blanket');
  const orders = await salesList(seller, {}, signal);
  const selected = orders.items.find((item) => item.order_number === 'CS-000015')!;
  const record = await salesDetail(seller, { order_id: selected.order_id }, signal);
  const [regular, blanket] = record.document.lines;
  expect(record.balances[blanket.line_id!]).toMatchObject({ unreleased: '40', projected: '10' });
  blanket.releases.push({
    ...emptyDelivery(),
    quantity: '15',
    requested_on: '2027-02-11',
    promised_on: '2027-02-12',
    required_on: '2027-02-09',
  });
  const updated = await submit({
    action: 'amend',
    order_id: selected.order_id,
    expected_revision: selected.revision,
    expected_generation: record.generation_id,
    reason: 'Customer requested 15 more plates for February.',
    document: record.document,
  });
  expect(updated.document.lines[0]).toEqual(regular);
  expect(updated.balances[regular.line_id!].projected).toBe('4');
  expect(updated.balances[blanket.line_id!]).toMatchObject({ unreleased: '25', projected: '25' });
  expect(
    updated.document.lines[1].releases.map((r) => updated.balances[r.line_id!].projected),
  ).toEqual(['10', '15']);
  expect(updated.totals?.total).toBe('150.00');
});

it('keeps the original copy and hold exercises independent of the new examples', async () => {
  const submit = exercise();
  const held = await submit({
    action: 'hold',
    order_id: '12',
    expected_revision: '3',
    expected_generation: seller.generation,
    reason: 'Check dock.',
  });
  const id = held.document.lines[0].line_id!;
  expect(held.balances[id]).toMatchObject({ fulfilled: '3', remaining: '7', projected: '0' });
  const open = await submit({
    action: 'resume',
    order_id: '12',
    expected_revision: '4',
    expected_generation: seller.generation,
    reason: 'Dock confirmed.',
  });
  expect(open.balances[id].projected).toBe('7');
  const duplicate = await submit({
    action: 'duplicate',
    order_id: null,
    expected_revision: null,
    expected_generation: seller.generation,
    reason: '',
    template: {
      source: 'pcmrp',
      revision: null,
      order_number: 'SO-10',
      selected: ['demand:SO-10:FAB-001:1'],
    },
  });
  expect(duplicate.origin?.order_number).toBe('SO-10');
  expect(duplicate.balances[duplicate.document.lines[0].line_id!]).toMatchObject({
    fulfilled: '0',
    remaining: '10',
  });
});
