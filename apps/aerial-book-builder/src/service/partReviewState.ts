import { canonicalUuid } from '../lib/remoteProtocol';
import type { BomCommandReceipt, PartDecision, PartEvidence } from './generated/types.gen';

type ExpectedPartChange =
  | { action: 'save_part'; revision: number; id?: string }
  | { action: 'submit_part'; revision: number; id: string };

export function nextPartRevision(previous: number, closed?: number | null) {
  if (closed == null) return previous + 1;
  if (!Number.isSafeInteger(closed) || closed <= previous || !Number.isSafeInteger(closed + 1))
    throw new Error(
      'The service could not confirm the saved part. Reopen it to check the current ECN.',
    );
  return closed + 1;
}

export function confirmedPartRevision(
  receipt: BomCommandReceipt,
  number: string,
  expected: ExpectedPartChange,
) {
  const saving = expected.action === 'save_part';
  if (
    receipt.action !== expected.action ||
    receipt.parents.length !== 1 ||
    receipt.parents[0] !== number ||
    receipt.status !== (saving ? 'preliminary' : 'submitted') ||
    receipt.revision !==
      (saving
        ? nextPartRevision(expected.revision, receipt.declined_through)
        : expected.revision) ||
    !canonicalUuid(receipt.proposal_id) ||
    (saving ? receipt.proposal_id === expected.id : receipt.proposal_id !== expected.id)
  ) {
    throw new Error(
      'The service could not confirm the saved part. Reopen it to check the current ECN.',
    );
  }
  return { revision: receipt.revision, id: receipt.proposal_id };
}

export function quantityReview(review: Pick<PartEvidence, 'impacts'>, decision?: PartDecision) {
  const requested = new Set(decision?.confirmed);
  const confirmed = new Set<string>();
  let missingSource = 0;
  for (const row of review.impacts) {
    if (row.unresolved) missingSource++;
    else if (requested.has(row.id)) confirmed.add(row.id);
  }
  const remaining = review.impacts.length - confirmed.size;
  const resolved =
    !review.impacts.length ||
    (!remaining &&
      confirmed.size === decision?.confirmed?.length &&
      !!decision?.resolution?.trim());
  return { confirmed, resolved, missingSource, remaining };
}
