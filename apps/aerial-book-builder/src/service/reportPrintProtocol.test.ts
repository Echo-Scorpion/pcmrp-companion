import { expect, it } from 'vitest';
import { MemoryStorage } from '../pilot/testFixtures';
import {
  PrintIntentJournal,
  readPrintHistory,
  readPrintReceipt,
  readPrintOutcome,
  readPrinters,
  requestKey,
  validPrintRequest,
} from './reportPrintProtocol';
import { printDevice, printQueue, printReceipt, printRequest } from './reportPrintTestFixtures';
import { spoolMessage } from './reportPrintText';

it('roundtrips exact device/person/service/original and closed spool receipts', () => {
  const request = printRequest(),
    receipt = printReceipt(request);
  expect(validPrintRequest(request)).toBe(true);
  expect(readPrintReceipt(receipt)).toEqual(receipt);
  expect(
    readPrintHistory(
      { version: 1, device_id: printDevice, selection: request.selection, receipts: [receipt] },
      request.selection,
    ).receipts,
  ).toEqual([receipt]);
  expect(readPrinters([{ name: printQueue, attributes: 1 }])).toEqual([
    { name: printQueue, attributes: 1 },
  ]);
});
it.each([
  { device_id: '00000000-0000-0000-0000-000000000000' },
  { submission_id: 'not-an-id' },
  { printer_name: 'bad\nqueue' },
  { copies: 0 },
  { copies: 100 },
  { copies: 1.5 },
  { staple: 'automatic' },
  { direct_pdf_confirmed: false },
  { replaces: crypto.randomUUID() },
  { duplicate_risk_confirmed: true },
  { path: 'caller.pdf' },
])('rejects invalid or injected print intent %#', (patch) =>
  expect(validPrintRequest({ ...printRequest(), ...patch })).toBe(false),
);
it.each([
  { state: 'printed' },
  { end_doc_confirmed: false },
  { bytes_written: 0 },
  { spool_job_id: 0 },
  { revision: 65 },
  { win32_error: 'success' },
  { device_id: crypto.randomUUID() },
  {
    spool: {
      state: 'observed',
      job_id: 701,
      status_bits: 0x80,
      total_pages: 1,
      pages_printed: 1,
      win32_error: 0,
    },
  },
  { server_path: 'private' },
])('rejects false completion or malformed receipt %#', (patch) =>
  expect(() => readPrintReceipt({ ...printReceipt(printRequest()), ...patch })).toThrow(),
);
it('rejects foreign, duplicated or oversized history and printer receipts', () => {
  const request = printRequest(),
    receipt = printReceipt(request),
    base = {
      version: 1,
      device_id: printDevice,
      selection: request.selection,
      receipts: [receipt],
    };
  expect(() =>
    readPrintHistory({ ...base, device_id: crypto.randomUUID() }, request.selection),
  ).toThrow();
  expect(() =>
    readPrintHistory({ ...base, receipts: [receipt, receipt] }, request.selection),
  ).toThrow();
  expect(() =>
    readPrintHistory(
      { ...base, receipts: Array.from({ length: 257 }, () => receipt) },
      request.selection,
    ),
  ).toThrow();
  const selection = structuredClone(request.selection);
  selection.context.actor_sid = 'S-1-5-21-1-2-3-1002';
  expect(() => readPrintHistory(base, selection)).toThrow();
  expect(() =>
    readPrinters([
      { name: printQueue, attributes: 1 },
      { name: printQueue, attributes: 2 },
    ]),
  ).toThrow();
  expect(() => readPrinters([{ name: printQueue, attributes: -1 }])).toThrow();
});
it('records exact intent before dispatch, validates readback, and preserves independent keys', () => {
  const storage = new MemoryStorage(),
    request = printRequest(),
    journal = new PrintIntentJournal(request.selection.context.instance_id, storage);
  journal.retain(request);
  const second = { ...request, submission_id: crypto.randomUUID() };
  journal.retain(second);
  expect(new PrintIntentJournal(request.selection.context.instance_id, storage).load()).toEqual([
    request,
    second,
  ]);
  expect(() => journal.retain(request)).toThrow();
  expect(() => journal.acknowledge({ ...request, copies: 2 })).toThrow();
  journal.acknowledge(request);
  expect(journal.load()).toEqual([second]);
  expect(
    requestKey({
      ...second,
      selection: { ...second.selection, artifact: { ...second.selection.artifact } },
    }),
  ).toBe(requestKey(second));
});
it('bounds all pending records without eviction or oversize fallback', () => {
  const storage = new MemoryStorage(),
    request = printRequest(),
    journal = new PrintIntentJournal(request.selection.context.instance_id, storage);
  for (let index = 0; index < 16; index++)
    journal.retain({ ...request, submission_id: crypto.randomUUID() });
  const before = [...storage.values.entries()];
  expect(() => journal.retain(request)).toThrow();
  expect([...storage.values.entries()]).toEqual(before);
  const key = storage.key(0)!;
  storage.setItem(key, JSON.stringify({ version: 1, request: { ...request, path: 'injected' } }));
  expect(() => journal.load()).toThrow();
});
it('does not turn a spool flag or disappeared queue item into physical proof', () => {
  const spool = printReceipt(printRequest()).spool!;
  expect(spoolMessage(spool)).toBe('Windows reports completion; check the physical output.');
  expect(spoolMessage({ ...spool, state: 'missing' })).toContain('output cannot be inferred');
  expect(spoolMessage({ ...spool, state: 'identity_mismatch' })).toContain('has not been adopted');
});

it.each([{ not_submitted: false }, { reason: 'assume_safe' }, { device_id: crypto.randomUUID() }])(
  'rejects an unproven pre-submission refusal %#',
  (patch) => {
    const request = printRequest();
    const refusal = {
      version: 1,
      device_id: printDevice,
      request,
      not_submitted: true,
      reason: 'history_full',
    };
    expect(readPrintOutcome(refusal)).toEqual(refusal);
    expect(() => readPrintOutcome({ ...refusal, ...patch })).toThrow();
  },
);
