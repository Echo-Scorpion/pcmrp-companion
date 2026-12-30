import Big from 'big.js';
import type { PurchaseOrder } from './generated/types.gen';
import { receiverPacket, type ReceiverPacket } from './receiverEvidence';
import { quoteDecimal } from './supplierQuoteSeed';

export type Destination = { area: 'Stores' | 'Hold'; quantity: string };
export type ReceiverBox = Destination & { position: number; total: number; reference?: string };
export type LabelSource = ReturnType<typeof receiverLabelSource>;

type BoxPlan = { boxes: ReceiverBox[]; problem: string | null; remaining?: string };

export function planBoxes(destination: Destination, values: readonly string[]): BoxPlan {
  const boxes: ReceiverBox[] = [];
  let sum = Big(0);
  for (const value of values) {
    const quantity = quoteDecimal(value, true);
    if (!quantity || !Big(quantity).times(1000).mod(1).eq(0))
      return {
        boxes: [],
        problem: 'Enter a positive quantity with up to three decimal places for every box.',
      };
    sum = sum.plus(quantity);
    boxes.push({
      area: destination.area,
      quantity: Big(quantity).toFixed(),
      position: boxes.length + 1,
      total: values.length,
    });
  }
  const difference = Big(destination.quantity).minus(sum);
  if (!difference.eq(0))
    return {
      boxes: [],
      problem:
        'Box quantities total ' +
        sum.toFixed() +
        '. They must add up to ' +
        destination.quantity +
        '.',
      remaining: difference.gt(0) ? difference.toFixed() : undefined,
    };
  return { boxes, problem: null };
}

function requireEvidence(condition: unknown): asserts condition {
  if (!condition)
    throw new Error(
      'The Receiver and its posted movements do not reconcile. Refresh and check the receipt history.',
    );
}

function amount(text: string, positive = false) {
  const value = quoteDecimal(text, positive);
  requireEvidence(value);
  const quantity = Big(value);
  requireEvidence(quantity.times(1000).mod(1).eq(0));
  return quantity;
}

function revision(value?: string | null) {
  requireEvidence(value && /^[1-9][0-9]*$/u.test(value));
  return BigInt(value);
}

export function labelAvailability(order: PurchaseOrder, number: string) {
  if (!number.trim()) return 'Select one Receiver to prepare box labels.';
  if (
    !order.po_number?.trim() ||
    order.pending_operation ||
    !['open', 'partial', 'received'].includes(order.status)
  )
    return 'Labels require a confirmed receipt on an issued, uncancelled PO.';
  return null;
}

function checkLine(order: PurchaseOrder, { line, balance }: ReceiverPacket['lines'][number]) {
  // A line can have many Receivers. Reconcile all movements against the line,
  // but never use those totals as the quantity on a particular Receiver.
  let usable = Big(0);
  let rejected = Big(0);
  for (const event of order.receipts) {
    if (event.line_id !== line.line_id) continue;
    if (event.area === 'Stores') usable = usable.plus(amount(event.stock_quantity, true));
    if (event.area === 'Return') rejected = rejected.plus(amount(event.stock_quantity, true));
  }
  const held = balance.holds.reduce((sum, h) => sum.plus(amount(h.quantity, true)), Big(0));
  requireEvidence(
    usable.eq(amount(balance.usable_quantity)) &&
      held.eq(amount(balance.held_quantity)) &&
      rejected.eq(amount(balance.rejected_quantity)) &&
      usable
        .plus(held)
        .plus(rejected)
        .plus(amount(balance.open_quantity))
        .eq(amount(line.stock_quantity)),
  );
}

export function receiverLabelSource(order: PurchaseOrder, number: string) {
  const unavailable = labelAvailability(order, number);
  if (unavailable) throw new Error(unavailable);
  const packet = receiverPacket(order, number);
  requireEvidence(packet.receivers.length === 1);
  const { entry, part, unit, history } = packet.receivers[0];
  requireEvidence(
    order.order_id.trim() &&
      entry.terms &&
      part.trim() &&
      unit.trim() &&
      entry.line_id &&
      entry.packing_slip.trim() &&
      entry.received_date,
  );
  requireEvidence(entry.area === 'Stores' || entry.area === 'Hold');
  const latest = revision(order.revision);
  const issued = revision(order.issued_revision);
  const original = revision(entry.terms.issued_revision);
  let posted = revision(entry.posted_revision);
  requireEvidence(original <= issued && issued <= latest && original < posted && posted <= latest);
  const received = amount(entry.stock_quantity, true);
  let stores = entry.area === 'Stores' ? received : Big(0);
  let hold = entry.area === 'Hold' ? received : Big(0);
  for (const { entry: event } of history.slice(1)) {
    const next = revision(event.posted_revision);
    requireEvidence(posted < next && next <= latest && event.received_date >= entry.received_date);
    posted = next;
    const count = amount(event.stock_quantity, true);
    hold = hold.minus(count);
    requireEvidence(hold.gte(0));
    if (event.operation === 'accept_receipt' && event.area === 'Stores')
      stores = stores.plus(count);
    else
      requireEvidence(
        (event.operation === 'reject_receipt' && event.area === 'Return') ||
          (event.operation === 'correct_receipt' && event.area === 'Hold'),
      );
  }
  checkLine(order, packet.lines[0]);
  const { balance } = packet.lines[0];
  const holds = balance.holds.filter((h) => h.receiver_number === number);
  requireEvidence(holds.length === (hold.gt(0) ? 1 : 0));
  if (holds.length)
    requireEvidence(
      holds[0].packing_slip === entry.packing_slip &&
        holds[0].received_date === entry.received_date &&
        hold.eq(amount(holds[0].quantity)),
    );
  const destinations: Destination[] = [];
  if (stores.gt(0)) destinations.push({ area: 'Stores', quantity: stores.toFixed() });
  if (hold.gt(0)) destinations.push({ area: 'Hold', quantity: hold.toFixed() });
  if (!destinations.length) throw new Error('No quantity remains to label on this Receiver.');
  return {
    orderId: order.order_id,
    revision: order.revision,
    issuedRevision: order.issued_revision,
    status: order.status,
    lineId: entry.line_id,
    postedRevision: entry.posted_revision,
    lastMovement: posted.toString(),
    po: order.po_number,
    receiver: entry.receiver_number,
    part,
    unit,
    slip: entry.packing_slip,
    received: entry.received_date,
    destinations,
  };
}

export function confirmLabels(preview: LabelSource, current: PurchaseOrder) {
  const verified = receiverLabelSource(current, preview.receiver);
  // Compare the fixed projection, including identities, dispositions and units.
  if (JSON.stringify(verified) !== JSON.stringify(preview))
    throw new Error('The PO or receipt changed. Refresh the order and review the boxes again.');
}
