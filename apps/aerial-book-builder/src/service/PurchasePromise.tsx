import { useState } from 'react';
import { Check, Truck } from 'lucide-react';
import type { PurchaseOrder, SupplierConfirmation } from './generated/types.gen';
import { LookupDialog } from './LookupDialog';
import type { OrderPanelProps } from './purchaseBoard';
import { displayDate, today } from './purchaseProjection';
import { draftPromises, initialSplits, maxPromiseDates } from './purchasePromises';
import { SplitPromiseEditor } from './SplitPromiseEditor';
import { SplitPromiseSummary } from './SplitPromiseSummary';
import { PurchaseImpact, ScheduleDecision } from './PurchaseImpact';
import './purchasePromises.css';

function source(confirmation?: SupplierConfirmation | null) {
  return Object.fromEntries(
    (confirmation?.lines ?? []).map((row) => [row.line_id, row.promised_date]),
  );
}

function PromiseForm({ view, close }: { view: OrderPanelProps; close: () => void }) {
  const {
    active,
    pending,
    edit,
    problem,
    record: { order },
  } = view;
  const previous = order.confirmation;
  const [opened] = useState({ id: order.order_id, revision: order.revision });
  const stale = opened.id !== order.order_id || opened.revision !== order.revision;
  const allowSplit = view.record.supports_split_promises === true;
  const single = order.document.lines.length === 1 && !previous?.lines?.length;
  const [expanded, setExpanded] = useState(
    !!previous?.lines?.length || !!previous?.split_promises?.length,
  );
  const [reference, setReference] = useState(previous?.reference ?? '');
  const [acknowledged, setAcknowledged] = useState(previous?.acknowledged_on ?? today());
  const [date, setDate] = useState(previous?.promised_date ?? '');
  const [tracking, setTracking] = useState(previous?.tracking ?? '');
  const [dates, setDates] = useState(() => source(previous));
  const [splits, setSplits] = useState(() => initialSplits(order));
  const draft = draftPromises(order, dates, splits, acknowledged);
  const { lines, split_promises } = draft;
  // An initial date can seed the first delivery. It is not a second,
  // order-wide promise for the same single line. Keep any recorded default
  // visible when editing a confirmation supplied by another client.
  const splitOnly =
    single && draft.count > 0 && !(previous?.split_promises?.length && previous.promised_date);
  const overall = splitOnly ? '' : date;
  const changed =
    !previous ||
    reference.trim() !== previous.reference ||
    acknowledged !== previous.acknowledged_on ||
    overall !== (previous.promised_date ?? '') ||
    tracking.trim() !== (previous.tracking ?? '') ||
    draft.changed;
  const invalidDates = !!(
    acknowledged &&
    (acknowledged > today() ||
      (overall && overall < acknowledged) ||
      lines.some((row) => row.promised_date < acknowledged))
  );
  const valid =
    !!reference.trim() &&
    !!acknowledged &&
    !invalidDates &&
    draft.valid &&
    (changed || draft.reconfirm) &&
    !pending &&
    !stale;
  const trackingField = (
    <label>
      Shipment or tracking reference
      <input
        value={tracking}
        maxLength={256}
        placeholder="Optional"
        onChange={(event) => setTracking(event.target.value)}
      />
    </label>
  );
  const editors = draft.items.map((item) => {
    const id = item.line.line_id;
    return (
      <SplitPromiseEditor
        key={id}
        item={item}
        single={single}
        allowSplit={allowSplit}
        acknowledged={acknowledged}
        defaultDate={date}
        count={draft.count}
        setDate={(value) => setDates({ ...dates, [id]: value })}
        setRows={(rows) => setSplits({ ...splits, [id]: rows })}
      />
    );
  });
  return (
    <LookupDialog
      active={active}
      title={'Supplier confirmation · PO ' + order.po_number}
      closeLabel="Close confirmation"
      onClose={close}
    >
      <form
        className={'po-modal po-confirm-form' + (allowSplit ? ' po-wide' : '')}
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          void edit({
            action: 'acknowledge',
            confirmation: {
              reference: reference.trim(),
              acknowledged_on: acknowledged,
              promised_date: overall || null,
              tracking: tracking.trim(),
              lines,
              ...(split_promises && { split_promises }),
            },
          }).then((done) => {
            if (done) close();
          });
        }}
      >
        <p>
          <strong>{order.document.supplier_name}</strong>
          {order.document.lines.length === 1
            ? ' · Requested ' + displayDate(draft.items[0].timing.requested)
            : ' · Order default ' + displayDate(order.document.delivery_date)}
        </p>
        <fieldset disabled={pending || stale}>
          <label>
            Supplier confirmation reference
            <input
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              required
              maxLength={256}
              placeholder="Confirmation number or email reference"
            />
          </label>
          <div className="po-confirm-dates">
            <label>
              Acknowledged on
              <input
                type="date"
                required
                value={acknowledged}
                max={today()}
                onChange={(event) => setAcknowledged(event.target.value)}
              />
            </label>
            {splitOnly ? (
              trackingField
            ) : (
              <label>
                Promised delivery
                <input
                  type="date"
                  value={date}
                  min={acknowledged}
                  onChange={(event) => setDate(event.target.value)}
                />
              </label>
            )}
          </div>
          {!!draft.count && !splitOnly && (
            <small>Promised delivery applies only to parts without their own date or split.</small>
          )}
          {single ? (
            editors
          ) : (
            <details
              className="po-details"
              open={expanded}
              onToggle={(e) => setExpanded(e.currentTarget.open)}
            >
              <summary>Different dates by part{allowSplit && ' or split deliveries'}</summary>
              <p>Leave a date blank to use the order’s promised delivery.</p>
              {editors}
            </details>
          )}
          {draft.count >= maxPromiseDates - 1 && (
            <small>A confirmation can include up to {maxPromiseDates} split deliveries.</small>
          )}
          {!splitOnly && trackingField}
        </fieldset>
        {stale && (
          <p role="alert">
            This order changed. Close this form and review the latest quantities before updating.
          </p>
        )}
        {!single && !expanded && !draft.valid && (
          <p role="alert">Review the dates and quantities under Different dates by part.</p>
        )}
        {invalidDates && (
          <p role="alert">
            Choose today or earlier for acknowledgment. A delivery cannot precede the
            acknowledgment.
          </p>
        )}
        <small>
          Companion keeps the supplier’s promise with this issue.{' '}
          {view.record.supports_planning_review &&
            'Review delivery impact separately to change Planning dates. '}
          To change requested dates in pc/MRP, revise the order.
        </small>
        {problem && <p role="alert">{problem}</p>}
        <div className="po-actions">
          <button className="settings-button" type="button" disabled={pending} onClick={close}>
            Cancel
          </button>
          <button className="workspace-primary" type="submit" disabled={!valid}>
            <Check size={15} />
            {draft.reconfirm ? 'Confirm remaining dates' : 'Save confirmation'}
          </button>
        </div>
      </form>
    </LookupDialog>
  );
}

export function PromiseSummary({ order }: { order: PurchaseOrder }) {
  const promise = order.confirmation;
  if (!promise) return null;
  const split = !!promise.split_promises?.length;
  return (
    <div className="po-promise-summary">
      <strong>{promise.reference}</strong>
      <small>
        Confirmed {displayDate(promise.acknowledged_on)}
        {promise.promised_date
          ? (split ? ' · Default ' : ' · Promised ') + displayDate(promise.promised_date)
          : !split && ' · No overall date'}
        {!!promise.lines?.length &&
          ' · ' +
            promise.lines.length +
            (promise.lines.length === 1 ? ' part date' : ' part dates')}
        {promise.tracking && ' · Tracking ' + promise.tracking}
      </small>
      {split && <SplitPromiseSummary order={order} />}
      <ScheduleDecision order={order} />
      {order.proposal_revision &&
        !order.accepted_schedule &&
        ['open', 'partial'].includes(order.status) && (
          <small>Proposed dates · Planning uses imported dates</small>
        )}
    </div>
  );
}

export function PurchasePromise(view: OrderPanelProps) {
  const {
    record: { order },
    resetProblem,
    pending,
  } = view;
  const [open, setOpen] = useState(false);
  if (
    order.issued_document &&
    (order.confirmation?.split_promises?.length || order.accepted_schedule)
  ) {
    return (
      <div className="po-promise">
        <strong>Current issued order</strong>
        <PromiseSummary order={order} />
      </div>
    );
  }
  if (!order.po_number || !['open', 'partial'].includes(order.status)) return null;
  const readOnly =
    !!order.confirmation?.split_promises?.length && view.record.supports_split_promises !== true;
  function close() {
    if (!pending) {
      setOpen(false);
      resetProblem();
    }
  }
  return (
    <div className="po-row po-promise">
      <Truck size={17} aria-hidden="true" />
      {order.confirmation ? (
        <PromiseSummary order={order} />
      ) : (
        <strong>No supplier confirmation yet</strong>
      )}
      {view.prepare && readOnly && (
        <small>Updating split deliveries requires a compatible service.</small>
      )}
      {view.prepare && !readOnly && (
        <button
          type="button"
          className="settings-button"
          disabled={pending}
          onClick={() => {
            resetProblem();
            setOpen(true);
          }}
        >
          {order.confirmation ? 'Update confirmation' : 'Record supplier confirmation'}
        </button>
      )}
      {view.prepare && !readOnly && open && <PromiseForm view={view} close={close} />}
      <PurchaseImpact view={view} kind="delivery" />
    </div>
  );
}
