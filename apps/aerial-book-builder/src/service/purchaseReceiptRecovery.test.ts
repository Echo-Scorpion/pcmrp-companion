import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryStorage } from '../pilot/testFixtures';
import { trackPostingResult } from './postedRecovery';
import { savedReceipts } from './savedReceipt';
import { confirmedPurchaseWork } from './purchasePosting';
import type { ReceiptEntry } from './generated/types.gen';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { actOnOrder, checkPostingResult, UnconfirmedPost } from './purchaseClient';

const { post, read } = vi.hoisted(() => ({ post: vi.fn(), read: vi.fn() }));
vi.mock('./client', () => ({ updatePurchaseOrder: post, getPurchaseOrder: read }));
const buyer = {
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  },
  onAccessLost: vi.fn(),
};
const order = recordedOrder();
const event = {
  action: 'receive_po' as const,
  receipt: {
    line_id: order.document.lines[0].line_id,
    stock_quantity: '3',
    packing_slip: 'NEW-93',
    received_date: '2026-12-14',
  },
};
const signal = new AbortController().signal;
function reply(value: typeof order) {
  return {
    response: { status: 200 },
    data: { contract: 'companion-v1', context: buyer.context, order: value },
  };
}

beforeEach(() => {
  vi.stubGlobal('window', { localStorage: new MemoryStorage() });
  post.mockReset().mockResolvedValue({ response: { status: 503 } });
  read.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});
const saved = () => savedReceipts(window.localStorage, buyer.context);

function posted(commandId: string, changes: Partial<ReceiptEntry> = {}): ReceiptEntry {
  return {
    ...event.receipt,
    command_id: commandId,
    posted_revision: '18',
    receiver_number: '000120',
    operation: event.action,
    actor: 'A. Receiver',
    reason: '',
    recorded_at: '2026-12-14T14:04:00Z',
    ...changes,
  };
}

function originalId() {
  return post.mock.calls[0][0].headers['X-PCMRP-Command-Id'] as string;
}

function settled() {
  const latest = order.history[0];
  return {
    ...order,
    revision: '18',
    history: [
      { ...latest, action: event.action, revision: '18' },
      { ...latest, action: event.action, revision: '17', status: 'sending' as const },
      ...order.history,
    ],
    receipts: [...order.receipts, posted(originalId(), { command_id: null })],
  };
}

it('persists before dispatch and survives closing after the service committed a partial receipt', async () => {
  const owner = new AbortController();
  let atSend: ReturnType<typeof saved> | undefined;
  post.mockImplementationOnce(async () => {
    atSend = saved();
    const accepted = reply(settled());
    owner.abort();
    return accepted;
  });
  await expect(actOnOrder(buyer, order, event, owner.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(atSend).toMatchObject([
    { order: order.order_id, revision: order.revision, command: originalId() },
  ]);
  expect(saved()).toEqual(atSend);
  expect(read).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(1);
});

it('does not dispatch a new receipt when the scoped lookup cannot be saved', async () => {
  vi.spyOn(window.localStorage, 'setItem').mockImplementationOnce(() => {
    throw new Error('Device full');
  });
  await expect(actOnOrder(buyer, order, event, signal)).rejects.toThrow(/nothing was sent/i);
  expect(post).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it('does not turn a confirmed result into a failed save if device cleanup is unavailable', async () => {
  vi.spyOn(window.localStorage, 'removeItem').mockImplementationOnce(() => {
    throw new Error('Storage unavailable');
  });
  post.mockImplementationOnce(async () => reply(settled()));
  await expect(actOnOrder(buyer, order, event, signal)).resolves.toBeDefined();
  expect(saved()).toMatchObject([{ command: originalId() }]);
  expect(post).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
});

it('removes the reminder after receiving the direct confirmed stock movement', async () => {
  post.mockImplementationOnce(async () => reply(settled()));
  const result = await actOnOrder(buyer, order, event, signal);
  expect(confirmedPurchaseWork(result.order, null)).toBe(true);
  expect(saved()).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

it('accepts an immediate stock-only receipt with no freight due while requiring evidence on readback', async () => {
  const before = {
    ...order,
    freight_summary: { approved: '0', assigned: '0', remaining: '0', extra: '0', invoices: [] },
  };
  post.mockImplementationOnce(async () => {
    const result = settled();
    return reply({
      ...result,
      revision: '17',
      receipts: [
        ...order.receipts,
        posted(originalId(), { command_id: undefined, posted_revision: '17' }),
      ],
      history: [{ ...result.history[0], revision: '17' }, ...order.history],
    });
  });
  const current = await actOnOrder(buyer, before, event, signal);
  expect(current.order.receipts.at(-1)?.receiver_number).toBe('000120');
  expect(saved()).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  const commandId = originalId();
  read.mockResolvedValueOnce(
    reply({ ...settled(), receipts: [...order.receipts, posted(commandId)] }),
  );
  await expect(
    checkPostingResult(buyer, { order: before, input: event, commandId }, signal),
  ).rejects.toBeInstanceOf(UnconfirmedPost);
  expect(post).toHaveBeenCalledTimes(1);
});

it('never assumes a nonzero charge was recorded on a direct reply', async () => {
  const before = {
    ...order,
    freight_summary: { approved: '4', assigned: '0', remaining: '4', extra: '0', invoices: [] },
  };
  post.mockImplementationOnce(async () => reply(settled()));
  read.mockRejectedValueOnce(new Error('Offline'));
  await expect(actOnOrder(buyer, before, event, signal)).rejects.toBeInstanceOf(UnconfirmedPost);
  expect(saved()).toMatchObject([{ command: originalId() }]);
  expect(post).toHaveBeenCalledTimes(1);
});

it('retains contradictory evidence when an unresolved revision also claims a stock movement', async () => {
  read.mockImplementationOnce(() =>
    reply({
      ...order,
      revision: '18',
      status: 'uncertain',
      pending_operation: event.action,
      receipts: [...order.receipts, posted(originalId())],
    }),
  );
  await expect(actOnOrder(buyer, order, event, signal)).rejects.toBeInstanceOf(UnconfirmedPost);
  expect(saved()).toMatchObject([{ command: originalId() }]);
  expect(post).toHaveBeenCalledTimes(1);
});

it.each(['missing history', 'wrong movement', 'malformed quantity', 'newer revision'] as const)(
  'keeps a direct reply with %s unresolved without a second write',
  async (problem) => {
    post.mockImplementationOnce(async () => {
      const result = settled();
      if (problem === 'missing history') return reply({ ...result, history: null! });
      if (problem === 'wrong movement') result.receipts.at(-1)!.packing_slip = 'OTHER';
      if (problem === 'malformed quantity') result.receipts.at(-1)!.stock_quantity = 'invalid';
      if (problem === 'newer revision') result.revision = '22';
      return reply(result);
    });
    read.mockRejectedValueOnce(new Error('Offline'));
    await expect(actOnOrder(buyer, order, event, signal)).rejects.toBeInstanceOf(UnconfirmedPost);
    expect(saved()).toMatchObject([{ command: originalId() }]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  },
);

it('keeps a directly reported uncertain receipt pending until the original movement is verified', async () => {
  post.mockResolvedValueOnce(
    reply({ ...order, revision: '18', status: 'uncertain', pending_operation: event.action }),
  );
  const result = await actOnOrder(buyer, order, event, signal);
  expect(confirmedPurchaseWork(result.order, null)).toBe(false);
  const commandId = originalId();
  expect(saved()).toMatchObject([{ command: commandId }]);
  read.mockResolvedValueOnce(
    reply({
      ...order,
      revision: '20',
      receipts: [...order.receipts, posted(commandId, { posted_revision: '20' })],
    }),
  );
  const verified = await checkPostingResult(buyer, { order, input: event, commandId }, signal);
  expect(confirmedPurchaseWork(verified.order, null)).toBe(true);
  expect(saved()).toEqual([]);
  expect(post).toHaveBeenCalledTimes(1);
});

it('clears a direct conflict without recording shared work', async () => {
  post.mockImplementationOnce(async () => {
    const rejected = settled();
    rejected.history[0] = { ...rejected.history[0], action: 'conflict' };
    return reply({ ...rejected, receipts: order.receipts });
  });
  const result = await actOnOrder(buyer, order, event, signal);
  expect(confirmedPurchaseWork(result.order, 'Nothing was posted.')).toBe(false);
  expect(saved()).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

it('keeps the reference through an access failure or disputed command', async () => {
  for (const [status, error] of [
    [403, 'forbidden'],
    [409, 'changed_command'],
  ] as const) {
    post.mockResolvedValueOnce({ response: { status }, error: { error } });
    await expect(actOnOrder(buyer, order, event, signal)).rejects.toThrow();
    expect(saved()).toMatchObject([{ command: originalId() }]);
  }
  expect(read).not.toHaveBeenCalled();
});

it('keeps a lost receipt unresolved after an unrelated supplier acknowledgment', async () => {
  read.mockResolvedValueOnce(
    reply({
      ...order,
      revision: '17',
      history: [
        {
          revision: '17',
          action: 'acknowledge',
          status: order.status,
          reason: '',
          actor: 'Another buyer',
          recorded_at: '2026-12-14T14:04:00Z',
        },
        ...order.history,
      ],
    }),
  );
  await expect(actOnOrder(buyer, order, event, signal)).rejects.toBeInstanceOf(UnconfirmedPost);
  expect(post).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(['sending', 'uncertain'] as const)(
  'only opens verification for this %s receipt',
  async (status) => {
    const pending = {
      ...order,
      revision: status === 'sending' ? '17' : '18',
      pending_operation: 'receive_po' as const,
      status,
    };
    read.mockResolvedValueOnce(reply(pending));
    await expect(actOnOrder(buyer, order, event, signal)).rejects.toBeInstanceOf(UnconfirmedPost);
    const commandId = originalId();
    read.mockResolvedValueOnce(reply({ ...pending, receipt_command_id: commandId }));
    const current = await checkPostingResult(buyer, { order, input: event, commandId }, signal);
    expect(current.order).toMatchObject(pending);
    expect(confirmedPurchaseWork(current.order, null)).toBe(false);
    expect(saved()).toMatchObject([{ command: commandId }]);
    const live = { [order.order_id]: { order, input: event, commandId } };
    const tracking = trackPostingResult(live, current.order);
    // The account summary still sees one pending item. No receipt body is
    // retained in this marker and the order can now offer Verify.
    expect(tracking).toEqual({ [order.order_id]: 'verification' });
    expect(trackPostingResult(tracking, settled())).toEqual({});
    expect(post).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
  },
);

it('checks a conclusive rejection even after another receipt starts on the same order', async () => {
  read.mockRejectedValueOnce(new Error('Offline'));
  await expect(actOnOrder(buyer, order, event, signal)).rejects.toBeInstanceOf(UnconfirmedPost);
  const commandId = originalId();
  expect(saved()).toMatchObject([{ command: commandId }]);
  const refusal = {
    command_id: commandId,
    operation: event.action,
    outcome: 'conflict' as const,
    revision: '18',
  };
  const current = {
    ...order,
    revision: '20',
    status: 'uncertain' as const,
    pending_operation: event.action,
  };
  const attempt = { order, input: event, commandId };
  read.mockResolvedValueOnce(
    reply({ ...current, receipt_rejection: { ...refusal, command_id: crypto.randomUUID() } }),
  );
  await expect(checkPostingResult(buyer, attempt, signal)).rejects.toBeInstanceOf(UnconfirmedPost);
  expect(saved()).toHaveLength(1);
  read.mockResolvedValueOnce(reply({ ...current, receipt_rejection: refusal }));
  const checked = await checkPostingResult(buyer, attempt, signal);
  expect(confirmedPurchaseWork(checked.order, null)).toBe(false);
  expect(saved()).toEqual([]);
  expect(post).toHaveBeenCalledTimes(1);
});

it('confirms the original receipt even after another employee verifies it and the PO advances again', async () => {
  post.mockRejectedValueOnce(new Error('Disconnected'));
  read.mockImplementationOnce(() =>
    reply({
      ...order,
      revision: '21',
      receipts: [
        ...order.receipts,
        posted(originalId(), { posted_revision: '20', stock_quantity: '3.000' }),
      ],
    }),
  );
  const result = await actOnOrder(buyer, order, event, signal);
  expect(result.order.receipts.at(-1)?.receiver_number).toBe('000120');
  expect(saved()).toEqual([]);
  expect(read).toHaveBeenCalledWith({
    signal,
    headers: { 'X-PCMRP-Contract': 'companion-v1' },
    body: { order_id: order.order_id, receipt_command_id: originalId() },
  });
  expect(post).toHaveBeenCalledTimes(1);
});

it.each<Partial<ReceiptEntry>>([
  { command_id: undefined },
  { command_id: '22222222-3333-4444-8555-666666666666' },
  { posted_revision: '16' },
  { posted_revision: '19' },
  { posted_revision: undefined },
  { receiver_number: '000117' },
  { line_id: '00000000-3333-4444-8555-666666666666' },
  { operation: 'accept_receipt' },
  { packing_slip: 'NEW-94' },
  { slip_quantity: '4' },
  { inspection_revision: '7' },
  { received_date: '2026-12-15' },
  { area: 'Hold' },
  { stock_quantity: '3.001' },
  { reason: 'Another receipt' },
])('rejects missing, stale or conflicting receipt evidence %j', async (changes) => {
  read.mockImplementationOnce(() =>
    reply({
      ...order,
      revision: '18',
      receipts: [...order.receipts, posted(originalId(), changes)],
    }),
  );
  await expect(actOnOrder(buyer, order, event, signal)).rejects.toBeInstanceOf(UnconfirmedPost);
  expect(post).toHaveBeenCalledTimes(1);
});

it('requires verified shipment freight before confirming a lost receipt reply', async () => {
  const commandId = '22222222-3333-4444-8555-666666666666';
  const input = {
    ...event,
    extra_freight: { amount: '2.50', reviewed_shipment_total: '10.50' },
    reason: 'Expedited shipment',
  };
  const recorded = (fee?: string, extra?: string) =>
    reply({
      ...order,
      revision: '18',
      receipts: [
        ...order.receipts,
        posted(commandId, { reason: input.reason, freight_charged: fee, extra_freight: extra }),
      ],
    });
  for (const mismatch of [recorded(), recorded('8.00', '2.50'), recorded('10.50', '1.00')]) {
    read.mockResolvedValueOnce(mismatch);
    await expect(
      checkPostingResult(buyer, { order, input, commandId }, signal),
    ).rejects.toBeInstanceOf(UnconfirmedPost);
  }
  read.mockResolvedValueOnce(recorded('10.50', '2.50'));
  await expect(
    checkPostingResult(buyer, { order, input, commandId }, signal),
  ).resolves.toBeDefined();
  expect(post).not.toHaveBeenCalled();
});

it('requires the original Receiver for an inspection correction', async () => {
  const input = {
    action: 'correct_receipt' as const,
    reason: 'Count adjustment',
    receipt: {
      ...event.receipt,
      stock_quantity: '1',
      area: 'Hold' as const,
      packing_slip: '00081',
      receiver_number: '000117',
    },
  };
  const evidence = (receiver_number: string) =>
    reply({
      ...order,
      revision: '18',
      receipts: [
        ...order.receipts,
        posted(originalId(), {
          ...input.receipt,
          receiver_number,
          operation: input.action,
          reason: input.reason,
        }),
      ],
    });
  read
    .mockImplementationOnce(() => evidence('000119'))
    .mockImplementationOnce(() => evidence('000117'));
  await expect(actOnOrder(buyer, order, input, signal)).rejects.toBeInstanceOf(UnconfirmedPost);
  await expect(
    checkPostingResult(buyer, { order, input, commandId: originalId() }, signal),
  ).resolves.toBeDefined();
  expect(post).toHaveBeenCalledTimes(1);
});

it.each(['sending', 'uncertain'] as const)(
  'restores verification only when an interrupted check still shows the same %s post',
  async (status) => {
    const pending = { ...order, status, pending_operation: 'reject_receipt' as const };
    const input = { action: 'verify' as const };
    read.mockResolvedValueOnce(reply(pending));
    const latest = await actOnOrder(buyer, pending, input, signal);
    expect(latest.order).toEqual(pending);
    for (const change of [
      { pending_operation: 'accept_receipt' as const },
      { pending_operation: null },
      { status: 'open' as const },
      { order_id: '22' },
      { po_number: '111111' },
    ]) {
      read.mockResolvedValueOnce(reply({ ...pending, ...change }));
      await expect(
        checkPostingResult(buyer, { order: pending, input, commandId: originalId() }, signal),
      ).rejects.toBeInstanceOf(UnconfirmedPost);
    }
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0].body.action).toBe('verify');
  },
);

it('drops access instead of looking up a lost response under another employee', async () => {
  const wrong = reply(order);
  wrong.data.context = { ...buyer.context, actor_sid: 'S-1-5-21-1-2-3-2002' };
  const onAccessLost = vi.fn();
  post.mockResolvedValueOnce(wrong);
  await expect(actOnOrder({ ...buyer, onAccessLost }, order, event, signal)).rejects.toThrow(
    /access changed/,
  );
  expect(onAccessLost).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
});

it('keeps unchanged, unreachable and older services on a read-only check', async () => {
  post.mockResolvedValueOnce(reply(order));
  read
    .mockResolvedValueOnce(reply(order))
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce({ response: { status: 400 } });
  await expect(actOnOrder(buyer, order, event, signal)).rejects.toThrow(/do not post/i);
  const attempt = { order, input: event, commandId: originalId() };
  await expect(checkPostingResult(buyer, attempt, signal)).rejects.toThrow(/do not post/i);
  await expect(checkPostingResult(buyer, attempt, signal)).rejects.toThrow(/do not post/i);
  expect(read).toHaveBeenCalledTimes(3);
  expect(post).toHaveBeenCalledTimes(1);
});

it('leaves rejected preflight inputs editable without a readback or replay', async () => {
  post.mockResolvedValueOnce({
    response: { status: 409 },
    error: { error: 'invalid_packing_slip' },
  });
  await expect(actOnOrder(buyer, order, event, signal)).rejects.toThrow(/packing slip.*20/i);
  expect(saved()).toEqual([]);
  expect(post).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
});

it.each(['issue_po', 'amend_po', 'cancel_po'] as const)(
  'refreshes a lost %s from the original order without a second write',
  async (change) => {
    const initial = change === 'issue_po';
    const prior = {
      ...order,
      status: initial ? ('submitted' as const) : ('approved' as const),
      document: { ...order.document, change },
      po_number: initial ? null : order.po_number,
      issued_revision: initial ? null : order.issued_revision,
    };
    const command = { action: initial ? ('approve_issue' as const) : ('issue' as const) };
    const current = {
      ...order,
      revision: '18',
      document: prior.document,
      issued_revision: change === 'cancel_po' ? order.issued_revision : '18',
      status: change === 'cancel_po' ? ('cancelled' as const) : ('open' as const),
    };
    if (initial) post.mockRejectedValueOnce(new Error('Disconnected'));
    read.mockResolvedValueOnce(reply(current));
    const result = await actOnOrder(buyer, prior, command, signal);
    expect(result.order).toEqual(current);
    expect(read.mock.calls[0][0].body).toEqual({ order_id: order.order_id });
    expect(post).toHaveBeenCalledTimes(1);
  },
);

it('keeps an unconfirmed amendment locked on an old, unreachable or unrelated order', async () => {
  const before = {
    ...order,
    status: 'approved' as const,
    document: { ...order.document, change: 'amend_po' as const },
  };
  const input = { action: 'issue' as const };
  read
    .mockResolvedValueOnce(reply(before))
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce(reply({ ...order, revision: '18', po_number: '777777' }))
    .mockResolvedValueOnce(reply({ ...order, revision: '18', order_id: '33333' }))
    .mockResolvedValueOnce(
      reply({ ...before, revision: '18', status: 'uncertain', pending_operation: 'amend_po' }),
    );
  await expect(actOnOrder(buyer, before, input, signal)).rejects.toThrow(
    /Amendment.*Do not post it again/,
  );
  const attempt = { order: before, input, commandId: originalId() };
  for (let i = 0; i < 3; i++)
    await expect(checkPostingResult(buyer, attempt, signal)).rejects.toThrow(
      /Do not post it again/,
    );
  expect((await checkPostingResult(buyer, attempt, signal)).order.pending_operation).toBe(
    'amend_po',
  );
  expect(post).toHaveBeenCalledTimes(1);
});

it.each([
  ['accept_receipt', 'Inspection release'],
  ['reject_receipt', 'Supplier return'],
  ['correct_receipt', 'Receipt correction'],
] as const)('keeps the actual %s visible on a lost reply', async (action, label) => {
  read.mockRejectedValueOnce(new Error('Offline'));
  await expect(actOnOrder(buyer, order, { ...event, action }, signal)).rejects.toThrow(label);
  expect(post).toHaveBeenCalledTimes(1);
});
