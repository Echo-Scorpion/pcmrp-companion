import { useState, type FormEvent } from 'react';
import Big from 'big.js';
import { counter as validRevision } from '../lib/remoteProtocol';
import type {
  HeldReceipt,
  PurchaseOrder,
  ReceiptEntry,
  ReceiptReviewRecord,
} from './generated/types.gen';
import { LookupDialog } from './LookupDialog';
import type { OrderPanelProps } from './purchaseBoard';
import { displayDate, postedEventLabel, today } from './purchaseProjection';
import {
  lotAvailable,
  lotDisposition,
  lotTotal,
  movementConfidence,
  pickupEvidence,
  recordedCount,
  reviewSummary,
  stockCount,
} from './receiptReviews';

type Review = ReceiptReviewRecord['review'];
type Props = {
  view: OrderPanelProps;
  entry: ReceiptEntry;
  kind: Exclude<Review['kind'], 'labels'>;
  unit: string;
  hold?: HeldReceipt;
};
const labels = {
  inspection: 'Record inspection',
  count_review: 'Refer count',
  pickup: 'Record pickup',
  assignment: 'Assign follow-up',
};

export function ReceiptReviewAction(props: Props) {
  const [open, setOpen] = useState(false);
  const { view, entry, kind } = props;
  const { record, pending, checkPosting, resetProblem, active } = view;
  const grant = kind === 'assignment' ? view.prepare : view.receive;
  if (
    !record.supports_receipt_reviews ||
    !grant ||
    !validRevision(entry.posted_revision) ||
    !record.order.receipts.some(
      (arrival) =>
        arrival.operation === 'receive_po' &&
        arrival.receiver_number === entry.receiver_number &&
        arrival.line_id === entry.line_id &&
        arrival.packing_slip === entry.packing_slip &&
        validRevision(arrival.posted_revision) &&
        arrival.terms?.stock_unit === props.unit,
    ) ||
    record.order.pending_operation ||
    record.order.issued_document ||
    checkPosting
  )
    return null;
  const blocked = pending || view.dirty;
  function show(next: boolean) {
    if (pending) return;
    resetProblem();
    setOpen(next);
  }
  return (
    <>
      <button
        type="button"
        disabled={blocked}
        className="settings-button"
        onClick={() => show(true)}
      >
        {labels[kind]}
      </button>
      {open && active && <ReviewDialog {...props} close={() => show(false)} />}
    </>
  );
}

function ReviewDialog({ view, entry, kind, unit, hold, close }: Props & { close: () => void }) {
  const { order } = view.record;
  const [lot, setLot] = useState('');
  const [sample, setSample] = useState('');
  const [release, setRelease] = useState('0');
  const [reject, setReject] = useState('0');
  const [count, setCount] = useState('');
  const [error, setError] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const total = stockCount(count, kind !== 'count_review');
  const available = hold ? lotAvailable(hold, lot) : '0';
  const previous = hold?.lots?.find((row) => row.lot.toLowerCase() === lot.trim().toLowerCase());
  const undecided = lotDisposition(count, sample, release, reject);
  const recorded = recordedCount(order, entry);
  const outstanding = pickupEvidence(order, entry).remaining;
  const invalid =
    kind === 'inspection'
      ? !total ||
        (previous ? !Big(total).eq(available) : Big(total).gt(available)) ||
        undecided == null ||
        !authorized ||
        !lot.trim()
      : kind === 'count_review'
        ? !total || Big(total).eq(recorded)
        : kind === 'pickup'
          ? !total || !outstanding || Big(total).gt(outstanding)
          : false;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (view.pending || invalid || !entry.posted_revision) return;
    const fields = new FormData(event.currentTarget);
    const field = (name: string) => String(fields.get(name) ?? '').trim();
    if (Array.from(fields.values()).some((value) => !String(value).trim())) {
      setError('Enter the reference details without blank fields.');
      return;
    }
    const identity = {
      receiver_number: entry.receiver_number,
      posted_revision: entry.posted_revision,
    };
    let review: Review;
    if (kind === 'inspection' && total && undecided != null && authorized) {
      review = {
        ...identity,
        kind,
        lot: lot.trim(),
        plan: field('plan'),
        result: field('result'),
        authorized,
        lot_quantity: total,
        sample_quantity: stockCount(sample, true)!,
        release_quantity: stockCount(release)!,
        return_quantity: stockCount(reject)!,
        undecided_quantity: undecided,
      };
    } else if (kind === 'count_review' && total) {
      review = { ...identity, kind, counted_quantity: total, reason: field('reason') };
    } else if (kind === 'pickup' && total) {
      review = {
        ...identity,
        kind,
        stock_quantity: total,
        carrier: field('carrier'),
        reference: field('reference'),
        picked_up_on: field('pickup'),
      };
    } else if (kind === 'assignment') {
      review = { ...identity, kind, owner: field('owner'), due_date: field('due') };
    } else return;
    if (await view.edit({ action: 'review_receipt', receipt_review: review })) close();
  }

  const counter = (label: string, value: string, setValue: (value: string) => void) => (
    <label>
      {label} ({unit})
      <input
        inputMode="decimal"
        value={value}
        maxLength={19}
        required
        onChange={(e) => setValue(e.target.value)}
      />
    </label>
  );
  return (
    <LookupDialog
      active={view.active}
      title={labels[kind]}
      closeLabel="Close Receiver review"
      onClose={close}
    >
      <form
        className="po-modal po-receive-form"
        onSubmit={(e) => void save(e)}
        onChangeCapture={(e) => {
          if (!(e.target instanceof HTMLInputElement && e.target.name === 'authorized'))
            setAuthorized(false);
          setError('');
        }}
      >
        <div className="po-entry-fields">
          <strong>
            PO {order.po_number} · Receiver {entry.receiver_number} · Slip {entry.packing_slip}
            {entry.debit_number && ' · Debit ' + entry.debit_number}
          </strong>
          {kind === 'inspection' && hold && (
            <>
              <p>
                {hold.quantity} {unit} on Hold. Enter one lot at a time. Review an existing lot by
                entering its name.
              </p>
              {hold.lots?.map((row) => (
                <small key={row.revision}>
                  {row.lot} · {lotTotal(row).toFixed()} {unit} left
                </small>
              ))}
              <div className="po-pair">
                <label>
                  Lot
                  <input
                    value={lot}
                    onChange={(e) => setLot(e.target.value)}
                    maxLength={256}
                    required
                  />
                </label>
                <label>
                  Approved plan / revision
                  <input name="plan" maxLength={256} required />
                </label>
                {counter('Lot quantity', count, setCount)}
                {counter('Sample inspected', sample, setSample)}
              </div>
              <small>
                {previous ? 'Review all remaining units in this lot' : 'Unassigned on Hold'} ·{' '}
                {available} {unit}
              </small>
              <label>
                Inspection result
                <input name="result" required maxLength={256} />
              </label>
              <div className="po-pair">
                {counter('Approved for release', release, setRelease)}
                {counter('Rejected', reject, setReject)}
              </div>
              <p role="status">
                {undecided == null
                  ? 'Check the lot, sample and decision quantities.'
                  : undecided +
                    ' ' +
                    unit +
                    ' undecided. All units stay on Hold until a separate release or return.'}
              </p>
              <label className="po-check">
                <input
                  type="checkbox"
                  name="authorized"
                  required
                  checked={authorized}
                  onChange={(e) => setAuthorized(e.target.checked)}
                />
                I checked the approved plan and authorization for these quantities.
              </label>
            </>
          )}
          {kind === 'count_review' && (
            <>
              <p>
                Originally received {entry.stock_quantity} {unit}. The count after corrections is{' '}
                {recorded} {unit}.
              </p>
              <MovementList order={order} entry={entry} />
              {counter('Actual quantity that arrived', count, setCount)}
              {total && (
                <p role="status">
                  Proposed change · {Big(total).minus(recorded).toFixed()} {unit}
                </p>
              )}
              <label>
                Why is correction blocked? Include movement or billing evidence.
                <input name="reason" required maxLength={256} />
              </label>
              <p>
                Saving includes known movements of this part on other POs. Review them under
                Receiver reviews with the receiving lead. Check pc/MRP before any correction. No
                return or debit.
              </p>
            </>
          )}
          {kind === 'pickup' && (
            <>
              <p>
                Shipping must check the carrier receipt. {outstanding} {unit} still need pickup
                proof.
              </p>
              <div className="po-pair">
                <label>
                  Carrier
                  <input name="carrier" required maxLength={256} />
                </label>
                <label>
                  Carrier receipt / tracking
                  <input name="reference" required maxLength={256} />
                </label>
                <label>
                  Pickup date
                  <input
                    name="pickup"
                    type="date"
                    required
                    min={entry.received_date}
                    max={today()}
                  />
                </label>
                {counter('Picked up', count, setCount)}
              </div>
              <p>This records evidence only. It does not arrange shipping or confirm a credit.</p>
            </>
          )}
          {kind === 'assignment' && (
            <>
              <p>Track the supplier reply here. Earlier assignments remain in Receiver reviews.</p>
              <div className="po-pair">
                <label>
                  Follow-up owner
                  <input name="owner" required maxLength={256} />
                </label>
                <label>
                  Follow-up due
                  <input name="due" type="date" required />
                </label>
              </div>
            </>
          )}
          {(error || view.problem) && <p role="alert">{error || view.problem}</p>}
        </div>
        <div className="po-actions">
          <small className="po-destination">Companion record only · No stock change</small>
          <button type="button" disabled={view.pending} onClick={close}>
            Cancel
          </button>
          <button type="submit" className="workspace-primary" disabled={view.pending || !!invalid}>
            {labels[kind]}
          </button>
        </div>
      </form>
    </LookupDialog>
  );
}

function MovementList({
  order,
  entry,
  revisions,
}: {
  order: PurchaseOrder;
  entry: ReceiptEntry;
  revisions?: string[];
}) {
  return order.receipts
    .filter(
      (item) =>
        item.line_id === entry.line_id &&
        validRevision(item.posted_revision) &&
        validRevision(entry.posted_revision) &&
        (revisions
          ? revisions.includes(item.posted_revision)
          : BigInt(item.posted_revision) > BigInt(entry.posted_revision)),
    )
    .map((item) => (
      <small key={item.posted_revision}>
        Rev {item.posted_revision} · {postedEventLabel(item.operation)} · Receiver{' '}
        {item.receiver_number} · {item.stock_quantity} {entry.terms?.stock_unit} · {item.area}
        {item.transfer_number && ' · ' + item.transfer_number}
        {item.debit_number && ' · Debit ' + item.debit_number}
      </small>
    ));
}

export function OtherOrderMovements({ record }: { record: ReceiptReviewRecord }) {
  if (record.review.kind !== 'count_review') return null;
  return record.other_orders?.movements.map((item) => (
    <div key={item.order_id + '-' + item.posted_revision}>
      <small className={item.confidence === 'later_posting' ? undefined : 'po-caution'}>
        PO {item.po_number} · Receiver {item.receiver_number} · Rev {item.posted_revision}
        {item.debit_number && ' · Debit ' + item.debit_number}
        {' · '}
        {postedEventLabel(item.operation)} · {item.stock_quantity} {item.stock_unit}
        {' · '}
        {item.area} · {displayDate(item.received_date)} · {movementConfidence(item)}
      </small>
    </div>
  ));
}

export function ReceiptReviewLog({ order }: { order: PurchaseOrder }) {
  if (!order.receipt_reviews?.length) return null;
  return (
    <details className="po-details">
      <summary>Receiver reviews · {order.receipt_reviews.length}</summary>
      {[...order.receipt_reviews].reverse().map((record) => {
        const { review, revision, actor, recorded_at } = record;
        const original = order.receipts.find(
          (item) =>
            item.posted_revision === review.posted_revision &&
            item.receiver_number === review.receiver_number,
        );
        const unit = order.document.lines.find(
          (line) => line.line_id === original?.line_id,
        )?.stock_unit;
        return (
          <div className="po-row" key={revision}>
            <div>
              <strong>
                Rev {revision} · Receiver {review.receiver_number} · Slip {original?.packing_slip}
                {original?.debit_number && ' · Debit ' + original.debit_number}
              </strong>
              <small>{reviewSummary(record, unit ?? '')}</small>
              {review.kind === 'labels' && (
                <small>
                  B{order.order_id}-{revision}-1
                  {review.boxes.length > 1 &&
                    ' through B' + order.order_id + '-' + revision + '-' + review.boxes.length}
                </small>
              )}
              {original && review.kind === 'count_review' && (
                <>
                  <MovementList
                    order={order}
                    entry={original}
                    revisions={record.related_revisions ?? []}
                  />
                  <OtherOrderMovements record={record} />
                </>
              )}
            </div>
            <small>
              {actor} · {displayDate(recorded_at)}
            </small>
          </div>
        );
      })}
    </details>
  );
}
