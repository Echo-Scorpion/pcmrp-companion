import Big from 'big.js';
import { counter } from '../lib/remoteProtocol';
import type {
  HeldReceipt,
  LotBalance,
  OtherPurchaseMovement,
  PurchaseOrder,
  ReceiptEntry,
  ReceiptReviewRecord,
  ReturnPickup,
} from './generated/types.gen';
import { quoteDecimal } from './supplierQuoteSeed';

export function stockCount(value: string, positive = false) {
  const text = quoteDecimal(value, positive);
  return text && Big(text).times(1000).mod(1).eq(0) ? text : null;
}

export function lotTotal(lot: LotBalance) {
  return Big(lot.release_quantity).plus(lot.return_quantity).plus(lot.undecided_quantity);
}

export function lotAvailable(hold: HeldReceipt, lot: string) {
  const current = hold.lots?.find((row) => row.lot.toLowerCase() === lot.trim().toLowerCase());
  if (current) return lotTotal(current).toFixed();
  return (hold.lots ?? [])
    .reduce((free, row) => free.minus(lotTotal(row)), Big(hold.quantity))
    .toFixed();
}

export function lotDisposition(quantity: string, sample: string, release: string, reject: string) {
  const count = stockCount(quantity, true);
  const inspected = stockCount(sample, true);
  const accepted = stockCount(release);
  const rejected = stockCount(reject);
  if (!count || !inspected || !accepted || !rejected || Big(inspected).gt(count)) return null;
  const undecided = Big(count).minus(accepted).minus(rejected);
  return undecided.lt(0) ? null : undecided.toFixed();
}

export function recordedCount(order: PurchaseOrder, arrival: ReceiptEntry) {
  return order.receipts
    .reduce(
      (total, entry) =>
        entry.operation === 'correct_receipt' &&
        entry.receiver_number === arrival.receiver_number &&
        entry.line_id === arrival.line_id
          ? total.minus(entry.stock_quantity)
          : total,
      Big(arrival.stock_quantity),
    )
    .toFixed();
}

export function reviewsOf(order: PurchaseOrder, entry: ReceiptEntry) {
  return (order.receipt_reviews ?? []).filter(
    ({ review }) =>
      review.receiver_number === entry.receiver_number &&
      review.posted_revision === entry.posted_revision,
  );
}

export function pickupEvidence(order: PurchaseOrder, debit: ReceiptEntry) {
  const pickups: ReturnPickup[] = [];
  const seen = new Set<string>();
  let remaining = Big(debit.stock_quantity);
  for (const { review, revision } of reviewsOf(order, debit)) {
    if (review.kind !== 'pickup') continue;
    const key = review.reference.trim().toLowerCase();
    if (
      !counter(revision) ||
      !counter(debit.posted_revision) ||
      !counter(order.revision) ||
      BigInt(revision) <= BigInt(debit.posted_revision) ||
      BigInt(revision) > BigInt(order.revision) ||
      !key ||
      seen.has(key) ||
      !review.carrier.trim() ||
      review.picked_up_on < debit.received_date ||
      !stockCount(review.stock_quantity, true) ||
      remaining.lt(review.stock_quantity)
    )
      return { pickups: [], remaining: null };
    pickups.push(review);
    remaining = remaining.minus(review.stock_quantity);
    seen.add(key);
  }
  return { pickups, remaining: remaining.toFixed() };
}

export function movementConfidence(item: OtherPurchaseMovement) {
  if (item.confidence === 'later_posting') return 'Later Companion posting';
  if (item.confidence === 'check_unit') return 'Check stock unit';
  return 'Check sequence';
}

function otherOrderScope(record: ReceiptReviewRecord) {
  const history = record.other_orders;
  if (!history) return 'Other PO history unavailable';
  if (history.limited) return 'Other PO history incomplete';
  return history.movements.length
    ? 'Other PO movements in Companion · ' + history.movements.length
    : 'No matching Companion movements on other POs';
}

export function reviewSummary(record: ReceiptReviewRecord, unit: string) {
  const { review, recorded_quantity: prior } = record;
  switch (review.kind) {
    case 'labels':
      return (
        'Box label set · ' +
        review.boxes.length +
        ' boxes · ' +
        (review.recounted ? 'Recount recorded' : 'Original count') +
        ' · Printing unconfirmed'
      );
    case 'inspection':
      return [
        'Lot ' + review.lot + ' · ' + review.plan,
        'Sample ' + review.sample_quantity + ' of ' + review.lot_quantity + ' ' + unit,
        review.result,
        'Release ' +
          review.release_quantity +
          ' · Return ' +
          review.return_quantity +
          ' · Undecided ' +
          review.undecided_quantity +
          ' ' +
          unit,
      ].join(' · ');
    case 'count_review':
      return (
        'Count review · ' +
        (prior ?? '?') +
        ' recorded · ' +
        review.counted_quantity +
        ' ' +
        unit +
        ' counted · ' +
        review.reason +
        ' · No stock change · ' +
        otherOrderScope(record) +
        '. Check use and billing in pc/MRP.'
      );
    case 'pickup':
      return (
        'Pickup · ' +
        review.stock_quantity +
        ' ' +
        unit +
        ' · ' +
        review.carrier +
        ' · ' +
        review.reference +
        ' · ' +
        review.picked_up_on
      );
    case 'assignment':
      return 'Supplier follow-up · ' + review.owner + ' · Due ' + review.due_date;
  }
}
