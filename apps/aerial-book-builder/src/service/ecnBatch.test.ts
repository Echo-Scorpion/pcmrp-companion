import { expect, it, vi } from 'vitest';
import { approvalMessage, canSelectEcn, selectionProblem, readDecision } from './ecnBatch';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import type {
  EcnQueueItem,
  BatchBom,
  BatchPart,
  BomCommandReceipt,
  ReviewQueueDetail,
} from './generated/types.gen';
vi.mock('./engineeringWorkspaceClient', () => ({ readBomWorkspace: vi.fn() }));
const row: EcnQueueItem = {
  kind: 'bom',
  part_number: 'MOUNT',
  status: 'submitted',
  description: 'Mount',
  proposal_id: 'eeeeeeee-2222-4222-8222-222222222222',
  source_revision: 'A',
  revision: 3,
  revision_label: '3',
  reason: 'Add two screws',
  submitted_at: '2026-12-06T10:00:00Z',
  submitted_by: 'Designer',
  effective_date: '2026-12-08',
  serial_scope: 'S-001',
};
const bom: BatchBom = {
  action: 'approve',
  parent_part_number: row.part_number,
  expected_revision: 3,
  source_fingerprint: 'a'.repeat(64),
  source_revision: 'A',
  submission_id: row.proposal_id,
  effective_date: '2026-12-08',
  serial_scope: 'S-001',
  reason: 'Approved proposed change',
};
const part: BatchPart = {
  action: 'approve_part',
  proposal_id: 'eeeeeeee-3333-4333-8333-333333333333',
  part_number: 'HOUSING',
  expected_revision: 5,
  reason: 'Change location',
};
const receipt: BomCommandReceipt = {
  action: 'approve_ecns',
  approval_ids: [bom.submission_id, part.proposal_id],
  parents: ['MOUNT', 'HOUSING'],
  queued_boms: [],
  status: 'approved',
};

it('excludes waiting and completed records, repeated revisions and unsigned copy submissions', () => {
  for (const status of ['preliminary', 'approved', 'verified'] as const)
    expect(canSelectEcn({ ...row, status })).toBe(false);
  expect(canSelectEcn({ ...row, kind: 'copy' })).toBe(false);
  expect(selectionProblem([row, { ...row, proposal_id: 'other', revision: 4 }])).toContain(
    'one revision',
  );
  expect(selectionProblem([row, { ...row, kind: 'part', proposal_id: part.proposal_id }])).toBe('');
  expect(selectionProblem(Array(201).fill(row))).toContain('200');
});
it('requires the exact ordered receipt and only reports automatic delivery for selected BOMs', () => {
  expect(approvalMessage([bom, part], receipt)).toBe('Approved 2 ECNs.');
  for (const changes of [
    { approval_ids: [part.proposal_id, bom.submission_id] },
    { approval_ids: [bom.submission_id] },
    { queued_boms: ['HOUSING'] },
    { queued_boms: null },
    { status: 'verified' },
    { action: 'release' },
  ]) {
    expect(() => approvalMessage([bom, part], { ...receipt, ...changes })).toThrow(/receipt/);
  }
});
it('binds the checked source and rejects a substituted version, date, serial or correction', async () => {
  const authority = { context: { actor_sid: 'test', instance_id: 'test' }, onAccessLost: vi.fn() };
  const signal = new AbortController().signal;
  const detail: ReviewQueueDetail = {
    action: 'review_detail',
    entry: {
      ...row,
      parent_part_number: row.part_number,
      source_fingerprint: bom.source_fingerprint,
      status: 'submitted',
      release_due: true,
      effective_date: bom.effective_date,
      serial_scope: 'S-001',
      submission_id: bom.submission_id,
    },
    source_changed: false,
    baseline_label: 'Current',
    before_description: 'Mount',
    after_description: 'Mount',
    line_count: 2,
    comparison: { action: 'compare', rows: [], before_comment: '', after_comment: '' },
  };
  vi.mocked(readBomWorkspace).mockResolvedValueOnce(detail);
  expect((await readDecision(authority, row, false, signal)).command).toEqual(bom);
  for (const entry of [
    { serial_scope: '' },
    { revision: 4 },
    { submission_id: 'other' },
    { effective_date: '2027-01-01' },
  ]) {
    vi.mocked(readBomWorkspace).mockResolvedValueOnce({
      ...detail,
      entry: { ...detail.entry, ...entry },
    });
    await expect(readDecision(authority, row, false, signal)).rejects.toThrow(/changed/);
  }
  vi.mocked(readBomWorkspace).mockResolvedValueOnce({
    ...detail,
    corrections: [{ open: true } as NonNullable<ReviewQueueDetail['corrections']>[number]],
  });
  await expect(readDecision(authority, row, false, signal)).rejects.toThrow(/changed/);
  vi.mocked(readBomWorkspace).mockResolvedValueOnce({ ...detail, source_changed: true });
  await expect(readDecision(authority, row, false, signal)).rejects.toThrow(/changed/);
});
