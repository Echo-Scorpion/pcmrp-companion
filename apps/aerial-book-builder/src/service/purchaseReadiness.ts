import type { DeliverySupport, PurchaseListResponse, SourceCheck } from './generated/types.gen';
import { pendingPosts } from './purchasePosting';

type Operation = DeliverySupport['operations'][number];
type Evidence = Pick<PurchaseListResponse, 'delivery' | 'posting_readiness'>;

const comparisons = {
  issue_po: 'Matched one discounted PO, including pack quantities.',
  amend_po: 'Pending · Revised lines and quantities.',
  cancel_po: 'Pending · Remaining balance after cancellation.',
  receive_po:
    'Compared two Stores receipts. Split freight and inspection holds still need verification.',
  accept_receipt: 'Pending · Transfer from Hold to Stores.',
  reject_receipt: 'Pending · Returned quantity and vendor debit.',
  correct_receipt: 'Pending · Original receipt and corrected quantity on hold.',
} satisfies Record<Operation, string>;

const operations = Object.keys(comparisons) as Operation[];
const minute = 60_000;
const maxServerLead = 5_000;

function timestamp(value: string | null) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(value))
    return NaN;
  const parsed = Date.parse(value);
  // Date.parse alone accepts impossible calendar dates and rolls them into the next month.
  if (!Number.isFinite(parsed)) return NaN;
  return new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19) ? parsed : NaN;
}

// Date.parse drops sub-millisecond digits. Compare validated UTC observations
// at their original precision before using the desktop clock for expiry.
function utcKey(value: string) {
  return value.slice(0, 19) + value.slice(20, -1).padEnd(7, '0');
}

function validSource(check: SourceCheck, observed: string) {
  if (!check || typeof check.overdue !== 'boolean') return false;
  const { outcome, checked_at: at, last_success_at: success } = check;
  if (outcome === 'unverified') return at === null && success === null && !check.overdue;
  if (!at || !Number.isFinite(timestamp(at)) || utcKey(at) > utcKey(observed)) return false;
  if (outcome === 'failed') {
    if (success === null) return !check.overdue;
    return Number.isFinite(timestamp(success)) && utcKey(success) <= utcKey(at);
  }
  return (outcome === 'published' || outcome === 'unchanged') && at === success;
}

// Only the explicit list check can identify the destination. Never carry forward
// a previous order's delivery flags, even for the same employee and service.
export function reviewPosting(
  { delivery, posting_readiness: check }: Evidence,
  access: { approve: boolean; receive: boolean },
  wallTime: number,
  elapsedMs = 0,
) {
  if (!check || !delivery) return null;
  const { destination, source_check: source } = check;
  const checkedAt = timestamp(check.checked_at);
  // A small server lead must never buy extra time. Charge even the trip to
  // the server against the one-minute lifetime of this read-only display.
  const now = Math.max(wallTime, checkedAt + elapsedMs);
  const expiresAt = checkedAt + minute;
  const admitted = delivery.operations;
  if (
    (destination !== 'approval_only' && destination !== 'practice') ||
    typeof check.approve !== 'boolean' ||
    typeof check.receive !== 'boolean' ||
    !Number.isFinite(checkedAt) ||
    !Number.isFinite(wallTime) ||
    !Number.isFinite(elapsedMs) ||
    elapsedMs < 0 ||
    checkedAt > wallTime + maxServerLead ||
    now >= expiresAt ||
    !validSource(source, check.checked_at) ||
    !Array.isArray(admitted) ||
    delivery.available !== admitted.length > 0 ||
    delivery.available !== (destination === 'practice') ||
    admitted.some((op) => !operations.includes(op)) ||
    new Set(admitted).size !== admitted.length
  )
    return null;

  const approve = check.approve && access.approve === true;
  const receive = check.receive && access.receive === true;
  const successful = source.outcome === 'published' || source.outcome === 'unchanged';
  const sourceAt = timestamp(source.checked_at);
  // The service marks a check overdue when its age exceeds one hour.
  const sourceExpires = sourceAt + 60 * minute + 1;
  const current = successful && !source.overdue && now < sourceExpires;
  const nextChange = current ? Math.min(sourceExpires, expiresAt) : expiresAt;
  return {
    destination,
    checkedAt,
    expiresAt,
    nextChange,
    remainingMs: Math.ceil(nextChange - now),
    source: successful && !current ? ('overdue' as const) : source.outcome,
    sourceAt: Number.isFinite(sourceAt) ? sourceAt : null,
    approve,
    receive,
    rows: operations.map((operation) => {
      const { title, role } = pendingPosts[operation];
      const allowed = role === 'approve' ? approve : receive;
      const included = admitted.includes(operation);
      const needsSource = !current && (operation === 'issue_po' || operation === 'amend_po');
      return {
        operation,
        title,
        role,
        comparison: comparisons[operation],
        admitted: included,
        allowed,
        needsSource,
        practice: included && allowed && !needsSource,
      };
    }),
  };
}

export type PostingReview = NonNullable<ReturnType<typeof reviewPosting>>;
