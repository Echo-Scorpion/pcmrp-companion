import { useLayoutEffect, useRef, useState } from 'react';
import { purchaseDetail, type BuyerIdentity } from './purchaseClient';
import { problemText } from './purchaseBoard';
import { labelLookup } from './receiverLabelLookup';

export function ReceiverLabelCheck({ buyer, orderId }: { buyer: BuyerIdentity; orderId: string }) {
  const [reference, setReference] = useState('');
  const [found, setFound] = useState<ReturnType<typeof labelLookup>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);

  async function check() {
    if (request.current || !reference.trim()) return;
    const ctl = new AbortController();
    request.current = ctl;
    setBusy(true);
    setError('');
    setFound(undefined);
    try {
      // The code never supplies access or selects a different order.
      const latest = await purchaseDetail(buyer, orderId, ctl.signal);
      ctl.signal.throwIfAborted();
      if (!latest.supports_receipt_reviews)
        throw new Error('This service cannot confirm saved labels.');
      setFound(labelLookup(latest.order, reference));
    } catch (problem) {
      if (!ctl.signal.aborted) setError(problemText(problem));
    } finally {
      request.current = null;
      if (!ctl.signal.aborted) setBusy(false);
    }
  }

  return (
    <details className="po-details">
      <summary>Check a box label</summary>
      <form
        className="po-row"
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <label>
          Box reference from this PO
          <input
            value={reference}
            disabled={busy}
            maxLength={60}
            autoComplete="off"
            placeholder="B93-7-1"
            onChange={(event) => {
              setReference(event.target.value);
              setFound(undefined);
              setError('');
            }}
          />
        </label>
        <button type="submit" className="settings-button" disabled={busy || !reference.trim()}>
          {busy ? 'Checking…' : 'Check label'}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {found && (
        <div role="status" className={found.current ? '' : 'po-caution'}>
          <strong>
            {found.current ? 'Receiver matches the saved set' : 'Set aside · Recount required'}
          </strong>
          <p>
            Receiver {found.receiver} · Slip {found.slip} · {found.part} · Label rev{' '}
            {found.revision}
            {' · '}
            {found.area} · Box {found.position} of {found.total} · {found.quantity} {found.unit}
          </p>
          {found.current
            ? 'Check the contents and current inventory separately. A label does not release stock.'
            : 'The Receiver changed or cannot be confirmed. Refresh and ask Receiving to recount before replacing the label.'}
        </div>
      )}
    </details>
  );
}
