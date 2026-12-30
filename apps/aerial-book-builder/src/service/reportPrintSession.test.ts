import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { MemoryStorage } from '../pilot/testFixtures';
import { ReportPrintSession } from './reportPrintSession';
import { PrintIntentJournal, requestKey } from './reportPrintProtocol';
import type { PrintReceipt, PrintRequest } from './reportPrintProtocol';
import { printDevice, printQueue, printReceipt, printRequest } from './reportPrintTestFixtures';
vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall),
  requests = new Map<string, PrintReceipt>(),
  stops: (() => void)[] = [];
const selected = printRequest().selection;
const options = {
  printer_name: printQueue,
  copies: 1,
  staple: 'None',
  direct_pdf_confirmed: true,
  replaces: null,
  duplicate_risk_confirmed: false,
} as const;
let nativeSubmissions = 0,
  loseReply = false,
  device = printDevice;
beforeEach(() => {
  vi.resetAllMocks();
  requests.clear();
  nativeSubmissions = 0;
  loseReply = false;
  device = printDevice;
  call.mockImplementation(async (method, params) => {
    if (method === 'service.report.print.history')
      return { version: 1, device_id: device, selection: params, receipts: [...requests.values()] };
    if (method === 'service.report.print.printers') return [{ name: printQueue, attributes: 1 }];
    const request = params as PrintRequest;
    if (method === 'service.report.print.submit') {
      let receipt = requests.get(request.submission_id);
      if (receipt && requestKey(receipt.request) !== requestKey(request))
        throw new Error('Changed intent');
      if (!receipt) {
        receipt = printReceipt(request);
        requests.set(request.submission_id, receipt);
        nativeSubmissions++;
      }
      if (loseReply) {
        loseReply = false;
        throw new Error('Response lost after Windows submission');
      }
      return receipt;
    }
    if (method === 'service.report.print.observe') {
      const receipt = requests.get(request.submission_id)!;
      const next = { ...receipt, revision: receipt.revision + 1 };
      requests.set(request.submission_id, next);
      return next;
    }
    throw new Error('Unexpected fixture action');
  });
});
afterEach(() => stops.splice(0).forEach((stop) => stop()));
async function fixture(storage = new MemoryStorage()) {
  const session = new ReportPrintSession(selected, storage),
    stop = session.start();
  stops.push(stop);
  await vi.waitFor(() => expect(session.getSnapshot().busy).toBe(false));
  return { session, storage, stop };
}
const journal = (storage: Storage) => new PrintIntentJournal(selected.context.instance_id, storage);
it('mount and reconnect only read history, with no spool observation or print', async () => {
  const { session, storage, stop } = await fixture();
  expect(call).toHaveBeenCalledExactlyOnceWith('service.report.print.history', selected);
  stop();
  await fixture(storage);
  await session.refresh();
  expect(nativeSubmissions).toBe(0);
  expect(call.mock.calls.every(([method]) => method === 'service.report.print.history')).toBe(true);
});
it('retains the device-bound exact intent before native IPC', async () => {
  const { session, storage } = await fixture();
  await session.printers();
  const original = call.getMockImplementation()!;
  call.mockImplementation(async (method, params) => {
    if (method === 'service.report.print.submit') expect(journal(storage).load()).toEqual([params]);
    return original(method, params);
  });
  expect(await session.submit(options)).toBe(true);
  expect(nativeSubmissions).toBe(1);
  expect(journal(storage).load()).toEqual([]);
  expect(session.getSnapshot().receipts[0].end_doc_confirmed).toBe(true);
});
it('lost receipt is recovered by a readonly reopen with no second native submission', async () => {
  const { session, storage, stop } = await fixture();
  await session.printers();
  loseReply = true;
  expect(await session.submit(options)).toBe(false);
  const pending = journal(storage).load()[0];
  expect(pending.device_id).toBe(printDevice);
  expect(nativeSubmissions).toBe(1);
  stop();
  call.mockClear();
  const reopened = await fixture(storage);
  expect(reopened.session.getSnapshot().pending).toEqual([]);
  expect(reopened.session.getSnapshot().receipts).toHaveLength(1);
  expect(call).toHaveBeenCalledExactlyOnceWith('service.report.print.history', selected);
  expect(nativeSubmissions).toBe(1);
});
it('an intent that never arrived requires explicit exact recovery after reopening', async () => {
  const storage = new MemoryStorage(),
    pending = printRequest(selected);
  journal(storage).retain(pending);
  const { session } = await fixture(storage);
  expect(nativeSubmissions).toBe(0);
  expect(session.getSnapshot().pending).toEqual([pending]);
  await session.refresh();
  expect(nativeSubmissions).toBe(0);
  expect(await session.recover(pending.submission_id)).toBe(true);
  expect(call.mock.calls.find(([method]) => method === 'service.report.print.submit')?.[1]).toEqual(
    pending,
  );
  expect(nativeSubmissions).toBe(1);
  expect(journal(storage).load()).toEqual([]);
});
it('a copied pending intent cannot recover on a different device', async () => {
  const storage = new MemoryStorage(),
    pending = printRequest(selected);
  journal(storage).retain(pending);
  device = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const { session } = await fixture(storage);
  expect(await session.recover(pending.submission_id)).toBe(false);
  expect(nativeSubmissions).toBe(0);
  expect(journal(storage).load()).toEqual([pending]);
});
it('storage refusal prevents native dispatch and preserves old intents', async () => {
  const storage = new MemoryStorage(),
    { session } = await fixture(storage);
  await session.printers();
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('Storage full');
  });
  expect(await session.submit(options)).toBe(false);
  expect(session.getSnapshot().storageError).toBe(true);
  expect(nativeSubmissions).toBe(0);
});
it('acknowledgement failure preserves the intent and native receipt', async () => {
  const { session, storage } = await fixture();
  await session.printers();
  vi.spyOn(storage, 'removeItem').mockImplementation(() => {
    throw new Error('Storage blocked');
  });
  expect(await session.submit(options)).toBe(false);
  expect(nativeSubmissions).toBe(1);
  expect(journal(storage).load()).toHaveLength(1);
  expect(session.getSnapshot().storageError).toBe(true);
  expect(session.getSnapshot().receipts).toHaveLength(1);
});
it('malformed or wrong-identity replies retain pending intent and never retry', async () => {
  const { session, storage } = await fixture();
  await session.printers();
  call.mockResolvedValueOnce({ ...printReceipt(printRequest(selected)), state: 'printed' });
  expect(await session.submit(options)).toBe(false);
  expect(journal(storage).load()).toHaveLength(1);
  expect(
    call.mock.calls.filter(([method]) => method === 'service.report.print.submit'),
  ).toHaveLength(1);
});
it('explicit observation never dispatches another submission', async () => {
  const request = printRequest(selected);
  requests.set(request.submission_id, printReceipt(request, 'uncertain'));
  const { session } = await fixture();
  expect(await session.observe(request.submission_id)).toBe(true);
  expect(nativeSubmissions).toBe(0);
  expect(session.getSnapshot().receipts[0].state).toBe('uncertain');
  expect(call.mock.calls.map(([method]) => method)).toEqual([
    'service.report.print.history',
    'service.report.print.observe',
  ]);
});
it('authorization loss withdraws visible receipts without discarding pending or native history', async () => {
  const request = printRequest(selected);
  requests.set(request.submission_id, printReceipt(request));
  const { session, storage } = await fixture();
  call.mockRejectedValueOnce('Service authorization unavailable');
  expect(await session.refresh()).toBe(false);
  expect(session.getSnapshot().receipts).toEqual([]);
  expect(session.getSnapshot().deviceId).toBeNull();
  expect(requests.size).toBe(1);
  expect(storage.length).toBe(0);
  expect(nativeSubmissions).toBe(0);
});
it('effect cleanup ignores a late reply and leaves the intent for a fresh read', async () => {
  const { session, storage, stop } = await fixture();
  await session.printers();
  let resolve!: (value: unknown) => void;
  call.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = session.submit(options);
  const request = journal(storage).load()[0];
  stop();
  stops.push(session.start());
  await vi.waitFor(() => expect(session.getSnapshot().busy).toBe(false));
  resolve(printReceipt(request));
  await pending;
  expect(journal(storage).load()).toEqual([request]);
  expect(session.getSnapshot().receipts).toEqual([]);
});

it('a proven pre-submission refusal clears only its exact pending intent and requires fresh review', async () => {
  const { session, storage } = await fixture();
  await session.printers();
  call.mockImplementationOnce(async (_method, params) => ({
    version: 1,
    device_id: printDevice,
    request: params,
    not_submitted: true,
    reason: 'previous_submission_required',
  }));
  expect(await session.submit(options)).toBe(false);
  expect(journal(storage).load()).toEqual([]);
  expect(session.getSnapshot().connected).toBe(false);
  expect(nativeSubmissions).toBe(0);
  expect(
    call.mock.calls.filter(([method]) => method === 'service.report.print.submit'),
  ).toHaveLength(1);
});

it('a refusal for another body cannot clear the retained print intent', async () => {
  const { session, storage } = await fixture();
  await session.printers();
  call.mockImplementationOnce(async (_method, params) => ({
    version: 1,
    device_id: printDevice,
    request: { ...(params as PrintRequest), copies: 2 },
    not_submitted: true,
    reason: 'previous_submission_required',
  }));
  expect(await session.submit(options)).toBe(false);
  expect(journal(storage).load()).toHaveLength(1);
  expect(journal(storage).load()[0].copies).toBe(1);
  expect(nativeSubmissions).toBe(0);
});
