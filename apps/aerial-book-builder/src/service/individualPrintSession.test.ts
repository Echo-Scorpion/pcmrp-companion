import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { MemoryStorage } from '../pilot/testFixtures';
import { individualSelection } from './individualFiles';
import { generatedIndividual } from './individualTestFixtures';
import {
  GroupReferenceJournal,
  groupIntentJournal,
  savedPrintRoots,
} from './individualPrintJournal';
import { IndividualPrintSession } from './individualPrintSession';
import type { PrintGroupRequest, PrintGroupStatus } from './individualPrintProtocol';
import { printDevice, printQueue, printReceipt, printRequest } from './reportPrintTestFixtures';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall),
  stops: (() => void)[] = [],
  statuses = new Map<string, PrintGroupStatus>();
const job = generatedIndividual();
job.pdf!.packets.push({
  ...structuredClone(job.pdf!.packets[0]),
  part_number: 'SECOND',
  qty: 2,
  artifact: { ...structuredClone(job.pdf!.packets[0].artifact), artifact_id: '7'.repeat(32) },
});
job.pdf!.artifact.page_count = 4;
job.pdf!.artifact.page_sizes = job.pdf!.packets.flatMap((row) => row.artifact.page_sizes);
const selection = individualSelection(job);
const options = {
  printer_name: printQueue,
  copies: 1,
  staple: 'None',
  direct_pdf_confirmed: true,
  replaces: null,
  replaces_revision: null,
  duplicate_risk_confirmed: false,
} as const;
let dispatches = 0,
  resumes = 0,
  interrupt = false,
  loseSubmit = false,
  loseResume = false,
  device = printDevice;
function makeStatus(request: PrintGroupRequest): PrintGroupStatus {
  const packets = job.pdf!.packets.map((row) => {
    const packet = {
      ...printRequest(individualSelection(job, row.artifact.artifact_id)),
      device_id: request.device_id,
      printer_name: request.printer_name,
      copies: request.copies,
      staple: request.staple,
    };
    return {
      part_number: row.part_number,
      qty: row.qty,
      has_drawing: row.has_drawing,
      request: packet,
      attempted: false,
      receipt: null,
      journal_unavailable: false,
      refused: null,
    } as PrintGroupStatus['packets'][number];
  });
  return { version: 1, request, ordinal: statuses.size + 1, revision: 3, admitted: true, packets };
}
function finish(status: PrintGroupStatus) {
  for (const row of status.packets) {
    if (row.attempted) continue;
    row.attempted = true;
    row.receipt = printReceipt(row.request, interrupt ? 'uncertain' : 'submitted');
    status.revision += 7;
    if (interrupt) break;
  }
}
const journal = (storage: Storage) => groupIntentJournal(selection.context.instance_id, storage);
beforeEach(() => {
  vi.resetAllMocks();
  statuses.clear();
  dispatches = 0;
  resumes = 0;
  interrupt = false;
  loseSubmit = false;
  loseResume = false;
  device = printDevice;
  call.mockImplementation(async (method, params) => {
    if (method === 'service.work-orders.print.history')
      return {
        version: 1,
        device_id: device,
        selection: params,
        groups: [...statuses.values()].map((status) => ({
          group_id: status.request.group_id,
          ordinal: status.ordinal,
          revision: status.revision,
          admitted: status.admitted,
          packet_count: status.packets.length,
          attempted: status.packets.filter((row) => row.attempted).length,
          submitted: status.packets.filter((row) => row.receipt?.state === 'submitted').length,
          uncertain: status.packets.filter((row) => row.receipt?.state === 'uncertain').length,
        })),
      };
    if (method === 'service.work-orders.print.printers')
      return [{ name: printQueue, attributes: 1 }];
    if (method === 'service.work-orders.print.status')
      return structuredClone(statuses.get((params as { group_id: string }).group_id));
    if (method === 'service.work-orders.print.submit') {
      const request = params as PrintGroupRequest;
      let result = statuses.get(request.group_id);
      if (!result) {
        result = makeStatus(request);
        finish(result);
        statuses.set(request.group_id, result);
        dispatches++;
      }
      if (loseSubmit) {
        loseSubmit = false;
        throw new Error('Lost group submission reply');
      }
      return structuredClone(result);
    }
    if (method === 'service.work-orders.print.resume') {
      const params_ = params as { request: PrintGroupRequest; expected_revision: number };
      const result = statuses.get(params_.request.group_id)!;
      if (result.revision !== params_.expected_revision) throw new Error('Revision changed');
      result.revision++;
      finish(result);
      resumes++;
      if (loseResume) {
        loseResume = false;
        throw new Error('Lost group continuation reply');
      }
      return structuredClone(result);
    }
    throw new Error('Unexpected synthetic group edge');
  });
});
afterEach(() => stops.splice(0).forEach((stop) => stop()));
async function fixture(storage = new MemoryStorage()) {
  const session = new IndividualPrintSession(selection, storage),
    stop = session.start();
  stops.push(stop);
  await vi.waitFor(() => expect(session.getSnapshot().busy).toBe(false));
  return { session, storage, stop };
}

it('mount and reconnect read only history without starting or resuming any group', async () => {
  const { session, storage, stop } = await fixture();
  stop();
  await fixture(storage);
  await session.refresh();
  expect(call.mock.calls.every(([method]) => method === 'service.work-orders.print.history')).toBe(
    true,
  );
  expect(dispatches + resumes).toBe(0);
});
it('retains the exact group before native dispatch and publishes compact ordered history', async () => {
  const { session, storage } = await fixture();
  await session.printers();
  const original = call.getMockImplementation()!;
  call.mockImplementation(async (method, params) => {
    if (method === 'service.work-orders.print.submit')
      expect(journal(storage).load()[0].body.request).toEqual(params);
    return original(method, params);
  });
  expect(await session.submit(options)).toBe(true);
  expect(journal(storage).load()).toEqual([]);
  expect(dispatches).toBe(1);
  expect(session.getSnapshot().groups[0].submitted).toBe(2);
  expect(session.getSnapshot().selected!.packets.map((row) => row.qty)).toEqual([3, 2]);
});
it('lost Submit stays pending across reopening and requires explicit exact recovery', async () => {
  const { session, storage, stop } = await fixture();
  await session.printers();
  loseSubmit = true;
  expect(await session.submit(options)).toBe(false);
  const pending = journal(storage).load()[0];
  stop();
  call.mockClear();
  const reopened = (await fixture(storage)).session;
  expect(call).toHaveBeenCalledExactlyOnceWith('service.work-orders.print.history', selection);
  expect(dispatches).toBe(1);
  expect(reopened.getSnapshot().pending).toHaveLength(1);
  expect(await reopened.recover(pending.id)).toBe(true);
  expect(dispatches).toBe(1);
  expect(journal(storage).load()).toEqual([]);
});
it('only explicit acknowledged Resume sends the never-attempted remainder', async () => {
  const { session } = await fixture();
  await session.printers();
  interrupt = true;
  expect(await session.submit(options)).toBe(true);
  const first = structuredClone(session.getSnapshot().selected!.packets[0]);
  expect(await session.resume(false)).toBe(false);
  expect(resumes).toBe(0);
  await session.refresh();
  interrupt = false;
  expect(await session.resume(true)).toBe(true);
  expect(resumes).toBe(1);
  expect(session.getSnapshot().selected!.packets[0]).toEqual(first);
  expect(session.getSnapshot().selected!.packets[1].receipt!.end_doc_confirmed).toBe(true);
});
it('lost Resume reconciliation reads status and never repeats the saved continuation', async () => {
  const { session, storage, stop } = await fixture();
  await session.printers();
  interrupt = true;
  await session.submit(options);
  interrupt = false;
  loseResume = true;
  expect(await session.resume(true)).toBe(false);
  expect(resumes).toBe(1);
  const pending = journal(storage).load()[0];
  stop();
  const reopened = (await fixture(storage)).session;
  call.mockClear();
  expect(await reopened.recover(pending.id)).toBe(true);
  expect(call).toHaveBeenCalledExactlyOnceWith('service.work-orders.print.status', {
    selection,
    group_id: pending.body.request.group_id,
  });
  expect(resumes).toBe(1);
  expect(journal(storage).load()).toEqual([]);
});
it('changed native revision requires renewed review before any Resume', async () => {
  const { session } = await fixture();
  await session.printers();
  interrupt = true;
  await session.submit(options);
  statuses.get(session.getSnapshot().selected!.request.group_id)!.revision++;
  expect(await session.resume(true)).toBe(false);
  expect(resumes).toBe(0);
  expect(session.getSnapshot().message).toContain('confirm again');
});
it('storage failure and copied-device pending intents cannot dispatch', async () => {
  const { session, storage } = await fixture();
  await session.printers();
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('Full');
  });
  expect(await session.submit(options)).toBe(false);
  expect(dispatches).toBe(0);
  expect(session.getSnapshot().storageError).toBe(true);
  vi.restoreAllMocks();
  const otherStorage = new MemoryStorage();
  const request = { ...options, group_id: crypto.randomUUID(), device_id: printDevice, selection };
  const pending = journal(otherStorage).retain({
    kind: 'submit',
    expected_context: selection.context,
    request,
  });
  device = crypto.randomUUID();
  const other = (await fixture(otherStorage)).session;
  expect(await other.recover(pending.id)).toBe(false);
  expect(dispatches).toBe(0);
  expect(journal(otherStorage).load()).toHaveLength(1);
});

it.each([false, true])(
  'full or interleaved device-index admission preserves existing recovery (%s)',
  async (interleaved) => {
    const storage = new MemoryStorage();
    const otherRequest = {
      ...options,
      group_id: crypto.randomUUID(),
      device_id: printDevice,
      selection: { ...selection, job_id: '9'.repeat(32) },
    };
    const existing = journal(storage).retain({
      kind: 'submit',
      expected_context: selection.context,
      request: otherRequest,
    });
    const limit = interleaved ? 999 : 1000;
    for (let index = storage.length; index < limit; index++)
      storage.setItem(`unrelated-${index}`, 'keep');
    const { session } = await fixture(storage);
    await session.printers();
    if (interleaved) {
      const original = storage.setItem.bind(storage);
      vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
        if (key.includes(':work-order-print-command:')) original('concurrent-unrelated', 'keep');
        original(key, value);
      });
    }
    expect(await session.submit(options)).toBe(false);
    expect(dispatches + resumes).toBe(0);
    expect(storage.length).toBe(1000);
    expect(journal(storage).load()).toEqual([existing]);
    expect(storage.getItem('unrelated-1')).toBe('keep');
    if (interleaved) expect(storage.getItem('concurrent-unrelated')).toBe('keep');
  },
);

it('retains per-group observations when switching groups and through a failed read', async () => {
  const { session } = await fixture();
  await session.printers();
  await session.submit(options);
  const first = structuredClone(session.getSnapshot().selected!);
  await session.submit({
    ...options,
    replaces: first.request.group_id,
    replaces_revision: first.revision,
    duplicate_risk_confirmed: true,
  });
  const previous = statuses.get(first.request.group_id)!;
  previous.packets[0].receipt!.observed_at++;
  expect(await session.select(first.request.group_id)).toBe(false);
  await session.refresh();
  expect(await session.select(first.request.group_id)).toBe(false);
  expect(dispatches).toBe(2);
  expect(resumes).toBe(0);
});

it('refuses regressed compact history without replacing verified group details', async () => {
  const { session } = await fixture();
  await session.printers();
  await session.submit(options);
  const previous = structuredClone(session.getSnapshot().selected!);
  statuses.get(previous.request.group_id)!.revision--;
  expect(await session.refresh()).toBe(false);
  expect(session.getSnapshot().selected).toEqual(previous);
});

it('keeps the pending recovery route if independent history cannot be saved before acknowledgement', async () => {
  const { session, storage, stop } = await fixture();
  await session.printers();
  const original = storage.setItem.bind(storage);
  const refusedReference = vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
    if (key.includes(':work-order-print-ref:')) throw new Error('Reference write refused');
    original(key, value);
  });
  expect(await session.submit(options)).toBe(false);
  expect(dispatches).toBe(1);
  const pending = journal(storage).load()[0];
  expect(savedPrintRoots(selection.context.instance_id, selection.context, storage)).toEqual([
    selection,
  ]);
  expect(new GroupReferenceJournal(selection.context.instance_id, storage).load()).toEqual([]);
  stop();
  refusedReference.mockRestore();
  const reopened = (await fixture(storage)).session;
  expect(await reopened.recover(pending.id)).toBe(true);
  expect(dispatches).toBe(1);
  expect(journal(storage).load()).toEqual([]);
  expect(new GroupReferenceJournal(selection.context.instance_id, storage).load()).toHaveLength(1);
  expect(savedPrintRoots(selection.context.instance_id, selection.context, storage)).toEqual([
    selection,
  ]);
});
