import type { PurchaseOrder, ReceiptLabelSet, ReceiptReviewRecord } from './generated/types.gen';
import { counter } from '../lib/remoteProtocol';
import { planBoxes, receiverLabelSource, type ReceiverBox } from './receiverLabels';

type SetRecord = ReceiptReviewRecord & { review: ReceiptLabelSet };

function isLabelSet(item: ReceiptReviewRecord): item is SetRecord {
  return item.review.kind === 'labels';
}

export function recountNeeded(order: PurchaseOrder, receiver: string) {
  return (
    order.receipts.some(
      (entry) => entry.receiver_number === receiver && entry.operation !== 'receive_po',
    ) ||
    !!order.receipt_reviews?.some(
      ({ review }) =>
        review.receiver_number === receiver &&
        ['labels', 'inspection', 'count_review'].includes(review.kind),
    )
  );
}

function boxesFor(order: PurchaseOrder, record: SetRecord): ReceiverBox[] {
  const positions = { Stores: 0, Hold: 0 };
  const counts = { Stores: 0, Hold: 0 };
  for (const box of record.review.boxes) counts[box.area]++;
  return record.review.boxes.map((box, index) => ({
    ...box,
    position: ++positions[box.area],
    total: counts[box.area],
    reference: 'B' + order.order_id + '-' + record.revision + '-' + (index + 1),
  }));
}

// Only the latest set for this Receiver can be reprinted. An unrelated
// supplier reply cannot make a label obsolete or clear a change to the lot.
export function labelSet(order: PurchaseOrder, receiver: string) {
  const history = (order.receipt_reviews ?? []).filter(
    ({ review }) => review.receiver_number === receiver,
  );
  const record = history.filter(isLabelSet).at(-1);
  if (
    !record ||
    !counter(record.revision) ||
    !counter(order.revision) ||
    BigInt(record.revision) > BigInt(order.revision) ||
    history.some(
      ({ revision, review }) =>
        !counter(revision) ||
        (['inspection', 'count_review'].includes(review.kind) &&
          BigInt(revision) > BigInt(record.revision)),
    )
  )
    return;
  try {
    const source = receiverLabelSource(order, receiver);
    if (
      record.review.posted_revision !== source.postedRevision ||
      BigInt(source.lastMovement) >= BigInt(record.revision)
    )
      return;
    const boxes = boxesFor(order, record);
    if (!boxes.length) return;
    for (const area of new Set(boxes.map((box) => box.area))) {
      const destination = source.destinations.find((row) => row.area === area);
      const values = boxes.filter((box) => box.area === area).map((box) => box.quantity);
      if (!destination || planBoxes(destination, values).problem) return;
    }
    return { revision: record.revision, boxes };
  } catch {
    // Missing movement or balance evidence cannot support a reprint.
    return;
  }
}

export function labelLookup(order: PurchaseOrder, code: string) {
  const reference = code.trim().toUpperCase();
  const match = /^B([1-9]\d*)-([1-9]\d*)-([1-9]\d{0,2})$/u.exec(reference);
  const record = order.receipt_reviews?.find((item) => item.revision === match?.[2]);
  if (!match || match[1] !== order.order_id || !record || !isLabelSet(record))
    throw new Error('Check the PO and the full box reference on the label.');
  const receiver = record.review.receiver_number;
  const original = order.receipts.find(
    (entry) =>
      entry.operation === 'receive_po' &&
      entry.receiver_number === receiver &&
      entry.posted_revision === record.review.posted_revision,
  );
  const box = boxesFor(order, record).find((item) => item.reference === reference);
  if (
    !box ||
    !original?.terms ||
    !counter(original.posted_revision) ||
    BigInt(original.posted_revision) >= BigInt(record.revision)
  )
    throw new Error(
      'The original Receiver and label do not match. Ask Receiving to check the box.',
    );
  const current = labelSet(order, receiver)?.revision === record.revision;
  return {
    ...box,
    current,
    receiver,
    part: original.terms.part_number,
    unit: original.terms.stock_unit,
    slip: original.packing_slip,
    revision: record.revision,
  };
}
