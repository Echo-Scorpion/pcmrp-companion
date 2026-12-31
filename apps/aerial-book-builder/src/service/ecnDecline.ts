import type { BomCommandReceipt, DeclineBom, DeclinePart, ReviewCopy } from './generated/types.gen';

export type DeclineTarget =
  | Omit<DeclinePart, 'reason'>
  | Omit<DeclineBom, 'reason'>
  | (Omit<ReviewCopy, 'reason'> & { action: 'decline_copy' });

export function confirmDecline(target: DeclineTarget, number: string, receipt: BomCommandReceipt) {
  const id = target.action === 'decline_bom' ? target.submission_id : target.proposal_id;
  if (
    receipt.action !== target.action ||
    receipt.status !== 'declined' ||
    receipt.proposal_id !== id ||
    receipt.revision !== target.expected_revision ||
    !receipt.parents.includes(number) ||
    (target.action !== 'decline_copy' && receipt.parents.length !== 1) ||
    receipt.operation_id ||
    receipt.queued_boms?.length
  )
    throw new Error(
      'Companion could not confirm the decline. Refresh the queue to check the decision.',
    );
}
