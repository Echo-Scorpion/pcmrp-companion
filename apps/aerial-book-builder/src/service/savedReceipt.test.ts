import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { MemoryStorage } from '../pilot/testFixtures';
import { context } from './reportTestFixtures';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { collectDeviceWork, operatorWork, reviewLists } from './operatorRecovery';
import { registerUnconfirmedOrders } from './postedRecovery';
import { receiptMatch, removeReference, saveReference, savedReceipts } from './savedReceipt';
import { ReceiptReference, ReceiptResult } from './ReceiptReference';
import type { InventorySession } from './inventorySession';
import type { UnconfirmedPost } from './purchaseClient';

const other = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
const attempt: UnconfirmedPost['attempt'] = {
  order: { ...recordedOrder(), revision: '10' },
  input: {
    action: 'receive_po',
    receipt: {
      packing_slip: 'PRIVATE-SLIP',
      stock_quantity: '7',
      line_id: '1',
      received_date: '2026-12-20',
    },
  },
  commandId: crypto.randomUUID(),
};

function fixture() {
  const storage = new MemoryStorage();
  saveReference(storage, context, attempt);
  const [saved] = savedReceipts(storage, context);
  return { storage, saved };
}

it('survives removal of the original board without copying order data or offering to post again', () => {
  const { storage, saved } = fixture();
  const id = attempt.order.order_id;
  const raw = storage.getItem(storage.key(0)!)!;
  expect(JSON.stringify(Object.keys(JSON.parse(raw)).sort())).toBe(
    JSON.stringify(['action', 'command', 'context', 'order', 'revision']),
  );
  expect(raw).not.toContain('PRIVATE-SLIP');
  expect(raw).not.toContain(attempt.order.document.supplier_name);
  const stop = registerUnconfirmedOrders(context, [{ orderId: id, commandId: attempt.commandId }]);
  expect(collectDeviceWork(storage, context, true, true).entries).toHaveLength(1);
  stop();
  expect(collectDeviceWork(storage, other, true, true).entries).toHaveLength(0);
  expect(collectDeviceWork(storage, context, true, false).entries).toHaveLength(0);
  expect(collectDeviceWork(storage, context, false, true).entries).toHaveLength(0);
  expect(collectDeviceWork(storage, context, true, true).entries).toMatchObject([
    { orderId: id, receipt: saved },
  ]);
  const html = renderToStaticMarkup(
    createElement(ReceiptReference, { saved, session: {} as InventorySession, open: vi.fn() }),
  );
  expect(html).toContain('Check receipt');
  expect(html).not.toMatch(/Retry|PRIVATE-SLIP|Submit|Post again/);
  expect(html).not.toContain(attempt.commandId);
  expect(html).not.toContain(context.actor_sid);
});

it('keeps different local and shared attempts on one order visible and combines only a proven match', () => {
  const { storage, saved } = fixture();
  const second = { orderId: saved.order, commandId: crypto.randomUUID() };
  const stop = registerUnconfirmedOrders(context, [second]);
  try {
    const active = collectDeviceWork(storage, context, true, true).entries;
    expect(active).toMatchObject([{ receipt: saved, commandId: saved.command }, second]);
    const response = {
      contract: 'companion-v1',
      context,
      jobs: [],
      documents_available: true,
      has_more_orders: false,
      orders: [{ order_id: saved.order, operation: saved.action, status: 'uncertain' }],
    };
    const pending = (id?: string) =>
      operatorWork(
        {
          ...response,
          orders: response.orders.map((order) =>
            id === undefined ? order : { ...order, command_id: id },
          ),
        },
        context,
        true,
      ).entries;
    const shared = pending(second.commandId);
    expect(reviewLists(shared, active).shared).toEqual([]);
    expect(reviewLists(shared, active).device[1].title).toContain('uncertain');
    expect(reviewLists(pending(), active).shared).toHaveLength(1);
    expect(() => pending('invalid')).toThrow();
    stop();
    const reopened = collectDeviceWork(storage, context, true, true).entries;
    expect(reviewLists(shared, reopened)).toEqual({ shared, device: reopened });
    expect(reviewLists(pending(saved.command), reopened).device[0]).toMatchObject({
      receipt: saved,
      title: expect.stringContaining('uncertain'),
    });
  } finally {
    stop();
  }
});

it('requires the matching employee, command, order, operation and later revision, including after later work', () => {
  const { saved } = fixture();
  const item = {
    command_id: saved.command,
    operation: 'receive_po',
    receiver_number: '001278',
    posted_revision: '12',
  };
  const order = { order_id: saved.order, revision: '14', receipts: [item] };
  const reply = { contract: 'companion-v1', context, order };
  expect(receiptMatch(saved, reply)).toEqual({ revision: '12', receiver: '001278' });
  const pending = { ...order, status: 'uncertain', pending_operation: 'receive_po' };
  expect(receiptMatch(saved, { ...reply, order: { ...pending, revision: '12' } })).toBeNull();
  expect(receiptMatch(saved, { ...reply, order: pending })).toEqual({
    revision: '12',
    receiver: '001278',
  });
  for (const change of [
    { command_id: crypto.randomUUID() },
    { operation: 'correct_receipt' },
    { receiver_number: 'private' },
    { posted_revision: '10' },
    { posted_revision: '15' },
  ]) {
    expect(
      receiptMatch(saved, { ...reply, order: { ...order, receipts: [{ ...item, ...change }] } }),
    ).toBeNull();
  }
  expect(receiptMatch(saved, { ...reply, context: other })).toBeNull();
  expect(receiptMatch(saved, { ...reply, order: { ...order, order_id: '999' } })).toBeNull();
  expect(receiptMatch(saved, { ...reply, order: { ...order, receipts: [item, item] } })).toBeNull();
  expect(
    receiptMatch(saved, {
      ...reply,
      order: { ...order, receipt_command_id: saved.command, receipts: [] },
    }),
  ).toBeNull();
});

it('lets the employee acknowledge an exact rejection even after a newer receipt starts', () => {
  const { storage, saved } = fixture();
  for (let i = 1; i < 24; i++)
    saveReference(storage, context, { ...attempt, commandId: crypto.randomUUID() });
  const next = { ...attempt, commandId: crypto.randomUUID() };
  expect(() => saveReference(storage, context, next)).toThrow();
  const refusal = {
    command_id: saved.command,
    operation: saved.action,
    outcome: 'conflict',
    revision: '12',
  };
  const reply = {
    contract: 'companion-v1',
    context,
    order: {
      order_id: saved.order,
      revision: '14',
      receipts: [],
      status: 'uncertain',
      pending_operation: 'receive_po',
      receipt_rejection: refusal,
    },
  };
  const proof = receiptMatch(saved, reply);
  expect(proof).toEqual({ revision: '12', rejected: true });
  const html = renderToStaticMarkup(
    createElement(ReceiptResult, {
      proof: proof!,
      open: vi.fn(),
      clear: vi.fn(),
      removed: undefined,
    }),
  );
  expect(html).toContain('Nothing was posted for this request');
  expect(html).toContain('View revision 12');
  expect(html).toContain('Acknowledge rejection');
  expect(html).not.toMatch(/Receiver|Retry|Remove verified/);
  expect(html).not.toContain(saved.command);
  expect(removeReference(storage, saved)).toBe(true);
  saveReference(storage, context, next);
  expect(savedReceipts(storage, context)).toHaveLength(24);
});

it('never infers a no-op from absence, another command, an uncertain result or contradictory evidence', () => {
  const { saved } = fixture();
  const refusal = {
    command_id: saved.command,
    operation: saved.action,
    outcome: 'conflict',
    revision: '12',
  };
  const reply = {
    contract: 'companion-v1',
    context,
    order: {
      order_id: saved.order,
      revision: '12',
      receipts: [],
      status: 'partial',
      receipt_rejection: refusal,
    },
  };
  for (const change of [
    { command_id: crypto.randomUUID() },
    { operation: 'correct_receipt' },
    { revision: '11' },
    { revision: '13' },
    { outcome: 'unknown' },
    { outcome: 'uncertain' },
    { outcome: 'verified' },
  ]) {
    const order = { ...reply.order, receipt_rejection: { ...refusal, ...change } };
    expect(receiptMatch(saved, { ...reply, order })).toBeNull();
  }
  for (const change of [
    { receipt_rejection: undefined },
    { receipt_command_id: crypto.randomUUID() },
    { revision: '11' },
    { status: 'sending' },
    { pending_operation: 'receive_po' },
    {
      receipts: [
        {
          command_id: saved.command,
          receiver_number: '000111',
          operation: saved.action,
          posted_revision: '12',
        },
      ],
    },
  ]) {
    expect(receiptMatch(saved, { ...reply, order: { ...reply.order, ...change } })).toBeNull();
  }
  expect(receiptMatch(saved, { ...reply, context: other })).toBeNull();
});

it('removes only the exact reference and declines damaged records without overwriting them', () => {
  const { storage, saved } = fixture();
  saveReference(storage, context, { ...attempt, commandId: crypto.randomUUID() });
  expect(removeReference(storage, { ...saved, context: other })).toBe(false);
  expect(removeReference(storage, saved)).toBe(true);
  expect(savedReceipts(storage, context)).toHaveLength(1);
  const key = storage.key(0)!;
  storage.setItem(key, '{}');
  expect(collectDeviceWork(storage, context, true, true).incomplete).toBe(true);
  expect(storage.getItem(key)).toBe('{}');
});
