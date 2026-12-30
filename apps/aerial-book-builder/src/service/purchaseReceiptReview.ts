import Big from 'big.js';
import { counter } from '../lib/remoteProtocol';
import type {
  DeliverySupport,
  HeldReceipt,
  PurchaseOrder,
  PurchaseOrderLine,
  ReceiptBalance,
  ReceiptEntry,
} from './generated/types.gen';
import type { OrderPanelProps } from './purchaseBoard';
import { quoteDecimal } from './supplierQuoteSeed';
import { allocationBalance, responseBreakdown } from './supplierResponses';

export function postingTarget({ purchaseMode, record }: OrderPanelProps) {
  if (purchaseMode === 'detached') return 'Detached pc/MRP practice copy';
  if (purchaseMode === 'practice') return 'UTEM-Practice';
  // DeliverySupport lists operations, not the identity of a company or database.
  return purchaseMode === 'service' && !record.delivery.available
    ? 'Production posting disabled'
    : 'Verify pc/MRP destination';
}

export function supports(delivery: DeliverySupport, action: DeliverySupport['operations'][number]) {
  return delivery.available && delivery.operations.includes(action);
}

type InspectionAction = 'accept_receipt' | 'reject_receipt' | 'correct_receipt';

export function approvedLots(
  from: HeldReceipt | undefined,
  action: InspectionAction | 'receive_po',
) {
  if (!from?.inspection_required || action === 'correct_receipt' || action === 'receive_po')
    return [];
  return (from.lots ?? []).flatMap((lot) => {
    const maximum = action === 'accept_receipt' ? lot.release_quantity : lot.return_quantity;
    return stockAmount(maximum, true) ? [{ ...lot, maximum }] : [];
  });
}

export function inspectionAllowed(
  record: OrderPanelProps['record'],
  hold: HeldReceipt,
  action: InspectionAction,
) {
  if (!supports(record.delivery, action)) return false;
  if (action === 'correct_receipt') return !hold.correction_block;
  return (
    !hold.inspection_required ||
    (!!record.supports_receipt_reviews && approvedLots(hold, action).length > 0)
  );
}

export function inspectionSupported(delivery: DeliverySupport) {
  return supports(delivery, 'accept_receipt') && supports(delivery, 'reject_receipt');
}

export function receiptActions(view: OrderPanelProps) {
  const { delivery, order } = view.record;
  const options: ('receive' | 'release' | 'return' | 'correct')[] = [];
  if (view.checkPosting || order.pending_operation || !['open', 'partial'].includes(order.status))
    return options;
  const holds = order.balances.flatMap((line) => line.holds);
  if (supports(delivery, 'receive_po') && order.balances.some(canReceiveMore)) {
    options.push('receive');
  }
  const can = (action: InspectionAction) =>
    holds.some((hold) => inspectionAllowed(view.record, hold, action));
  if (can('accept_receipt')) options.push('release');
  if (can('reject_receipt')) options.push('return');
  if (can('correct_receipt')) options.push('correct');
  return options;
}

export function receiptAvailability(view: OrderPanelProps, options = receiptActions(view)) {
  const { delivery, order } = view.record;
  if (view.checkPosting || order.pending_operation) return 'Check the original posting first.';
  if (order.status === 'cancelled') return 'Cancelled · No further receipts.';
  if (order.status === 'received') return 'Closed to receipts.';
  if (
    !options.length &&
    order.balances.some((line) => line.holds.some((hold) => hold.inspection_required)) &&
    (supports(delivery, 'accept_receipt') || supports(delivery, 'reject_receipt'))
  )
    return 'Check the approved lot with Receiving before moving stock.';
  if (!options.length) return 'No receipt posting here. Ask Receiving to check pc/MRP.';
  return (view.receive ? 'Receiver can ' : 'Ask a receiver to ') + options.join(', ') + '.';
}

function stockAmount(value: string, positive = false) {
  const text = typeof value === 'string' && quoteDecimal(value, positive);
  if (!text) return null;
  const amount = Big(text);
  return amount.times(1000).mod(1).eq(0) ? amount : null;
}

export function canReceiveMore(balance: ReceiptBalance) {
  return stockAmount(balance.open_quantity, true) !== null;
}

// Replay the signed journal in posting order. A line total cannot establish which
// Receiver still has stock, and a direct Stores receipt cannot fund a return.
function reconciles(
  order: PurchaseOrder,
  line: PurchaseOrderLine,
  balance: ReceiptBalance,
  events: ReceiptEntry[],
) {
  const units = quoteDecimal(line.units_per_purchase ?? '', true);
  if (
    !units ||
    !line.stock_unit?.trim() ||
    !counter(order.revision) ||
    !counter(order.issued_revision)
  )
    return false;
  const ratio = Big(units);
  const latest = BigInt(order.revision);
  const issued = BigInt(order.issued_revision);
  if (issued > latest) return false;

  const receivers = new Map<string, { arrival: ReceiptEntry; held: Big }>();
  let previous = 0n;
  let usable = Big(0);
  let rejected = Big(0);
  for (const entry of events) {
    const { operation, receiver_number: number, area } = entry;
    const quantity = stockAmount(entry.stock_quantity, true);
    if (!quantity || !number?.trim() || !entry.packing_slip?.trim() || !entry.received_date)
      return false;
    if (!counter(entry.posted_revision)) return false;
    const posted = BigInt(entry.posted_revision);
    if (posted <= previous || posted > latest) return false;
    previous = posted;
    // A release is a stock transfer. The other movements must also fit purchase units.
    if (operation !== 'accept_receipt' && !quantity.times(1000).mod(ratio).eq(0)) return false;
    const source = receivers.get(number);
    if (operation === 'receive_po') {
      const terms = entry.terms;
      const conversion = quoteDecimal(terms?.units_per_purchase ?? '', true);
      if (
        source ||
        (area !== 'Hold' && area !== 'Stores') ||
        !terms ||
        terms.part_number !== line.part_number ||
        terms.stock_unit !== line.stock_unit ||
        !conversion ||
        !ratio.eq(conversion) ||
        (terms.issued_revision === order.issued_revision &&
          terms.purchase_unit !== line.purchase_unit) ||
        !counter(terms.issued_revision) ||
        BigInt(terms.issued_revision) > issued ||
        BigInt(terms.issued_revision) >= posted
      )
        return false;
      receivers.set(number, { arrival: entry, held: area === 'Hold' ? quantity : Big(0) });
      if (area === 'Stores') usable = usable.plus(quantity);
      continue;
    }
    if (
      !source ||
      source.arrival.packing_slip !== entry.packing_slip ||
      source.arrival.received_date > entry.received_date ||
      source.held.lt(quantity)
    )
      return false;
    source.held = source.held.minus(quantity);
    if (operation === 'accept_receipt' && area === 'Stores') usable = usable.plus(quantity);
    else if (operation === 'reject_receipt' && area === 'Return') {
      if (!entry.debit_number?.trim() || entry.debit_number === number) return false;
      rejected = rejected.plus(quantity);
    } else if (operation !== 'correct_receipt' || area !== 'Hold' || source.held.eq(0))
      return false;
  }

  // Match each remaining Hold exactly once, including the original slip and date.
  let held = Big(0);
  for (const hold of balance.holds) {
    const source = receivers.get(hold.receiver_number);
    if (
      !source ||
      source.arrival.packing_slip !== hold.packing_slip ||
      source.arrival.received_date !== hold.received_date ||
      !stockAmount(hold.quantity, true)?.eq(source.held)
    )
      return false;
    held = held.plus(source.held);
    receivers.delete(hold.receiver_number);
  }
  for (const source of receivers.values()) if (source.held.gt(0)) return false;
  const open = stockAmount(balance.open_quantity);
  const ordered = stockAmount(line.stock_quantity, true);
  return (
    !!open &&
    !!ordered &&
    !!stockAmount(line.purchase_quantity, true)?.times(ratio).eq(ordered) &&
    !!stockAmount(balance.usable_quantity)?.eq(usable) &&
    !!stockAmount(balance.rejected_quantity)?.eq(rejected) &&
    !!stockAmount(balance.held_quantity)?.eq(held) &&
    usable.plus(held).plus(rejected).plus(open).eq(ordered)
  );
}

// The slip describes what arrived. Only a verified count correction changes that number.
function disputedSlips(events: ReceiptEntry[]) {
  const corrected = new Map<string, Big>();
  for (const entry of events) {
    if (entry.operation !== 'correct_receipt') continue;
    const number = entry.receiver_number;
    corrected.set(number, (corrected.get(number) ?? Big(0)).plus(entry.stock_quantity));
  }
  return events.flatMap((entry) => {
    if (entry.operation !== 'receive_po' || entry.slip_quantity == null) return [];
    const stated = quoteDecimal(entry.slip_quantity);
    const count = Big(entry.stock_quantity).minus(corrected.get(entry.receiver_number) ?? 0);
    if (!stated || count.eq(stated)) return [];
    return [{ entry, stated, count: count.toFixed() }];
  });
}

// A proposed amendment cannot supply the issued quantity for this check.
export function receiptReviewLines(order: PurchaseOrder, includeHolds: boolean) {
  const issued = order.issued_document ?? order.document;
  const byLine = new Map<string, ReceiptEntry[]>();
  for (const entry of order.receipts) {
    const items = byLine.get(entry.line_id);
    if (items) items.push(entry);
    else byLine.set(entry.line_id, [entry]);
  }
  for (const balance of order.balances) {
    if (byLine.has(balance.line_id)) continue;
    const amounts = [balance.usable_quantity, balance.held_quantity, balance.rejected_quantity];
    if (balance.holds.length || amounts.some((value) => !stockAmount(value)?.eq(0)))
      byLine.set(balance.line_id, []);
  }
  return Array.from(byLine, ([id, events]) => {
    const line = issued.lines.find((item) => item.line_id === id);
    const balance = order.balances.find((item) => item.line_id === id);
    const verified = !!line && !!balance && reconciles(order, line, balance, events);
    const movements = events
      .filter(
        (entry) => entry.operation === 'reject_receipt' || entry.operation === 'correct_receipt',
      )
      .map((entry) => ({ entry, verified }));
    const disputes = verified ? disputedSlips(events) : [];
    return { id, line, balance, movements, disputes, check: !verified };
  }).filter(
    ({ check, movements, disputes, balance }) =>
      check || movements.length || disputes.length || (includeHolds && balance?.holds.length),
  );
}

/** A promise is a separate obligation. Never infer delivery from a zero balance alone. */
export function replacementDue(order: PurchaseOrder, debit: ReceiptEntry) {
  const due = quoteDecimal(debit.replacement_open_quantity ?? '');
  const breakdown = responseBreakdown(debit);
  if (!due || !breakdown?.agreements.length || !order.po_number) return null;
  const seen = new Set<string>();
  const sources = new Map<string, string>();
  const expected = new Set<string>();
  for (const link of debit.replacement_deliveries ?? []) {
    const source = link.po_number + '/' + link.receiver_number;
    const revision = link.allocation_revision;
    const key = revision ?? source + '/' + (link.agreement_reference ?? '');
    if (
      revision != null &&
      (!counter(revision) ||
        !counter(order.revision) ||
        BigInt(revision) > BigInt(order.revision) ||
        !counter(debit.posted_revision) ||
        BigInt(revision) <= BigInt(debit.posted_revision))
    )
      return null;
    const snapshot = JSON.stringify([
      link.order_id,
      link.posted_revision,
      link.packing_slip,
      link.received_date,
      link.accepted_quantity,
      link.allocations,
    ]);
    if (sources.has(source) && sources.get(source) !== snapshot) return null;
    sources.set(source, snapshot);
    for (const part of link.allocations ?? []) {
      if (
        part.order_id === order.order_id &&
        part.debit_number === debit.debit_number &&
        part.allocation_revision
      )
        expected.add(part.allocation_revision);
    }
    if (
      (revision != null ||
        link.agreement_reference != null ||
        link.accepted_quantity != null ||
        link.allocations?.length) &&
      (allocationBalance(link) == null ||
        !link.allocations?.some(
          (item) =>
            item.order_id === order.order_id &&
            item.po_number === order.po_number &&
            item.debit_number === debit.debit_number &&
            (item.allocation_revision ?? null) === (revision ?? null) &&
            item.reference === link.agreement_reference &&
            Big(item.stock_quantity).eq(link.stock_quantity),
        ))
    )
      return null;
    if (
      seen.has(key) ||
      link.order_id === order.order_id ||
      !link.po_number ||
      link.po_number === order.po_number ||
      !link.receiver_number ||
      link.receiver_number === debit.receiver_number ||
      link.receiver_number === debit.debit_number ||
      !link.packing_slip.trim() ||
      !link.order_id ||
      !counter(link.posted_revision) ||
      !quoteDecimal(link.stock_quantity, true)
    )
      return null;
    seen.add(key);
  }
  for (const revision of expected) if (!seen.has(revision)) return null;
  const total = breakdown.agreements.reduce((sum, agreement) => sum.plus(agreement.due), Big(0));
  return total.eq(due) ? due : null;
}
