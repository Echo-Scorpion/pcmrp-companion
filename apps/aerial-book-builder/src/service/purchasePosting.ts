import Big from 'big.js';
import type {
  DeliverySupport,
  PurchaseDocument,
  PurchaseOrder,
  PurchaseOrderLine,
} from './generated/types.gen';
import { quoteDecimal } from './supplierQuoteSeed';

type PendingPost = NonNullable<PurchaseOrder['pending_operation']>;
export const pendingPosts = {
  issue_po: {
    title: 'PO issue',
    role: 'approve',
    check: 'An order may already exist.',
    avoid: 'Do not issue a second PO.',
  },
  amend_po: {
    title: 'Amendment',
    role: 'approve',
    check: 'Compare the changes with the original PO.',
    avoid: 'Do not send another amendment.',
  },
  cancel_po: {
    title: 'Cancellation',
    role: 'approve',
    check: 'Check the open balance.',
    avoid: 'Hold any replacement order.',
  },
  receive_po: {
    title: 'Receipt',
    role: 'receive',
    check: 'Keep the packing slip.',
    avoid: 'Do not receive it again.',
  },
  accept_receipt: {
    title: 'Inspection release',
    role: 'receive',
    check: 'These parts may already be in usable stock.',
    avoid: 'Do not release them twice.',
  },
  reject_receipt: {
    title: 'Supplier return',
    role: 'receive',
    check: 'A vendor debit may already exist.',
    avoid: 'Do not return these parts twice.',
  },
  correct_receipt: {
    title: 'Receipt correction',
    role: 'receive',
    check: 'Check the original Receiver and the quantity still on hold.',
    avoid: 'Do not repeat the correction.',
  },
} satisfies Record<
  PendingPost,
  { title: string; check: string; avoid: string; role: 'approve' | 'receive' }
>;

function postingInfo(action: string) {
  return Object.hasOwn(pendingPosts, action) ? pendingPosts[action as PendingPost] : undefined;
}

export function requestTitle(action: string) {
  return postingInfo(action)?.title;
}

export function unconfirmedMessage(order: PurchaseOrder, action: string) {
  const operation =
    action === 'issue' || action === 'approve_issue'
      ? (order.document.change ?? 'issue_po')
      : action === 'verify'
        ? order.pending_operation
        : action;
  const detail = postingInfo(operation ?? '');
  return (
    (detail?.title ?? 'Posting') +
    ' unconfirmed. Do not post it again. ' +
    (detail?.check ?? 'Keep the original record.') +
    ' Check the order or ask Purchasing to reconcile it with pc/MRP.'
  );
}

export function postingCheck(
  action: PendingPost,
  delivery: DeliverySupport,
  access: { approve: boolean; receive: boolean },
) {
  const detail = postingInfo(action);
  if (!detail)
    return {
      title: 'Posting',
      warning: 'Keep the original record. Do not submit again.',
      allowed: false,
      available: false,
      instruction: 'Ask an administrator to check this operation.',
    };
  const { title, role, check, avoid } = detail;
  const allowed = access[role];
  const available = delivery.available && delivery.operations.includes(action);
  const instruction = !allowed
    ? (role === 'approve' ? 'Ask a purchasing approver' : 'Ask a receiver') +
      ' to check this order.'
    : available
      ? 'Check the result without sending it again.'
      : 'Use the original connection to check this result.';
  return { title, warning: check + ' ' + avoid, allowed, available, instruction };
}

export function approvalEffect(change: NonNullable<PurchaseDocument['change']>) {
  switch (change) {
    case 'cancel_po':
      return 'Approval alone leaves the open balance in place until pc/MRP confirms cancellation.';
    case 'amend_po':
      return 'Approval alone leaves the issued PO unchanged until pc/MRP confirms the amendment.';
    case 'issue_po':
      return 'Approval adds no incoming stock and sends nothing to the supplier.';
  }
}

export const limitMessages: Record<string, string> = {
  above_approval_limit:
    'This commitment exceeds your approval limit. Ask someone with a higher limit to approve it.',
  approval_currency:
    'This order uses a different currency. Ask someone authorized for this currency to approve it.',
  approval_total_unknown:
    'The full total is unknown. Confirm all charges or ask someone with unlimited authority to approve it.',
};
export function approvalMessage(code: string | undefined) {
  return code && Object.hasOwn(limitMessages, code) ? limitMessages[code] : null;
}

// Printable Windows-1252, including the extra characters in bytes 0x80–0x9f.
const nativeText = /^[ -~\u00a0-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/u;

function fieldProblem(label: string, value: string, limit: number) {
  if (!nativeText.test(value)) return label + ' must use Windows-1252 characters for pc/MRP.';
  if (value.length > limit) return label + ' must be ' + limit + ' characters or fewer for pc/MRP.';
  return null;
}

export function packingSlipProblem(slip: string) {
  return fieldProblem('Packing slip', slip.trim(), 20);
}

export function reasonProblem(reason: string) {
  return fieldProblem('Reason', reason.trim(), 256);
}

const headers = [
  ['terms', 'Payment terms', 20],
  ['ship_to', 'Ship to', 254],
  ['reference', 'Reference', 128],
  ['related_document', 'Related SO or contract', 21],
  ['notes', 'Supplier instructions', 256],
  ['supplier_id', 'Supplier ID', 9],
  ['supplier_name', 'Supplier name', 41],
] as const;
const lineFields = [
  ['part_number', 'Part number', 31],
  ['description', 'Description', 90],
  ['stock_unit', 'Stock unit', 6],
  ['purchase_unit', 'Purchase unit', 6],
] as const;
type ReviewedLine = Pick<
  PurchaseOrderLine,
  (typeof lineFields)[number][0] | 'purchase_quantity' | 'units_per_purchase' | 'offer'
>;
type ReviewedOrder = Pick<PurchaseDocument, (typeof headers)[number][0] | 'currency'> & {
  lines: ReviewedLine[];
};

function nativeQuantityProblem(line: ReviewedLine) {
  const entered = quoteDecimal(line.purchase_quantity, true);
  if (!entered) return null; // The draft already marks invalid or incomplete entries.
  const purchase = Big(entered);
  // Always use the edited purchase count, even when a saved stock count is present.
  const stock = purchase.times(line.units_per_purchase);
  for (const [label, value] of [
    ['Purchase quantity', purchase],
    ['Stock quantity', stock],
  ] as const) {
    if (value.gte(10_000_000) || !value.mod('0.001').eq(0))
      return label + ' must be below 10 million with at most three decimal places for pc/MRP.';
  }
  return null;
}

function nativePriceProblem(line: ReviewedLine) {
  const ratio = Big(line.units_per_purchase);
  const gross = Big(line.offer.price);
  if (ratio.gte(10_000_000) || gross.gte(10_000_000) || gross.gte(ratio.times(10_000_000)))
    return 'pc/MRP requires a conversion, purchase price and stock-unit cost below 10 million.';
  // The purchase price and the discounted price must both divide exactly
  // into millionths of a stock unit's cost. Never round the supplier offer.
  const millionths = gross.times(1_000_000);
  const discounted = millionths
    .times(Big(100).minus(line.offer.discount_percent ?? '0'))
    .times('0.01');
  if (!millionths.mod(ratio).eq(0) || !discounted.mod(ratio).eq(0))
    return (
      'Check the quoted price and discount. The cost per ' +
      line.stock_unit +
      ' must fit six decimal places before and after discount in pc/MRP. Ask for a revised quote.'
    );
  return null;
}

export const currencyReview =
  'This pc/MRP connection can only issue or amend orders in USD. Ask the supplier for a USD quote and use that reply for the order.';
export const paymentReview =
  'These payment terms need review by Purchasing. pc/MRP can calculate a NET date only for NET followed by one to three digits. Confirm the actual terms before continuing.';

export function nativeOrderProblem(
  document: ReviewedOrder,
  action: NonNullable<PurchaseOrder['pending_operation']>,
) {
  if ((action === 'issue_po' || action === 'amend_po') && document.currency !== 'USD')
    return { field: 'currency', message: currencyReview };
  for (const [field, label, limit] of headers) {
    const message = fieldProblem(label, (document[field] ?? '').trim(), limit);
    if (message) return { field, message };
  }
  for (const line of document.lines) {
    for (const [field, label, limit] of lineFields) {
      const message = fieldProblem(label, line[field], limit);
      if (message) return { field, message: line.part_number + ' · ' + message };
    }
    if (action === 'issue_po' || action === 'amend_po') {
      const message = nativeQuantityProblem(line);
      if (message)
        return {
          field: 'purchase_quantity',
          part: line.part_number,
          message: line.part_number + ' · ' + message,
        };
      const price = nativePriceProblem(line);
      if (price) return { field: 'price', message: line.part_number + ' · ' + price };
    }
  }
  // Match the native writer's Unicode word boundary and simple NET grammar.
  const terms = document.terms?.trim() ?? '';
  if (
    ['issue_po', 'amend_po', 'receive_po', 'reject_receipt'].includes(action) &&
    /(?:^|[^\p{L}\p{Mn}\p{Nd}\p{Pc}])NET/iu.test(terms) &&
    !/^NET *[0-9]{1,3}$/iu.test(terms)
  )
    return { field: 'terms', message: paymentReview };
  return null;
}

export function postingInProgress(order: PurchaseOrder) {
  return !!order.pending_operation || order.status === 'sending' || order.status === 'uncertain';
}

// A successful read can still describe an unresolved posting. It must not
// count as a confirmed shared submission or close the review as successful.
export function confirmedPurchaseWork(order: PurchaseOrder, declined: string | null) {
  return !declined && !order.receipt_rejection && !postingInProgress(order);
}

// Command replays can return *any* newer revision. Only a direct claim and
// definitive no-op for this receipt leave the reviewed line and balance intact.
export function declinedReceipt(before: PurchaseOrder, saved: PurchaseOrder, action: string) {
  const [result, claim] = saved.history;
  if (
    !before.po_number ||
    !before.issued_revision ||
    saved.order_id !== before.order_id ||
    saved.po_number !== before.po_number ||
    saved.issued_revision !== before.issued_revision ||
    saved.pending_operation ||
    !['open', 'partial'].includes(saved.status) ||
    saved.status !== before.status ||
    saved.receipts.length !== before.receipts.length ||
    result?.revision !== saved.revision ||
    result.status !== saved.status ||
    (!['conflict', 'unavailable'].includes(result.action) && !approvalMessage(result.action)) ||
    claim?.status !== 'sending' ||
    claim.action !== action ||
    claim.revision !== String(BigInt(before.revision) + 1n) ||
    saved.revision !== String(BigInt(before.revision) + 2n)
  )
    return null;
  const limit = approvalMessage(result.action);
  if (limit) return 'Nothing was posted. ' + limit;
  if (result.action === 'unavailable')
    return 'pc/MRP was unavailable. Nothing was posted. Try again when the service is available.';
  return (
    'Nothing was posted. ' +
    (result.reason || 'Check the current pc/MRP record and receipt details.')
  );
}
