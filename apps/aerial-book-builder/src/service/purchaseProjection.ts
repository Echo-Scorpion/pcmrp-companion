import Big from 'big.js';
import type {
  OrderLineSelection,
  PurchaseActivity,
  PurchaseDocument,
  PurchaseLimit,
  PurchaseOrder,
  PurchaseOrderLine,
  QuoteDetail,
  QuoteReply,
  ReplyLine,
} from './generated/types.gen';
import type { DraftInput } from './purchaseClient';
import { requestTitle } from './purchasePosting';
import { quoteDecimal } from './supplierQuoteSeed';

export function purchaseDateReview(
  line: Pick<PurchaseActivity, 'order_date' | 'due_date' | 'last_receipt'>,
) {
  // These are ISO calendar dates. Only the current required date affects delivery.
  if (!line.order_date) return null;
  const due = line.due_date && line.due_date < line.order_date;
  const receipt = line.last_receipt && line.last_receipt < line.order_date;
  if (due && receipt) return 'Due and receipt before PO date';
  if (due) return 'Due before PO date';
  return receipt ? 'Receipt before PO date' : null;
}

export function purchasingBalance(
  line: Pick<PurchaseActivity, 'status' | 'stock_open' | 'stock_unit'>,
) {
  const complete = line.status === 'closed' || line.status === 'fulfilled';
  const status = line.status === 'closed' ? 'Closed' : 'Received';
  if (line.status === 'excluded') return 'Check source';
  if (line.stock_open === null) return complete ? status : 'Check source';
  const quantity = line.stock_open + ' ' + (line.stock_unit || 'units') + ' open';
  return complete ? status + ' · ' + quantity : quantity;
}

export function approvalProblem(
  doc: Pick<PurchaseDocument, 'currency' | 'delivered_total' | 'freight_review'>,
  limit?: PurchaseLimit | null,
  extras = '0',
) {
  if (!limit) return null;
  if (doc.currency !== limit.currency) return 'approval_currency';
  if (doc.delivered_total == null || doc.freight_review) return 'approval_total_unknown';
  return Big(doc.delivered_total).plus(extras).gt(limit.amount) ? 'above_approval_limit' : null;
}

export function today() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}
export function displayDate(value?: string | null) {
  if (!value) return '—';
  const local = new Date(value.length === 10 ? value + 'T12:00:00' : value);
  return local.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
export function money(value: string, currency: string) {
  const amount = Big(value);
  return (
    amount
      .toFixed(Math.max(2, amount.toFixed().split('.')[1]?.length ?? 0))
      .replace(/\B(?=(\d{3})+\.)/gu, ',') +
    ' ' +
    currency
  );
}
// Retain precision on very small costs even after dividing a discounted pack price.
const Precise = Big();
Precise.DP = 60;
function net(reply: Pick<QuoteReply, 'price' | 'discount_percent'>) {
  return Precise(reply.price)
    .times(Precise(100).minus(reply.discount_percent ?? '0'))
    .div(100);
}
export function offerUnits(
  terms: Pick<ReplyLine, 'price_basis' | 'units_per_pack' | 'minimum_units'>,
  requested: string,
) {
  const count =
    terms.price_basis === 'pack'
      ? Precise(requested).div(terms.units_per_pack).round(0, Precise.roundUp)
      : Precise(requested);
  const units =
    terms.minimum_units && count.lt(terms.minimum_units) ? Precise(terms.minimum_units) : count;
  return units.toFixed();
}
export function offerPreview(terms: ReplyLine, requested: string) {
  const units = offerUnits(terms, requested);
  return {
    units,
    amount: money(net(terms).times(units).toFixed(), terms.currency),
  };
}
export function unitPrice(reply: QuoteReply) {
  const cost = net(reply);
  const each = cost.div(reply.units_per_pack);
  const rounded = each.round(Math.max(6, 1 - each.e));
  const approximate = !rounded.times(reply.units_per_pack).eq(cost);
  return (approximate ? '≈ ' : '') + money(rounded.toFixed(), reply.currency);
}
export const orderLabel = (order: Pick<PurchaseOrder, 'order_id' | 'po_number' | 'status'>) =>
  order.po_number
    ? 'PO ' + order.po_number
    : order.status === 'blanket' || order.status === 'closed_blanket'
      ? 'Agreement #' + order.order_id
      : (order.status === 'draft' ? 'Draft ' : 'Order ') + order.order_id;
export const statusLabel: Record<PurchaseOrder['status'], string> = {
  draft: 'Draft',
  submitted: 'Awaiting approval',
  approved: 'Approved',
  blanket: 'Active',
  closed_blanket: 'Closed',
  cancelled: 'Cancelled',
  sending: 'Sending to pc/MRP',
  uncertain: 'Needs verification',
  open: 'Open',
  partial: 'Partly received',
  received: 'Received',
};
export const eventLabel: Record<string, string> = {
  acknowledge: 'Supplier confirmation recorded',
  accept_schedule: 'Delivery dates accepted for Planning',
  route_approval: 'Substitute assigned',
  withdraw_approval_route: 'Substitute withdrawn',
  approval_route_changed: 'Approval authority changed · decision still pending',
  approval_route_expired: 'Substitution expired · decision still pending',
  planning_changed: 'Demand changed before issue · review the current plan',
  withdraw_schedule: 'Planning dates withdrawn',
  compare_freight: 'Invoice freight compared',
  reconcile_freight: 'Receiver freight verified in pc/MRP',
  approval_currency: 'Approval currency changed before issue',
  approval_total_unknown: 'Total could not be confirmed within the approval limit',
  above_approval_limit: 'Approval limit changed before issue',
  replace: 'Replacement requested',
  replacement: 'Replacement draft created',
  resolve_credit: 'Supplier response recorded',
  review_receipt: 'Receiver reviewed',
  link_replacement: 'Replacement delivery linked',
  create: 'Draft created',
  edit: 'Saved changes',
  submit: 'Submitted for approval',
  return: 'Returned for changes',
  approve: 'Approved',
  approve_issue: 'Approved and requested issue',
  issue: 'Requested issue',
  issue_po: 'Issued to pc/MRP',
  amend_po: 'Amendment posted',
  cancel_po: 'Open balance cancelled',
  cancel: 'Proposal cancelled',
  revise: 'Revision started',
  request_cancel: 'Cancellation requested',
  close_blanket: 'Agreement closed',
  reopen_blanket: 'Agreement reopened',
  verify: 'Checked pc/MRP',
  unknown: 'Awaiting confirmation',
  conflict: 'pc/MRP declined the change',
  unavailable: 'Delivery unavailable',
  supplier_unavailable: 'Supplier verification failed',
  source_unverified: 'Issue paused for a source check',
  receive_po: 'Received',
  accept_receipt: 'Released from inspection',
  reject_receipt: 'Returned to supplier',
  correct_receipt: 'Corrected held stock',
};

// A verified debit records a stock movement. Pickup needs separate evidence.
export function postedEventLabel(action: string) {
  return action === 'reject_receipt' ? 'Return posted' : (eventLabel[action] ?? action);
}

export function historyEventLabel(
  event: Pick<PurchaseOrder['history'][number], 'status' | 'action'>,
) {
  if (event.status === 'sending' || event.status === 'uncertain') {
    if (event.action === 'verify') return 'Verification requested';
    const title = requestTitle(event.action);
    if (title) return title + (event.status === 'sending' ? ' requested' : ' unconfirmed');
  }
  return postedEventLabel(event.action);
}

export function currentReply(offer: QuoteReply, asOf = today()) {
  return !offer.award_block && (!offer.valid_until || offer.valid_until >= asOf);
}
export function lineDelivery(offer: QuoteReply, lineCount: number) {
  const { freight, lot_charge, tax_percent, discount_percent } = offer;
  if (freight == null || lot_charge == null || tax_percent == null || discount_percent == null)
    return { total: null, review: 'Missing charges' };
  // Order-level charges belong to an entire supplier basket. Never prorate them.
  if (lineCount > 1 && (!Big(freight).eq(0) || !Big(lot_charge).eq(0)))
    return { total: null, review: 'Shared RFQ charges' };
  const total = Precise(offer.quoted_total)
    .times(Precise(100).plus(tax_percent))
    .div(100)
    .plus(freight)
    .plus(lot_charge);
  return { total, review: null };
}
export function bestReply(
  offer: QuoteReply,
  replies: QuoteReply[],
  asOf = today(),
  lineCount: number | ((reply: QuoteReply) => number) = 1,
) {
  if (!currentReply(offer, asOf)) return false;
  const size = typeof lineCount === 'number' ? () => lineCount : lineCount;
  const { total } = lineDelivery(offer, size(offer));
  if (!total) return false;
  const other = replies.filter(
    (item) =>
      item.supplier_id !== offer.supplier_id &&
      item.part_number === offer.part_number &&
      item.currency === offer.currency &&
      currentReply(item, asOf),
  );
  return (
    other.length > 0 &&
    other.every((item) => {
      const { total: otherTotal } = lineDelivery(item, size(item));
      return otherTotal !== null && total.lt(otherTotal);
    })
  );
}

export function bestBasket(request: QuoteDetail, asOf = today()) {
  const totals = request.supplier_totals;
  // A legacy RFQ can lack a pinned reference even when both suppliers volunteer one.
  const references = new Map<string, string>();
  for (const reply of request.replies) {
    if (!currentReply(reply, asOf)) continue;
    const reference = JSON.stringify([
      reply.specification?.document,
      reply.specification?.revision,
    ]);
    const prior = references.get(reply.part_number);
    if (prior && prior !== reference) return undefined;
    references.set(reply.part_number, reference);
  }
  if (
    totals.length < 2 ||
    totals.some(
      (total) =>
        total.currency !== totals[0].currency ||
        total.quoted_lines !== total.total_lines ||
        total.delivered_total == null ||
        request.replies.filter(
          (r) =>
            r.supplier_id === total.supplier_id &&
            r.currency === total.currency &&
            currentReply(r, asOf),
        ).length !== total.total_lines,
    )
  )
    return undefined;
  return totals.find((total) =>
    totals.every(
      (other) => total === other || Big(total.delivered_total!).lt(other.delivered_total!),
    ),
  );
}

/** A changed or withdrawn choice still reserves its part until the buyer
 * reviews it. Never fall back to a whole basket or pick a new winner for it. */
export function reviewAward(replies: QuoteReply[], chosen: QuoteReply[], asOf = today()) {
  const assigned = new Map(chosen.map((item) => [item.part_number, item]));
  const available = replies.filter((reply) => currentReply(reply, asOf));
  function included(reply: QuoteReply) {
    const saved = assigned.get(reply.part_number);
    return !!saved && saved.supplier_id === reply.supplier_id && saved.revision === reply.revision;
  }
  const selected = available.filter(included);
  const current = new Set(selected.map((line) => line.part_number));
  const changedParts = [...assigned.keys()].filter((part) => !current.has(part));
  return { available, selected, changedParts, included, assigned };
}

export function quoteAward(request: QuoteDetail, replies: QuoteReply[]): DraftInput {
  if (
    !replies.length ||
    replies.some(
      (r) => r.currency !== replies[0].currency || r.supplier_id !== replies[0].supplier_id,
    )
  )
    throw new Error('Choose replies from one supplier in one currency.');
  return {
    supplier_id: replies[0].supplier_id,
    lines: replies.map((reply) => ({
      part_number: reply.part_number,
      request_id: request.request_id,
      reply_revision: reply.revision,
    })),
  };
}

export type EditableLine = Omit<PurchaseOrderLine, 'line_id' | 'amount' | 'stock_quantity'>;
export function draftRows(request: QuoteDetail, vendor: string): EditableLine[] {
  return request.lines.flatMap((line) => {
    const offer = request.replies.find(
      (item) => item.supplier_id === vendor && item.part_number === line.part_number,
    );
    if (!offer) return [];
    return [
      {
        request_id: request.request_id,
        part_number: line.part_number,
        description: line.description,
        recommendation: line.recommendation,
        requested_quantity: line.quantity,
        stock_unit: line.stock_unit,
        offer,
        expected_date: null,
        purchase_quantity: offer.order_units,
        purchase_unit: offer.price_basis === 'pack' ? 'pack' : line.stock_unit,
        units_per_purchase: offer.units_per_pack,
      },
    ];
  });
}

// The service resolves saved prices and conversions from the retained quote.
// This is only an exact amount preview while an order field is being edited.
export function prices(line: Pick<EditableLine, 'offer' | 'units_per_purchase'>, count: string) {
  const valid = quoteDecimal(count, true);
  if (!valid) return null;
  const qty = Big(valid);
  if (line.offer.price_basis === 'pack' && !qty.mod(1).eq(0)) return null;
  if (line.offer.minimum_units && qty.lt(line.offer.minimum_units)) return null;
  const stock = qty.times(line.units_per_purchase).toFixed();
  if (!quoteDecimal(stock, true)) return null;
  return { amount: net(line.offer).times(qty).toFixed(), stock };
}
export function orderInput(line: EditableLine): OrderLineSelection {
  const purchase_quantity = quoteDecimal(line.purchase_quantity, true);
  if (
    purchase_quantity &&
    line.offer.minimum_units &&
    Big(purchase_quantity).lt(line.offer.minimum_units)
  )
    throw new Error(
      'The minimum for ' +
        line.part_number +
        ' is ' +
        line.offer.minimum_units +
        ' ' +
        line.purchase_unit +
        '.',
    );
  if (!purchase_quantity || !prices(line, purchase_quantity))
    throw new Error('Enter a valid quantity for ' + line.part_number + '.');
  return {
    request_id: line.request_id,
    part_number: line.part_number,
    reply_revision: line.offer.revision,
    purchase_quantity,
    purchase_unit: line.purchase_unit,
    expected_date: line.expected_date || null,
  };
}
export function repeatPurchase(order: PurchaseOrder): DraftInput {
  const { supplier_id, ship_to, terms, lines } = order.document;
  return {
    supplier_id,
    ship_to,
    terms,
    copy_of: order.order_id,
    lines: lines.map((line) => ({ ...orderInput(line), expected_date: null })),
  };
}
export function purchaseBasis(document: PurchaseDocument) {
  return document.lines
    .map((line) => line.offer.reference)
    .filter((s): s is string => !!s)
    .filter((value, index, all) => all.indexOf(value) === index)
    .join(', ');
}
