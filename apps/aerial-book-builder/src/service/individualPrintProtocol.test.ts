import { expect, it } from 'vitest';
import { MemoryStorage } from '../pilot/testFixtures';
import { individualSelection } from './individualFiles';
import { generatedIndividual } from './individualTestFixtures';
import { printDevice, printQueue, printRequest, printReceipt } from './reportPrintTestFixtures';
import { PrintIntentJournal } from './reportPrintProtocol';
import { groupIntentJournal } from './individualPrintJournal';
import {
  assertGroupProgress,
  groupRequestKey,
  readGroupStatus,
  readGroupHistory,
  validGroupRequest,
  type PrintGroupStatus,
} from './individualPrintProtocol';

function status(): PrintGroupStatus {
  const job = generatedIndividual();
  const selection = individualSelection(job);
  const packet = printRequest(individualSelection(job, job.pdf!.packets[0].artifact.artifact_id));
  const { submission_id: group_id, ...request } = printRequest(selection);
  return {
    version: 1,
    request: { ...request, group_id, replaces_revision: null },
    ordinal: 1,
    revision: 2,
    admitted: true,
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
}
it('reads closed retained group order and reuses per-original Windows receipt validation', () => {
  const pending = status(),
    after = structuredClone(pending);
  const row = after.packets[0];
  row.attempted = true;
  row.receipt = printReceipt(row.request);
  after.revision = 10;
  expect(validGroupRequest(pending.request)).toBe(true);
  expect(readGroupStatus(after, pending.request.selection, pending.request.group_id)).toEqual(
    after,
  );
  expect(() => assertGroupProgress(pending, after)).not.toThrow();
  expect(() => assertGroupProgress(after, pending)).toThrow();
  expect(groupRequestKey(after.request)).toBe(groupRequestKey(pending.request));
});
it.each(['path', 'packets', 'bytes', 'actor_sid'])(
  'rejects caller-owned group field %s',
  (field) => {
    const value = status();
    expect(validGroupRequest({ ...value.request, [field]: 'injected' })).toBe(false);
    expect(() =>
      readGroupStatus({ ...value, [field]: 'injected' }, value.request.selection),
    ).toThrow();
  },
);
it('rejects changed root, manual order, device, packet identity or impossible evidence', () => {
  const before = status();
  const patches: ((value: PrintGroupStatus) => void)[] = [
    (value) => {
      value.request.duplicate_risk_confirmed = true;
    },
    (value) => {
      value.packets[0].request.device_id = crypto.randomUUID();
    },
    (value) => {
      value.packets[0].request.selection.artifact = value.request.selection.artifact;
    },
    (value) => {
      value.packets[0].qty = 0;
    },
    (value) => {
      value.packets[0].part_number = 'not canonical';
    },
    (value) => {
      value.packets[0].receipt = printReceipt(value.packets[0].request);
    },
    (value) => {
      value.packets[0].journal_unavailable = true;
    },
    (value) => {
      value.packets[0].request.selection.artifact.page_sizes = [
        [600, 800],
        [600, 800],
      ];
    },
  ];
  for (const patch of patches) {
    const changed = structuredClone(before);
    patch(changed);
    expect(() => readGroupStatus(changed, before.request.selection)).toThrow();
  }
});
it('preserves attempted unknown/torn journal and validates partial admission separately', () => {
  const value = status();
  value.packets[0].attempted = true;
  value.packets[0].journal_unavailable = true;
  value.revision = 5;
  expect(readGroupStatus(value, value.request.selection)).toEqual(value);
  expect(
    readGroupStatus(
      { ...value, admitted: false, packets: [], revision: 1 },
      value.request.selection,
    ).admitted,
  ).toBe(false);
  expect(() => readGroupStatus({ ...value, admitted: false }, value.request.selection)).toThrow();
});
it('reads bounded compact history and refuses regressed order and impossible counts', () => {
  const value = status(),
    selection = value.request.selection;
  const head = {
    group_id: value.request.group_id,
    ordinal: 1,
    revision: 5,
    admitted: true,
    packet_count: 1,
    attempted: 1,
    submitted: 0,
    uncertain: 1,
  };
  const history = { version: 1, device_id: printDevice, selection, groups: [head] };
  expect(readGroupHistory(history, selection)).toEqual(history);
  expect(() => readGroupHistory({ ...history, groups: [head, head] }, selection)).toThrow();
  expect(() =>
    readGroupHistory({ ...history, groups: [{ ...head, submitted: 1 }] }, selection),
  ).toThrow();
});
it('retains group intents before IPC in their own bounded person-bound namespace', () => {
  const value = status(),
    storage = new MemoryStorage();
  const instance = value.request.selection.context.instance_id;
  const journal = groupIntentJournal(instance, storage);
  const retained = journal.retain({
    expected_context: value.request.selection.context,
    kind: 'submit',
    request: value.request,
  });
  expect(journal.load()).toEqual([retained]);
  expect(new PrintIntentJournal(instance, storage).load()).toEqual([]);
  expect(() =>
    journal.retain({
      expected_context: { ...value.request.selection.context, actor_sid: 'S-1-5-21-1-2-3-1002' },
      kind: 'submit',
      request: value.request,
    }),
  ).toThrow();
  expect(() =>
    journal.retain({
      expected_context: value.request.selection.context,
      kind: 'resume',
      request: value.request,
      expected_revision: 0,
      remaining_risk_confirmed: false,
    }),
  ).toThrow();
  journal.acknowledge(retained.id);
  expect(journal.load()).toEqual([]);
  expect(value.request.printer_name).toBe(printQueue);
});

it('rejects equal-revision conflicts and newer receipts that erase terminal or byte facts', () => {
  const before = status();
  before.packets[0].attempted = true;
  before.packets[0].receipt = printReceipt(before.packets[0].request);
  before.revision = 10;
  const equal = structuredClone(before);
  equal.packets[0].receipt!.observed_at++;
  expect(() => assertGroupProgress(before, equal)).toThrow();
  for (const field of ['end_doc_confirmed', 'bytes_written', 'cleanup_failed'] as const) {
    const previous = structuredClone(before),
      after = structuredClone(before);
    previous.packets[0].receipt!.cleanup_failed = true;
    after.revision++;
    after.packets[0].receipt!.revision++;
    after.packets[0].receipt!.cleanup_failed = true;
    if (field === 'bytes_written') after.packets[0].receipt!.bytes_written--;
    else after.packets[0].receipt![field] = false;
    expect(() => assertGroupProgress(previous, after)).toThrow();
  }
});
