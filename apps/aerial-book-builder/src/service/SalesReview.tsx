import { useSessionWork } from './sessionWork';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import Big from 'big.js';
import { LookupDialog } from './LookupDialog';
import type { SalesAmounts, SalesChange, SalesReceipt } from './generated/types.gen';
import { salesChange, SalesFailure, type SalesSession } from './salesClient';
import {
  actionText,
  estimate,
  positive,
  problem,
  salesReviewState,
  today,
  type SalesIntent,
} from './salesState';

const explanation: Record<SalesChange['action'], string> = {
  save: 'Save this unposted revision. It creates no demand. A supervisor can review and confirm it later.',
  duplicate:
    'Only the new draft can be edited. It starts with a new identity, no customer PO, serials, releases or fulfillments. Use a distinct customer PO before confirmation.',
  confirm:
    'Confirm this is a separate customer commitment. Only dated lines and blanket releases enter Companion planning. An aerial classified as Part stays on backlog.',
  hold: 'Remove the open quantities from Companion planning until a supervisor releases this hold.',
  resume: 'Recheck current parts and native orders, then restore eligible remaining quantities.',
  amend:
    'Replace the current terms and schedule with the reviewed revision. Existing fulfillment remains recorded. A held order stays on hold.',
  fulfill:
    'Record a quantity already fulfilled. This reduces Companion demand only. No shipment, invoice or inventory transaction is created.',
  cancel: 'Cancel all remaining quantities and keep the recorded history. Cancellation is final.',
};

export function SalesTotals({
  totals,
  currency,
}: {
  totals: SalesAmounts | null;
  currency: string | null;
}) {
  if (!totals || !currency)
    return (
      <p className="sales-caution">
        Estimate unavailable until currency, prices and tax rates are entered.
      </p>
    );
  return (
    <dl className="sales-totals">
      <div>
        <dt>Subtotal</dt>
        <dd>{totals.gross}</dd>
      </div>
      <div>
        <dt>Discount</dt>
        <dd>{totals.discount}</dd>
      </div>
      <div>
        <dt>Net</dt>
        <dd>{totals.net}</dd>
      </div>
      <div>
        <dt>Tax</dt>
        <dd>{totals.tax}</dd>
      </div>
      <div>
        <dt>Unposted estimate</dt>
        <dd>
          {currency} {totals.total}
        </dd>
      </div>
    </dl>
  );
}

export function SalesReview({
  active,
  seller,
  intent,
  close,
  saved,
}: {
  active: boolean;
  seller: SalesSession;
  intent: SalesIntent;
  close: () => void;
  saved: (receipt: SalesReceipt) => void;
}) {
  const { action, target, template, document: doc, order } = intent;
  const [reason, setReason] = useState('');
  const [quantity, setQuantity] = useState('');
  const [initialDay] = useState(today);
  const [date, setDate] = useState(initialDay);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState<SalesChange>();
  const confirm = useSessionWork(
    'sales',
    salesReviewState(intent, busy || !!retry, reason, quantity, date !== initialDay),
  );
  const task = useRef<AbortController | null>(null);
  const supervised = action !== 'save' && action !== 'duplicate';
  useEffect(() => () => task.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (task.current || !active || (supervised && !seller.supervisor)) return;
    if (!retry && target && (!positive(quantity) || Big(quantity).gt(target.remaining))) {
      setMessage('Enter a positive quantity up to ' + target.remaining + ' ' + target.unit + '.');
      return;
    }
    const request: SalesChange = retry ?? {
      expected_context: seller.context,
      expected_generation: intent.generation,
      order_id: order?.order_id ?? null,
      expected_revision: order?.revision ?? null,
      action,
      reason: reason.trim(),
      document: doc,
      template,
      fulfillment: target ? { line_id: target.lineId, quantity, fulfilled_on: date } : undefined,
    };
    const ctl = new AbortController();
    task.current = ctl;
    setBusy(true);
    setMessage('');
    try {
      const receipt = await salesChange(seller, request, ctl.signal);
      if (!ctl.signal.aborted) {
        confirm?.('sales');
        saved(receipt);
      }
    } catch (error) {
      if (!ctl.signal.aborted) {
        setMessage(problem(error));
        setRetry(error instanceof SalesFailure && error.uncertain ? request : undefined);
      }
    } finally {
      task.current = null;
      if (!ctl.signal.aborted) setBusy(false);
    }
  }

  return (
    <LookupDialog
      title={actionText[action]}
      active={active}
      closeLabel="Return to order"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form className="sales-modal" onSubmit={submit}>
        {order && (
          <strong>
            {order.order_number} · Rev {order.revision} · {order.customer || 'Customer needed'}
            {order.customer_po && ' · Customer PO ' + order.customer_po}
          </strong>
        )}
        {template && (
          <strong>
            {template.source === 'pcmrp' ? 'pc/MRP' : 'Companion'} {template.order_number}
            {template.selected?.length
              ? ' · ' + template.selected.length + ' selected'
              : ' · All lines'}
          </strong>
        )}
        <p>{explanation[action]}</p>
        {doc && (
          <>
            <p>
              {doc.customer || 'Customer needed'} · {doc.customer_po || 'No customer PO'} ·{' '}
              {doc.lines.length} {doc.lines.length === 1 ? 'line' : 'lines'}
            </p>
            <SalesTotals totals={estimate(doc)} currency={doc.currency} />
          </>
        )}
        <fieldset className="sales-fields" disabled={busy || !!retry}>
          {target && (
            <>
              <p className="sales-wide">
                <strong>
                  {target.label} · {target.part}
                </strong>{' '}
                · {target.remaining} {target.unit} remaining · Required{' '}
                {target.required ?? 'unknown'}
              </p>
              <label>
                Quantity fulfilled now
                <input
                  required
                  inputMode="decimal"
                  maxLength={19}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </label>
              <label>
                Fulfilled on
                <input
                  type="date"
                  required
                  max={today()}
                  min={order?.ordered_on}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
            </>
          )}
          {supervised && (
            <label className="sales-wide">
              Reason for change
              <textarea
                rows={3}
                required
                maxLength={1024}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
        </fieldset>
        {message && (
          <p role="alert" className="sales-warning">
            {message}
          </p>
        )}
        <div className="sales-actions">
          <button type="button" className="settings-button" disabled={busy} onClick={close}>
            {retry ? 'Close and check orders' : 'Go back'}
          </button>
          <button
            type="submit"
            className="workspace-primary"
            disabled={busy || (supervised && (!seller.supervisor || !reason.trim()))}
          >
            {busy ? 'Checking…' : retry ? 'Retry same request' : actionText[action]}
          </button>
        </div>
      </form>
    </LookupDialog>
  );
}
