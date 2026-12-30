import Big from 'big.js';
import { counter } from '../lib/remoteProtocol';
import type {
  PurchaseOrder,
  PurchaseTrace,
  PurchaseTraceEvent,
  ReceiptEntry,
} from './generated/types.gen';
import { requestTitle } from './purchasePosting';
import { historyEventLabel } from './purchaseProjection';

function matchesEvent(order: PurchaseOrder, event: PurchaseTraceEvent, receipt?: ReceiptEntry) {
  if (
    !Array.isArray(event.quotes) ||
    event.quotes.some(
      (quote) =>
        !counter(quote?.request_id) ||
        !counter(quote.reply_revision) ||
        !quote.part_number ||
        !quote.supplier_id ||
        !quote.stock_unit ||
        !quote.stock_quantity,
    ) ||
    (event.po_number && event.po_number !== order.po_number)
  )
    return false;
  if (event.verified !== true) return event.verified === false && event.receiver_number == null;
  if (
    !event.po_number ||
    !counter(event.issued_revision) ||
    BigInt(event.issued_revision) > BigInt(event.revision) ||
    event.status === 'sending' ||
    event.status === 'uncertain'
  )
    return false;
  if (event.action === 'issue_po' || event.action === 'amend_po')
    return event.issued_revision === event.revision && event.receiver_number == null;
  if (event.action === 'cancel_po')
    return event.status === 'cancelled' && event.receiver_number == null;
  const terms = receipt?.terms;
  return (
    !!receipt &&
    receipt.operation === event.action &&
    receipt.receiver_number === event.receiver_number &&
    (receipt.debit_number ?? null) === (event.debit_number ?? null) &&
    event.quotes.length <= 1 &&
    (!terms ||
      (terms.issued_revision === event.issued_revision &&
        event.quotes.every(
          (quote) =>
            quote.supplier_id === terms.supplier_id &&
            quote.part_number === terms.part_number &&
            quote.stock_unit === terms.stock_unit &&
            quote.reference === (terms.reference ?? ''),
        )))
  );
}

/** Pin all pages to the same order and contiguous retained revisions. */
export function matchesTrace(order: PurchaseOrder, trace: PurchaseTrace, after?: string) {
  if (
    !counter(order.revision) ||
    trace.through !== order.revision ||
    (after != null && !counter(after)) ||
    !Array.isArray(trace.events) ||
    !trace.events.length ||
    trace.events.length > 25
  )
    return false;
  const receipts = new Map(order.receipts.map((row) => [row.posted_revision, row]));
  let previous = BigInt(after ?? '0');
  for (const event of trace.events) {
    if (
      !counter(event?.revision) ||
      BigInt(event.revision) !== previous + 1n ||
      !matchesEvent(order, event, receipts.get(event.revision))
    )
      return false;
    previous++;
  }
  return (
    previous <= BigInt(order.revision) &&
    trace.next_after === (previous === BigInt(order.revision) ? null : String(previous))
  );
}

export function relativeRevision(revision: string, selected: string) {
  return (
    (revision === selected
      ? 'Selected'
      : BigInt(revision) < BigInt(selected)
        ? 'Before'
        : 'After') +
    ' revision ' +
    selected
  );
}

export function traceAction(event: PurchaseTraceEvent) {
  const action = requestTitle(event.action);
  if (action && !event.verified && !['sending', 'uncertain'].includes(event.status))
    return action + ' · unverified';
  return historyEventLabel(event);
}

/** Open commitments come from issued terms. A proposed edit can change or remove a line. */
export function traceObligations(order: PurchaseOrder) {
  const outstanding: string[] = [];
  if (!order.po_number || !order.issued_revision) return outstanding;
  const lines = new Map(
    (order.issued_document ?? order.document).lines.map((line) => [line.line_id, line]),
  );
  for (const balance of order.balances) {
    const line = lines.get(balance.line_id);
    if (!line) continue;
    if (order.status !== 'cancelled' && Big(balance.open_quantity).gt(0))
      outstanding.push(
        line.part_number + ' · ' + balance.open_quantity + ' ' + line.stock_unit + ' open',
      );
    for (const hold of balance.holds)
      outstanding.push(
        line.part_number +
          ' · ' +
          hold.quantity +
          ' ' +
          line.stock_unit +
          ' on hold · Receiver ' +
          hold.receiver_number,
      );
  }
  for (const debit of order.receipts) {
    if (debit.operation !== 'reject_receipt' || !debit.debit_number) continue;
    const prefix = 'Debit ' + debit.debit_number + ' · ';
    if (!debit.credit) outstanding.push(prefix + 'awaiting supplier response');
    else if (debit.credit.resolution === 'replacement_agreement') {
      const due = debit.replacement_open_quantity;
      if (due == null) outstanding.push(prefix + 'check replacement balance');
      else if (Big(due).gt(0))
        outstanding.push(
          prefix +
            due +
            ' ' +
            (lines.get(debit.line_id)?.stock_unit ?? 'units') +
            ' in replacements due',
        );
    }
  }
  return outstanding;
}
