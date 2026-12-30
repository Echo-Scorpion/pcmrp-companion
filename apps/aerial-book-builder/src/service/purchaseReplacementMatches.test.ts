import { expect, it, vi } from 'vitest';
import { replacementMatches } from './purchaseClient';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('./client', () => ({ getPurchaseOrder: read }));
const buyer = {
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  },
  onAccessLost: vi.fn(),
};
const order = { order_id: '17', revision: '9' };
const matches = {
  debit_number: '000984',
  deliveries: [
    {
      po_number: '002081',
      receiver_number: '000123',
      packing_slip: 'RET-27',
      received_date: '2026-12-14',
      stock_quantity: '1',
    },
  ],
  limited: false,
};
const detail = { contract: 'companion-v1', context: buyer.context, order };
const reply = { ...detail, replacement_matches: matches };
const lookup = (signal = new AbortController().signal) =>
  replacementMatches(buyer, order, matches.debit_number, signal);

it('scopes suggestions to the current authority, order revision and debit on a read only', async () => {
  read.mockResolvedValueOnce({ response: { status: 200 }, data: reply });
  const signal = new AbortController().signal;
  await expect(lookup(signal)).resolves.toEqual(matches);
  expect(read).toHaveBeenCalledWith({
    headers: { 'X-PCMRP-Contract': 'companion-v1' },
    body: {
      order_id: order.order_id,
      replacement_lookup: {
        expected_context: buyer.context,
        expected_revision: order.revision,
        debit_number: matches.debit_number,
      },
    },
    signal,
  });
});

it('allows manual entry on older workers without turning unavailable data into zero matches', async () => {
  read
    .mockResolvedValueOnce({ response: { status: 422 } })
    .mockResolvedValueOnce({ response: { status: 200 }, data: detail })
    .mockResolvedValueOnce({ response: { status: 503 } });
  await expect(lookup()).resolves.toBeUndefined();
  await expect(lookup()).resolves.toBeUndefined();
  await expect(lookup()).rejects.toThrow();
});

it.each([
  { response: { status: 409 } },
  { response: { status: 200 }, data: { ...reply, order: { ...order, revision: '10' } } },
  { response: { status: 200 }, data: { ...reply, order: { ...order, order_id: '18' } } },
  {
    response: { status: 200 },
    data: { ...reply, replacement_matches: { ...matches, debit_number: '000985' } },
  },
])('discards results for a changed order or different debit', async (response) => {
  read.mockResolvedValueOnce(response);
  await expect(lookup()).resolves.toBe('stale');
});

it('discards late replies and drops access on denied or cross-authority reads', async () => {
  read
    .mockResolvedValueOnce({ response: { status: 200 }, data: reply })
    .mockResolvedValueOnce({ response: { status: 403 } })
    .mockResolvedValueOnce({
      response: { status: 200 },
      data: { ...reply, context: { ...buyer.context, actor_sid: 'S-1-5-21-1-2-3-1002' } },
    });
  const ctl = new AbortController();
  ctl.abort();
  await expect(lookup(ctl.signal)).rejects.toThrow();
  await expect(lookup()).rejects.toThrow(/access changed/);
  await expect(lookup()).rejects.toThrow(/access changed/);
  expect(buyer.onAccessLost).toHaveBeenCalledTimes(2);
});
