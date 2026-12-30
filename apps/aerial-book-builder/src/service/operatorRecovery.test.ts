import { expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecoveryRows } from './RecoveryList';
import { RecoveryTarget } from './RecoveryTarget';
import { WorkspaceVisitContext } from './workspaceVisit';
import { CommandJournal } from '../lib/commandJournal';
import { MemoryStorage } from '../pilot/testFixtures';
import { context, tableIntent } from './reportTestFixtures';
import { printDevice, printReceipt, printRequest } from './reportPrintTestFixtures';
import { PrintIntentJournal } from './reportPrintProtocol';
import { validReportIntent } from './reportProtocol';
import { collectDeviceWork, operatorWork } from './operatorRecovery';
import { registerUnconfirmedOrders } from './postedRecovery';
import { observePrintGroup, observePrintReceipt } from './printFollowUp';

const other = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
const job = '4'.repeat(32);
const pending = {
  context,
  contract: 'companion-v1',
  documents_available: true,
  jobs: [{ job_id: job, operation: 'prepare', kind: 'book', state: 'running' }],
  orders: [{ order_id: '27', operation: 'receive_po', status: 'uncertain' }],
  has_more_orders: false,
};
const group = {
  group_id: crypto.randomUUID(),
  revision: 3,
  admitted: true,
  packet_count: 3,
  attempted: 2,
  submitted: 2,
  uncertain: 0,
};

it('collects my pending Book, missing receipt and paused group without a write, a replay or any other employee', () => {
  const storage = new MemoryStorage();
  const otherCommands = new CommandJournal(
    context.instance_id,
    storage,
    'service-report',
    validReportIntent,
  );
  otherCommands.retain({ ...tableIntent, expected_context: other });
  const unregister = registerUnconfirmedOrders(other, [
    { orderId: '94', commandId: crypto.randomUUID() },
  ]);
  observePrintGroup(storage, context, 'books', job, printDevice, group);
  const saved = vi.spyOn(storage, 'setItem');
  const removed = vi.spyOn(storage, 'removeItem');
  const result = collectDeviceWork(storage, context, true);
  const shared = operatorWork(pending, context, true);
  expect(result.entries).toMatchObject([
    { workflow: 'books', jobId: job, title: 'Paused print group' },
  ]);
  expect(shared.entries).toMatchObject([
    { workflow: 'books', jobId: job },
    { workflow: 'purchase-orders', orderId: '27' },
  ]);
  expect(JSON.stringify(result)).not.toContain(other.actor_sid);
  expect(collectDeviceWork(storage, other, true).entries).toMatchObject([
    { workflow: 'reports' },
    { workflow: 'purchase-orders', orderId: '94' },
  ]);
  expect(saved).not.toHaveBeenCalled();
  expect(removed).not.toHaveBeenCalled();
  const html = renderToStaticMarkup(
    createElement(RecoveryRows, {
      entries: [...shared.entries, ...result.entries],
      onOpen: () => {},
    }),
  );
  expect(html).toContain('Open Purchase Orders Order 27');
  expect(html).toContain('Paused print group');
  expect(html).not.toContain(context.actor_sid);
  expect(html).not.toContain(printDevice);
  expect(html).not.toContain('Retry');
  unregister();
});

it('points to the original job or the original device without selecting for another employee', () => {
  const show = (owner: typeof context) =>
    renderToStaticMarkup(
      createElement(
        WorkspaceVisitContext.Provider,
        {
          value: {
            recovery: {
              context,
              jobId: job,
              workflow: 'work-orders',
              print: { id: group.group_id, device: printDevice },
            },
          },
        },
        createElement(RecoveryTarget, {
          context: owner,
          workflow: 'work-orders',
          open: () => {},
          canOpen: () => false,
        }),
      ),
    );
  expect(show(context)).toContain('Use the device with this saved job');
  expect(show(context)).not.toContain('Select saved job');
  expect(show(other)).toBe('');
});

it('never trusts a service reply for the wrong employee, a made-up destination or a revoked grant', () => {
  expect(() => operatorWork(pending, other, true)).toThrow();
  expect(() =>
    operatorWork({ ...pending, jobs: [{ ...pending.jobs[0], kind: 'other' }] }, context, true),
  ).toThrow();
  expect(() =>
    operatorWork({ ...pending, orders: Array(25).fill(pending.orders[0]) }, context, true),
  ).toThrow();
  expect(operatorWork(pending, context, false).entries).toHaveLength(1);
  const unregister = registerUnconfirmedOrders(context, [
    { orderId: '7', commandId: crypto.randomUUID() },
  ]);
  expect(collectDeviceWork(new MemoryStorage(), context, false).entries).toHaveLength(0);
  unregister();
});

it('retains two submissions on one Report and matches only an identical device and submission', () => {
  const storage = new MemoryStorage();
  const first = printRequest();
  const second = { ...first, submission_id: crypto.randomUUID() };
  const otherDevice = { ...first, device_id: crypto.randomUUID() };
  new PrintIntentJournal(context.instance_id, storage).retain(first);
  for (const request of [first, second, otherDevice])
    observePrintReceipt(storage, printReceipt(request, 'uncertain'));
  const { entries } = collectDeviceWork(storage, context, false);
  expect(entries).toHaveLength(3);
  for (const request of [first, second, otherDevice])
    expect(entries).toContainEqual(
      expect.objectContaining({
        jobId: first.selection.job_id,
        workflow: 'reports',
        print: { id: request.submission_id, device: request.device_id, revision: 6 },
      }),
    );
  expect(collectDeviceWork(storage, other, false).entries).toHaveLength(0);
  const html = renderToStaticMarkup(createElement(RecoveryRows, { entries, onOpen: vi.fn() }));
  expect(html).toContain('Submission ' + second.submission_id.slice(-8));
  expect(html).toContain('Device ' + otherDevice.device_id.slice(-8));
  expect(html).not.toContain(first.printer_name);
  expect(html).not.toContain(first.selection.artifact.sha256);
});

it('keeps the print device, revision and group independent and omits print payloads', () => {
  const storage = new MemoryStorage();
  const request = printRequest();
  new PrintIntentJournal(context.instance_id, storage).retain(request);
  observePrintGroup(storage, context, 'books', job, printDevice, group);
  observePrintGroup(storage, context, 'books', job, crypto.randomUUID(), {
    ...group,
    attempted: 3,
    submitted: 3,
    revision: 4,
  });
  observePrintGroup(storage, context, 'books', job, printDevice, {
    ...group,
    attempted: 3,
    submitted: 3,
    revision: 2,
  });
  const result = collectDeviceWork(storage, context, false);
  expect(result.entries).toHaveLength(2);
  expect(result.entries).toMatchObject([
    { workflow: 'reports', print: { id: request.submission_id, device: printDevice } },
    { workflow: 'books', print: { id: group.group_id, device: printDevice, revision: 3 } },
  ]);
  expect(JSON.stringify(result)).not.toContain(request.printer_name);
  expect(JSON.stringify(result)).not.toContain(request.selection.artifact.sha256);
  observePrintGroup(storage, context, 'books', job, printDevice, {
    ...group,
    attempted: 3,
    submitted: 3,
    revision: 4,
  });
  expect(collectDeviceWork(storage, context, false).entries).toMatchObject([
    { workflow: 'reports' },
  ]);
  expect(new PrintIntentJournal(context.instance_id, storage).load()).toEqual([request]);
});

it('labels damaged or oversized recovery indexes as incomplete without reading arbitrary keys', () => {
  const storage = new MemoryStorage();
  storage.setItem(
    'pcmrp-service:v1:' + context.instance_id + ':book-command:' + crypto.randomUUID(),
    'private, invalid',
  );
  expect(collectDeviceWork(storage, context, false).incomplete).toBe(true);
  for (let i = 0; i < 1000; i++) storage.setItem('k' + i, 'different');
  const key = vi.spyOn(storage, 'key');
  expect(collectDeviceWork(storage, context, false)).toEqual({ entries: [], incomplete: true });
  expect(key).not.toHaveBeenCalled();
});
