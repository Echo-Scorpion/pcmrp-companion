import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sidecarCall } from '../hooks/useSidecar';
import { MemoryStorage } from '../pilot/testFixtures';
import { individualSelection } from './individualFiles';
import { GroupReferenceJournal, groupIntentJournal } from './individualPrintJournal';
import { generatedIndividual } from './individualTestFixtures';
import { context } from './reportTestFixtures';
import { printDevice, printReceipt, printRequest } from './reportPrintTestFixtures';
import { PrintIntentJournal } from './reportPrintProtocol';
import { printRoot, readPrintRecord, type PrintDestination } from './printRecovery';
import { PrintRecordEvidence } from './RecoveredPrint';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const original = printRequest();
const selection = original.selection;
const other = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
const destination: PrintDestination = {
  workflow: 'reports',
  jobId: selection.job_id,
  context,
  print: { device: printDevice, id: original.submission_id, revision: 6 },
};
const signal = new AbortController().signal;
const history = { version: 1, device_id: printDevice, selection };
const group = {
  group_id: original.submission_id,
  ordinal: 1,
  revision: 6,
  admitted: true,
  packet_count: 3,
  attempted: 2,
  submitted: 1,
  uncertain: 1,
};
afterEach(() => {
  call.mockReset();
});

it('opens the exact Windows receipt, even with a newer submission on the same Report', async () => {
  const older = printReceipt(original, 'uncertain');
  const newer = printReceipt(printRequest(selection), 'submitted');
  newer.observed_at += 100;
  call.mockResolvedValue({ ...history, receipts: [newer, older] });
  const found = await readPrintRecord(destination, selection, signal);
  expect(found).toMatchObject({ kind: 'report', receipt: older });
  const html = renderToStaticMarkup(createElement(PrintRecordEvidence, { evidence: found }));
  expect(html).toContain('Submission uncertain');
  expect(html).toContain(older.request.submission_id.slice(-8));
  expect(html).not.toContain(newer.request.submission_id.slice(-8));
  expect(html).not.toMatch(/Send to printer|Print another|Recover print request/);
  expect(call).toHaveBeenCalledExactlyOnceWith('service.report.print.history', selection);
});

it('never falls back to the newest receipt, a different device or a regressed observation', async () => {
  const receipt = printReceipt(original);
  call.mockResolvedValue({ ...history, receipts: [receipt] });
  for (const change of [
    { device: crypto.randomUUID() },
    { id: crypto.randomUUID() },
    { revision: receipt.revision + 1 },
  ]) {
    const target = { ...destination, print: { ...destination.print, ...change } };
    await expect(readPrintRecord(target, selection, signal)).rejects.toThrow();
  }
  expect(call.mock.calls.map(([op]) => op)).toEqual(Array(3).fill('service.report.print.history'));
});

it('requires employee, job and well-formed device references before reading any history', async () => {
  for (const change of [
    { context: other },
    { jobId: 'a'.repeat(32) },
    { print: { id: 'malformed', device: printDevice } },
    { print: { id: original.submission_id, device: '00000000-0000-0000-0000-000000000000' } },
  ])
    await expect(
      readPrintRecord({ ...destination, ...change }, selection, signal),
    ).rejects.toThrow();
  const closing = new AbortController();
  closing.abort();
  await expect(readPrintRecord(destination, selection, closing.signal)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
});

it('opens the addressed Book group instead of the latest and leaves the active print controls alone', async () => {
  const target = { ...destination, workflow: 'books' as const };
  const latest = { ...group, group_id: crypto.randomUUID(), ordinal: 2 };
  call.mockResolvedValue({ ...history, groups: [group, latest] });
  const found = await readPrintRecord(target, selection, signal);
  expect(found).toMatchObject({ kind: 'book', group });
  const html = renderToStaticMarkup(createElement(PrintRecordEvidence, { evidence: found }));
  expect(html).toContain('Group 1');
  expect(html).toContain('1 uncertain');
  expect(html).not.toContain('Cancel remaining');
  expect(call).toHaveBeenCalledExactlyOnceWith('service.books.print.history', selection);
});

it('opens the saved Work Order group and packet evidence even after forgetting its active job', async () => {
  const storage = new MemoryStorage();
  const job = generatedIndividual();
  const root = individualSelection(job);
  const { submission_id: group_id, ...request } = printRequest(root);
  const retained = { ...request, group_id, replaces_revision: null };
  new GroupReferenceJournal(context.instance_id, storage).retain(retained);
  const target = {
    workflow: 'work-orders' as const,
    context,
    jobId: root.job_id,
    print: { device: printDevice, id: group_id, revision: 2 },
  };
  expect(printRoot(target, null, storage)).toEqual(root);
  expect(printRoot({ ...target, context: other }, null, storage)).toBeNull();
  const head = {
    ...group,
    group_id,
    packet_count: 1,
    revision: 2,
    attempted: 0,
    submitted: 0,
    uncertain: 0,
  };
  const packet = printRequest(individualSelection(job, job.pdf!.packets[0].artifact.artifact_id));
  const response = {
    version: 1,
    request: retained,
    ordinal: 1,
    admitted: true,
    revision: 2,
    packets: [
      {
        part_number: 'UTLN-TEST',
        qty: 3,
        has_drawing: true,
        request: packet,
        attempted: false,
        receipt: null,
        journal_unavailable: false,
        refused: null,
      },
    ],
  };
  call
    .mockResolvedValueOnce({ ...history, selection: root, groups: [head] })
    .mockResolvedValueOnce(response);
  const result = await readPrintRecord(target, root, signal);
  expect(result).toMatchObject({ kind: 'individual', group: head, pages: [{ name: 'UTLN-TEST' }] });
  expect(call.mock.calls).toEqual([
    ['service.work-orders.print.history', root],
    ['service.work-orders.print.status', { selection: root, group_id }],
  ]);
  call.mockReset().mockResolvedValueOnce({ ...history, selection: root, groups: [head] });
  await expect(
    readPrintRecord(
      { ...target, print: { ...target.print, device: crypto.randomUUID() } },
      root,
      signal,
    ),
  ).rejects.toThrow();
  expect(call).toHaveBeenCalledOnce();
  for (const change of [
    { ordinal: 2 },
    { revision: 3 },
    { request: { ...retained, device_id: crypto.randomUUID() } },
    { request: { ...retained, group_id: crypto.randomUUID() } },
  ]) {
    call
      .mockReset()
      .mockResolvedValueOnce({ ...history, selection: root, groups: [head] })
      .mockResolvedValueOnce({ ...response, ...change });
    await expect(readPrintRecord(target, root, signal)).rejects.toThrow();
  }
  call
    .mockReset()
    .mockResolvedValueOnce({ ...history, selection: root, groups: [{ ...head, attempted: 1 }] })
    .mockResolvedValueOnce(response);
  await expect(readPrintRecord(target, root, signal)).rejects.toThrow();
});

it('stops before reading packet details if the person leaves during the history check', async () => {
  const closing = new AbortController();
  call.mockImplementationOnce(async () => {
    closing.abort();
    return { ...history, groups: [group] };
  });
  await expect(
    readPrintRecord({ ...destination, workflow: 'work-orders' }, selection, closing.signal),
  ).rejects.toThrow();
  expect(call).toHaveBeenCalledExactlyOnceWith('service.work-orders.print.history', selection);
});

it('finds only an exact pending print request on the authorized profile and never replays it', () => {
  const storage = new MemoryStorage();
  new PrintIntentJournal(context.instance_id, storage).retain(original);
  const { submission_id: group_id, ...request } = original;
  const saved = { ...request, group_id, replaces_revision: null };
  groupIntentJournal(context.instance_id, storage).retain({
    expected_context: context,
    kind: 'submit',
    request: saved,
  });
  storage.setItem(
    'pcmrp-service:v1:' + context.instance_id + ':' + selection.job_id + ':book-print',
    JSON.stringify(saved),
  );
  for (const workflow of ['books', 'reports', 'work-orders'] as const) {
    const target = { ...destination, workflow };
    expect(printRoot(target, null, storage)).toEqual(selection);
    expect(printRoot({ ...target, context: other }, null, storage)).toBeNull();
    expect(
      printRoot({ ...target, print: { ...target.print, id: crypto.randomUUID() } }, null, storage),
    ).toBeNull();
    expect(
      printRoot(
        { ...target, print: { ...target.print, device: crypto.randomUUID() } },
        null,
        storage,
      ),
    ).toBeNull();
  }
  expect(call).not.toHaveBeenCalled();
});
