import { confirmCopyReceipt, copyTree, draftFor } from './assemblyCopy';
import {
  changeBomWorkspace,
  pendingPracticeRequest,
  readBomWorkspace,
  WorkspaceAccessChanged,
} from './engineeringWorkspaceClient';
import type {
  BomCommandReceipt,
  CopyDelivery,
  CopyDetail,
  DeliverCopy,
  EcnQueueItem,
  SavedCopy,
} from './generated/types.gen';

type Authority = Parameters<typeof readBomWorkspace>[0];
export type CopyDecision =
  | 'approve_copy'
  | 'return_copy'
  | 'approve_and_send'
  | 'retry_copy'
  | DeliverCopy['action']
  | 'refresh';
type DecisionResult =
  | { message: string }
  | { detail: CopyDetail; warning?: string; retryAvailable?: boolean };

const ecnId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const practiceStatus: Record<CopyDelivery['status'], string> = {
  verified: 'Verified in pc/MRP practice',
  not_confirmed: 'Practice result unconfirmed',
  readback_mismatch: 'Practice records differ from the approved copy',
  conflict: 'Practice conflict',
  rolled_back: 'Practice changes rolled back',
};

function validAttempt(delivery: CopyDelivery) {
  return (
    ecnId.test(delivery.target_id) &&
    ecnId.test(delivery.operation_id) &&
    Number.isSafeInteger(delivery.attempt) &&
    delivery.attempt >= 1 &&
    Object.hasOwn(practiceStatus, delivery.status)
  );
}

// A practice verification moves the ECN to Released. The saved copy remains approved.
export function copyStage(copy: SavedCopy) {
  return copy.delivery?.status === 'verified' ? 'verified' : copy.status;
}

export function matchesCopyRow(row: EcnQueueItem, copy: SavedCopy) {
  return (
    row.kind === 'copy' &&
    !!row.copy_submission_id &&
    copy.submission_id === row.copy_submission_id &&
    copy.proposal_id === row.proposal_id &&
    copy.revision === row.revision &&
    copy.source_revision === row.source_revision &&
    copy.root_part_number === row.part_number &&
    (copy.serial_number ?? '') === (row.serial_scope ?? '') &&
    (copy.delivery == null || (copy.status === 'approved' && validAttempt(copy.delivery))) &&
    copyStage(copy) === row.status &&
    (row.status === 'verified' ? !!row.verified_at : !row.verified_at)
  );
}

export function canApproveAndSend(detail: CopyDetail) {
  return (
    detail.proposal.status === 'submitted' &&
    detail.proposal.delivery == null &&
    !!detail.proposal.submission_id &&
    ecnId.test(detail.proposal.submission_id) &&
    !!detail.practice_target &&
    ecnId.test(detail.practice_target) &&
    detail.source_changed === false &&
    !detail.conflicts.length
  );
}

export function practiceCommand(detail: CopyDetail): DeliverCopy | undefined {
  const { practice_target: target, proposal } = detail;
  const { delivery, submission_id } = proposal;
  if (
    proposal.status !== 'approved' ||
    !submission_id ||
    !ecnId.test(submission_id) ||
    !target ||
    !ecnId.test(target) ||
    (delivery != null && (delivery.target_id !== target || !validAttempt(delivery)))
  )
    return;

  const verify = delivery?.status === 'not_confirmed' || delivery?.status === 'readback_mismatch';
  if (
    !verify &&
    ((delivery != null && delivery.status !== 'rolled_back') ||
      detail.source_changed !== false ||
      detail.conflicts.length > 0)
  )
    return;
  return {
    action: verify ? 'verify_copy' : 'release_copy',
    proposal_id: proposal.proposal_id,
    submission_id,
    content_hash: proposal.content_hash,
    expected_revision: proposal.revision,
    expected_attempt: delivery?.attempt ?? 0,
    target_id: target,
  };
}

export function confirmPracticeReceipt(
  receipt: BomCommandReceipt,
  command: DeliverCopy,
  parents: string[],
) {
  if (
    receipt.action !== command.action ||
    receipt.proposal_id !== command.proposal_id ||
    receipt.revision !== command.expected_revision ||
    !receipt.operation_id ||
    !ecnId.test(receipt.operation_id) ||
    !Object.hasOwn(practiceStatus, receipt.status) ||
    !Array.isArray(receipt.parents) ||
    receipt.parents.length !== parents.length ||
    parents.some((number, index) => number !== receipt.parents[index])
  )
    throw new Error('The practice reply did not match this assembly copy.');
}

// Approval and delivery are separate commands. Re-read the exact reviewed submission at each
// boundary so a changed scope, target or prior delivery cannot trigger an unintended send.
async function refreshReviewedCopy(authority: Authority, reviewed: SavedCopy, signal: AbortSignal) {
  const current = await readBomWorkspace(
    authority,
    { action: 'copy_detail', proposal_id: reviewed.proposal_id },
    signal,
  );
  const p = current.proposal;
  if (
    (p.delivery != null && (p.status !== 'approved' || !validAttempt(p.delivery))) ||
    p.proposal_id !== reviewed.proposal_id ||
    p.submission_id !== reviewed.submission_id ||
    p.revision !== reviewed.revision ||
    p.content_hash !== reviewed.content_hash ||
    p.root_part_number !== reviewed.root_part_number ||
    p.source_part_number !== reviewed.source_part_number ||
    p.source_revision !== reviewed.source_revision ||
    p.source.source_fingerprint !== reviewed.source.source_fingerprint ||
    p.mode !== reviewed.mode ||
    p.serial_number !== reviewed.serial_number ||
    (p.status !== reviewed.status && p.status !== 'approved') ||
    p.branches.length !== reviewed.branches.length ||
    reviewed.branches.some((b, i) => b.new_part_number !== p.branches[i].new_part_number)
  )
    throw new Error('This copy changed. Refresh the ECN list.');
  copyTree(p.source);
  draftFor(p.source, p);
  return current;
}

async function deliverCopy(
  authority: Authority,
  approved: CopyDetail,
  action: DeliverCopy['action'],
  signal: AbortSignal,
  originalId?: string,
) {
  const command = practiceCommand(approved);
  if (!command || command.action !== action)
    throw new Error('Practice is unavailable for this copy. Refresh the ECN list.');
  let receipt: BomCommandReceipt | undefined;
  let warning = '';
  try {
    const result = await changeBomWorkspace(authority, command, signal, originalId);
    confirmPracticeReceipt(
      result,
      command,
      approved.proposal.branches.map((b) => b.new_part_number),
    );
    receipt = result;
  } catch (error) {
    if (signal.aborted || error instanceof WorkspaceAccessChanged) throw error;
    warning = error instanceof Error ? error.message : 'Could not confirm the practice reply.';
  }
  const detail = await refreshReviewedCopy(authority, approved.proposal, signal);
  const delivery = detail.proposal.delivery;
  if (
    receipt &&
    (!delivery ||
      delivery.target_id !== command.target_id ||
      delivery.operation_id !== receipt.operation_id ||
      delivery.status !== receipt.status ||
      delivery.attempt !== command.expected_attempt + (action === 'release_copy' ? 1 : 0))
  )
    warning = 'The saved practice status differs from the command reply. Review the current copy.';
  return { detail, warning };
}

export async function applyCopyDecision(
  authority: Authority,
  current: CopyDetail,
  decision: CopyDecision,
  note: string,
  signal: AbortSignal,
): Promise<DecisionResult> {
  const { proposal } = current;
  if (decision === 'refresh' || decision === 'retry_copy') {
    // A failed HTTP request may not have reached the service. Ask again on
    // the explicit click. An intent arriving meanwhile switches to readback.
    const detail = await refreshReviewedCopy(authority, proposal, signal);
    const before = practiceCommand(current);
    const latest = practiceCommand(detail);
    const originalId = before && pendingPracticeRequest(authority, before);
    const retryAvailable =
      !!originalId &&
      !!latest &&
      before?.expected_attempt === latest.expected_attempt &&
      before.target_id === latest.target_id &&
      pendingPracticeRequest(authority, latest) === originalId;
    if (decision === 'retry_copy' && retryAvailable)
      return deliverCopy(authority, detail, 'release_copy', signal, originalId);
    return { detail, retryAvailable };
  }
  if (decision === 'release_copy' || decision === 'verify_copy')
    return deliverCopy(authority, current, decision, signal);

  const action = decision === 'return_copy' ? 'return_copy' : 'approve_copy';
  if (
    proposal.status !== 'submitted' ||
    !proposal.submission_id ||
    !note.trim() ||
    (action === 'approve_copy' && (current.source_changed || current.conflicts.length)) ||
    (decision === 'approve_and_send' && !canApproveAndSend(current))
  )
    throw new Error('Check the review note and current copy before continuing.');

  try {
    const receipt = await changeBomWorkspace(
      authority,
      {
        action,
        proposal_id: proposal.proposal_id,
        submission_id: proposal.submission_id,
        expected_revision: proposal.revision,
        content_hash: proposal.content_hash,
        reason: note.trim(),
      },
      signal,
    );
    confirmCopyReceipt(receipt, {
      proposalId: proposal.proposal_id,
      revision: proposal.revision,
      parents: proposal.branches.map((b) => b.new_part_number),
      status: action === 'approve_copy' ? 'approved' : 'preliminary',
    });
  } catch (error) {
    if (signal.aborted || error instanceof WorkspaceAccessChanged) throw error;
    const detail = await refreshReviewedCopy(authority, proposal, signal);
    const warning =
      detail.proposal.status === 'approved'
        ? 'The approval reply was uncertain. No practice send was requested from this review.'
        : error instanceof Error
          ? error.message
          : 'Could not confirm this review.';
    return { detail, warning };
  }
  if (decision === 'return_copy')
    return { message: proposal.root_part_number + ' returned to the assembly copy drafts.' };

  const approved = await refreshReviewedCopy(authority, proposal, signal);
  if (
    decision === 'approve_copy' &&
    approved.proposal.status === 'approved' &&
    !approved.proposal.delivery
  )
    return {
      message:
        proposal.root_part_number +
        ' approved in Companion. Find it under Assembly copies → Approved in Companion. No pc/MRP release was sent.',
    };
  if (
    decision !== 'approve_and_send' ||
    approved.practice_target !== current.practice_target ||
    approved.proposal.delivery != null ||
    practiceCommand(approved)?.action !== 'release_copy'
  )
    return {
      detail: approved,
      warning: 'The copy or practice destination changed. Nothing was sent from this review.',
    };
  return deliverCopy(authority, approved, 'release_copy', signal);
}
