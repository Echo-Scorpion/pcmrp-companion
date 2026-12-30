import { expect, it, vi } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { purchaseTrace } from './purchaseClient';
import { relativeRevision, traceAction, traceObligations } from './purchaseTraceRules';
import type { PurchaseTraceEvent } from './generated/types.gen';

const read = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getPurchaseOrder: read }));

const arrival: PurchaseTraceEvent = {
  ...recordedOrder().history[0],
  verified: true,
  issued_revision: '14',
  receiver_number: '000119',
  po_number: '002071',
  quotes: [
    {
      request_id: '2',
      supplier_id: '002',
      reference: '00057',
      reply_revision: '2',
      stock_quantity: '20',
      stock_unit: 'EA',
      part_number: '000071',
    },
  ],
};

it('keeps each page on this order, buyer and revision and checks the posted Receiver', async () => {
  const order = recordedOrder();
  const buyer = {
    context: { instance_id: '11111111-1111-4111-8111-111111111111', actor_sid: 'test-operator' },
    onAccessLost: vi.fn(),
  };
  const trace = { through: '16', events: [arrival], next_after: null };
  const data = {
    context: buyer.context,
    contract: 'companion-v1',
    order,
    supports_trace: true,
    trace,
  };
  function request(change: object, after = '15') {
    read.mockResolvedValueOnce({ response: { status: 200 }, data: { ...data, ...change } });
    return purchaseTrace(buyer, order, new AbortController().signal, after);
  }
  expect(await request({})).toEqual(trace);
  expect(read.mock.calls[0][0].body).toEqual({
    order_id: '93',
    trace: { through: '16', after: '15' },
  });
  const pending = {
    ...arrival,
    revision: '15',
    status: 'sending',
    verified: false,
    receiver_number: null,
    quotes: [],
  };
  const page = { ...trace, events: [pending], next_after: '15' };
  expect(await request({ trace: page }, '14')).toEqual(page);
  await expect(request({ trace: { ...page, next_after: null } }, '14')).rejects.toThrow(/Refresh/);
  await expect(request({}, '14')).rejects.toThrow(/Refresh/);
  for (const bad of [
    { order: { ...order, order_id: '999' } },
    { order: { ...order, revision: '17' } },
    { supports_trace: false },
    { trace: null },
    { trace: { ...trace, through: '15' } },
    { trace: { ...trace, next_after: '16' } },
    { trace: { ...trace, events: [] } },
    ...[
      { revision: '16.0' },
      { po_number: '002072' },
      { receiver_number: '000117' },
      { verified: false },
      { action: 'reject_receipt' },
      { status: 'uncertain' },
      { quotes: null },
    ].map((change) => ({ trace: { ...trace, events: [{ ...arrival, ...change }] } })),
  ])
    await expect(request(bad)).rejects.toThrow(/Refresh/);
  await expect(request({ context: { ...buyer.context, actor_sid: 'other' } })).rejects.toThrow(
    /access changed/,
  );
  expect(buyer.onAccessLost).toHaveBeenCalledOnce();
});

it('keeps holds, open orders and supplier responses distinct, even after cancellation', () => {
  const order = recordedOrder();
  const debit = order.receipts[2];
  delete debit.credit;
  delete debit.replacement_order_id;
  expect(traceObligations(order)).toEqual([
    '000071 · 6 EA open',
    '000071 · 2 EA on hold · Receiver 000117',
    'Debit 000984 · awaiting supplier response',
  ]);
  debit.credit = { resolution: 'replacement_agreement', reference: 'REPLACE-2' };
  debit.replacement_open_quantity = '1.005';
  expect(traceObligations(order).at(-1)).toBe('Debit 000984 · 1.005 EA in replacements due');
  order.status = 'cancelled';
  expect(traceObligations(order)).not.toContain('000071 · 6 EA open');
  expect(traceObligations(order)).toContain('Debit 000984 · 1.005 EA in replacements due');
  debit.replacement_open_quantity = '0';
  expect(traceObligations(order)).toEqual(['000071 · 2 EA on hold · Receiver 000117']);
});

it('marks later revisions without rounding and never labels an unverified action as posted', () => {
  expect(relativeRevision('9007199254740993', '9007199254740992')).toBe(
    'After revision 9007199254740992',
  );
  expect(relativeRevision('9', '10')).toBe('Before revision 10');
  expect(relativeRevision('10', '10')).toBe('Selected revision 10');
  expect(traceAction({ ...arrival, status: 'sending', verified: false })).toContain('requested');
  expect(traceAction({ ...arrival, verified: false })).toContain('unverified');
  expect(traceAction(arrival)).toBe('Received');
});
