import { expect, it, vi } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { approvalChoices, actOnOrder } from './purchaseClient';

const read = vi.hoisted(() => vi.fn());
const write = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getPurchaseOrder: read, updatePurchaseOrder: write }));
vi.mock('./buyerCommand', () => ({
  retainedWrite: (
    _name: string,
    _context: unknown,
    _body: unknown,
    perform: (id: string) => unknown,
  ) => perform('command-id'),
}));
const buyer = {
  context: { instance_id: '11111111-1111-4111-8111-111111111111', actor_sid: 'operator' },
  onAccessLost: vi.fn(),
};
const signal = new AbortController().signal;
const order = { ...recordedOrder(), status: 'submitted' as const };
const base = {
  contract: 'companion-v1',
  context: buyer.context,
  order,
  supports_approval_routes: true,
};

it('only presents a current, unambiguous list of qualified substitutes for the selected proposal', async () => {
  const option = { key: 'c'.repeat(64), name: 'Backup' };
  const choices = { today: '2026-12-24', unavailable: null, people: [option] };
  const check = (other: object) => {
    read.mockResolvedValueOnce({
      response: { status: 200 },
      data: { ...base, approval_choices: choices, ...other },
    });
    return approvalChoices(buyer, order, signal);
  };
  expect(await check({})).toEqual(choices);
  expect(read.mock.calls[0][0].body).toEqual({
    order_id: order.order_id,
    approvers_for: order.revision,
  });
  for (const bad of [
    { order: { ...order, revision: '99' } },
    { order: { ...order, status: 'approved' } },
    { supports_approval_routes: false },
    { approval_choices: undefined },
    { approval_choices: { ...choices, people: [option, option] } },
    { approval_choices: { ...choices, people: [option, { name: 'BACKUP', key: 'd'.repeat(64) }] } },
    { approval_choices: { ...choices, people: [{ ...option, name: 'S-1-5-21-123' }] } },
    { approval_choices: { ...choices, people: [{ ...option, key: 'invalid' }] } },
    { approval_choices: { ...choices, unavailable: 'authority' } },
  ])
    await expect(check(bad)).rejects.toThrow(/Refresh/);
});

it('keeps an independent decision separate and binds an acknowledged substitution to its own revision', async () => {
  const assignment = {
    requested_by: 'A. Reviewer',
    substitute: 'Backup',
    through: '2026-12-24',
    revision: order.revision,
  };
  const route = { ...assignment, expired: false, assigned_to_me: true };
  const saved = {
    ...order,
    status: 'approved',
    revision: '17',
    history: [{ action: 'approve', revision: '17', assignment }],
  };
  write.mockResolvedValue({ response: { status: 200 }, data: { ...base, order: saved } });
  await actOnOrder(buyer, order, { action: 'approve' }, signal);
  expect(write.mock.calls[0][0].body.acting_for).toBeUndefined();
  const mine = { ...order, approval_route: route };
  await actOnOrder(buyer, mine, { action: 'approve' }, signal);
  expect(write.mock.calls[1][0].body.acting_for).toBe(order.revision);
  await expect(
    actOnOrder(
      buyer,
      { ...order, approval_route: { ...route, expired: true } },
      { action: 'approve' },
      signal,
    ),
  ).rejects.toThrow(/expired/);
  expect(write).toHaveBeenCalledTimes(2);
});
