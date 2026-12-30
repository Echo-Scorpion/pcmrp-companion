import { matchesCopyRow } from './assemblyCopyPractice';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import type {
  ApproveEcns,
  BomCommandReceipt,
  EcnQueueItem,
  ReviewQueueDetail,
  SavedCopy,
  PartEcn,
} from './generated/types.gen';

type Approval = ApproveEcns['approvals'][number];
export type BatchAuthority = Parameters<typeof readBomWorkspace>[0];
export type Decision = { command: Approval; row: EcnQueueItem } & (
  | { bom: ReviewQueueDetail }
  | { draft: PartEcn }
  | { copy: SavedCopy }
);
export const maxApprovals = 200;
export const ecnKind = (row: EcnQueueItem) =>
  row.kind === 'copy' ? 'assembly copy' : row.kind === 'part' ? 'part' : 'BOM';
export const canSelectEcn = (row: EcnQueueItem) =>
  row.status === 'submitted' &&
  !!row.proposal_id &&
  (row.kind !== 'copy' || !!row.copy_submission_id) &&
  !row.corrections?.some((r) => r.open);
export function selectionProblem(rows: EcnQueueItem[]) {
  if (rows.length > maxApprovals) return 'Select up to 200 ECNs at once.';
  const targets = new Set<string>();
  for (const row of rows) {
    if (!canSelectEcn(row)) return row.part_number + ' is no longer ready for approval.';
    const target = row.kind + '/' + (row.kind === 'copy' ? row.proposal_id : row.part_number);
    if (targets.has(target))
      return 'Select only one revision of ' + row.part_number + ' at a time.';
    targets.add(target);
  }
  return '';
}

export async function readDecision(
  authority: BatchAuthority,
  row: EcnQueueItem,
  assignTypes: boolean,
  signal: AbortSignal,
): Promise<Decision> {
  const changed = new Error(
    row.part_number + ' has changed or needs attention. Open the individual ECN for review.',
  );
  if (!canSelectEcn(row)) throw changed;
  const { part_number, proposal_id, source_revision, revision: expected_revision } = row;
  if (row.kind === 'bom') {
    const bom = await readBomWorkspace(
      authority,
      {
        action: 'review_detail',
        parent_part_number: part_number,
        source_revision,
        revision: expected_revision,
      },
      signal,
    );
    const e = bom.entry;
    if (
      e.status !== 'submitted' ||
      e.submission_id !== proposal_id ||
      e.parent_part_number !== part_number ||
      e.source_revision !== source_revision ||
      e.revision !== expected_revision ||
      !e.source_fingerprint ||
      bom.source_changed !== false ||
      bom.decline_reviews?.length ||
      bom.corrections?.some((c) => c.open) ||
      e.effective_date !== row.effective_date ||
      e.serial_scope !== (row.serial_scope ?? '')
    )
      throw changed;
    return {
      row,
      bom,
      command: {
        action: 'approve',
        parent_part_number: part_number,
        source_revision,
        expected_revision,
        submission_id: proposal_id,
        source_fingerprint: e.source_fingerprint,
        effective_date: e.effective_date,
        serial_scope: e.serial_scope,
        reason: 'Approved proposed change',
      },
    };
  }
  if (row.kind === 'part') {
    const detail = await readBomWorkspace(
      authority,
      { action: 'part_detail', part_number, proposal_id },
      signal,
    );
    const draft = detail.draft;
    if (
      !draft ||
      draft.status !== 'submitted' ||
      draft.part_number !== part_number ||
      detail.part_number !== part_number ||
      draft.proposal_id !== proposal_id ||
      draft.revision !== expected_revision ||
      draft.corrections?.some((c) => c.open) ||
      draft.operation_id ||
      (draft.mode === 'edit' && detail.source_fingerprint !== draft.source_fingerprint)
    )
      throw changed;
    return {
      row,
      draft,
      command: {
        action: 'approve_part',
        part_number,
        expected_revision,
        proposal_id,
        reason: 'Approved proposed part change',
      },
    };
  }
  const detail = await readBomWorkspace(authority, { action: 'copy_detail', proposal_id }, signal);
  const copy = detail.proposal;
  if (
    !matchesCopyRow(row, copy) ||
    copy.status !== 'submitted' ||
    !copy.submission_id ||
    !copy.content_hash ||
    detail.source_changed !== false ||
    detail.conflicts.length
  )
    throw changed;
  if (!assignTypes && copy.branches.some((b) => b.part_type != null))
    throw new Error(part_number + ' requires permission to assign part types.');
  return {
    row,
    copy,
    command: {
      action: 'approve_copy',
      proposal_id,
      expected_revision,
      submission_id: copy.submission_id,
      content_hash: copy.content_hash,
      reason: 'Approved the reviewed assembly copy',
    },
  };
}

export function approvalMessage(approvals: Approval[], receipt: BomCommandReceipt) {
  const ids = approvals.map((a) => (a.action === 'approve_part' ? a.proposal_id : a.submission_id));
  const queued = receipt.queued_boms;
  if (
    receipt.action !== 'approve_ecns' ||
    receipt.status !== 'approved' ||
    receipt.approval_ids?.length !== ids.length ||
    ids.some((id, i) => id !== receipt.approval_ids?.[i]) ||
    !queued ||
    queued.some(
      (n) => !approvals.some((a) => a.action === 'approve' && a.parent_part_number === n),
    ) ||
    new Set(queued).size !== queued.length
  )
    throw new Error('The approval receipt did not match the selection.');
  return (
    'Approved ' +
    approvals.length +
    (approvals.length === 1 ? ' ECN.' : ' ECNs.') +
    (queued.length ? ' Requested automatic delivery for ' + queued.join(', ') + '.' : '')
  );
}
