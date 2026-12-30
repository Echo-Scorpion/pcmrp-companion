import type { BookPreparationView, BookWorkResponse } from './generated/types.gen';
import { sameContext } from '../lib/remoteProtocol';

export function bookWarningsAccepted(reviewed: BookPreparationView, accepted: boolean) {
  return Array.isArray(reviewed.warning_ids) && (!reviewed.warning_ids.length || accepted);
}

export function bookCaptureTime(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) ? date.toLocaleString() : null;
}

export function checkBookAccess(
  reply: { response?: Response; data?: Pick<BookWorkResponse, 'context'> },
  context: BookWorkResponse['context'],
  onAccessLost: () => void,
) {
  if (
    [401, 403, 426].includes(reply.response?.status ?? 0) ||
    (reply.data && !sameContext(reply.data.context, context))
  ) {
    onAccessLost();
    throw new Error('Book access changed.');
  }
}

export function sameBookBasis(left: BookWorkResponse, right: BookWorkResponse) {
  return (
    left.job_id === right.job_id &&
    left.operation === right.operation &&
    left.generation_id === right.generation_id &&
    left.policy_revision === right.policy_revision &&
    left.business_date === right.business_date &&
    sameContext(left.context, right.context)
  );
}
