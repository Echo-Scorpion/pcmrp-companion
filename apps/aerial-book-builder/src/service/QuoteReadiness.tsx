import { useContext, useEffect, useRef, useState } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import { catalogBasis, supplierCapture, type SupplierCapture } from './decisionBasis';
import type { InventoryResponse } from './generated/types.gen';
import { readPurchasingSuppliers } from './purchasingSupplierLookup';
import { SourceCheckContext, sourceCheckText } from './sourceCheck';
import './decisionBasis.css';

type Owner = Pick<InventoryResponse, 'context' | 'role'>;

export function QuoteReadiness({
  owner,
  parts,
  captures,
  lastKnown,
  check,
  busy = false,
}: {
  owner: Owner;
  parts: string[];
  captures?: SupplierCapture[];
  lastKnown?: ReadonlyMap<string, SupplierCapture>;
  check: () => void;
  busy?: boolean;
}) {
  const stock = useContext(SourceCheckContext);
  const summary = captures && catalogBasis(captures);
  return (
    <div className="decision-basis">
      <details>
        <summary>
          <strong>Quote readiness</strong>
          <span role="status">
            {busy
              ? 'Reading published catalog…'
              : !summary
                ? 'Catalog not checked'
                : [
                    summary.stale && summary.stale + ' stale',
                    summary.missing && summary.missing + ' unknown',
                    summary.unlisted && summary.unlisted + ' without a match',
                    summary.oldest &&
                      'Oldest catalog capture ' + new Date(summary.oldest).toLocaleString(),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
          </span>
        </summary>
        <p>
          Stock ·{' '}
          {stock && sameContext(stock.context, owner.context)
            ? sourceCheckText(stock)
            : 'Check unavailable.'}
        </p>
        <p>
          Stock checks do not verify supplier records. Confirm pricing and availability with the
          supplier before ordering.
        </p>
        {captures && (
          <ul>
            {parts.map((part, index) => {
              const entry = captures[index];
              const prior = lastKnown?.get(part);
              return (
                <li key={part}>
                  <strong>{part}</strong> ·{' '}
                  {entry
                    ? [
                        entry.stale ? 'Stale' : 'Captured',
                        new Date(entry.captured_at).toLocaleString(),
                        entry.status === 'no_match' && 'No match',
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : 'Check unavailable' +
                      (prior
                        ? ' · Last known capture ' + new Date(prior.captured_at).toLocaleString()
                        : '')}
                </li>
              );
            })}
          </ul>
        )}
      </details>
      <button type="button" className="quote-link" disabled={busy} onClick={check}>
        Check catalog
      </button>
    </div>
  );
}

export function SavedQuoteReadiness({
  parts,
  active,
  owner,
  deny,
}: {
  parts: string[];
  active: boolean;
  owner: Owner;
  deny: () => void;
}) {
  const [captures, setCaptures] = useState<SupplierCapture[]>();
  const [lastKnown, setLastKnown] = useState(new Map<string, SupplierCapture>());
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      running.current?.abort();
      running.current = null;
      setBusy(false);
    },
    [active, owner],
  );
  async function check() {
    if (!active || running.current || parts.length > 25) return;
    const task = new AbortController();
    running.current = task;
    setBusy(true);
    const next: SupplierCapture[] = [];
    const known = new Map(lastKnown);
    for (const part of parts) {
      let refused = false;
      const terms = await readPurchasingSuppliers(part, owner, task.signal, () => {
        refused = true;
        deny();
      }).catch(() => null);
      if (task.signal.aborted) return;
      if (refused) {
        setCaptures(undefined);
        setLastKnown(new Map());
        running.current = null;
        setBusy(false);
        return;
      }
      const capture = supplierCapture(part, terms);
      next.push(capture);
      if (capture) known.set(part, capture);
    }
    setCaptures(next);
    setLastKnown(known);
    running.current = null;
    setBusy(false);
  }
  return parts.length > 25 ? (
    <p>Check the catalog for each part in Purchasing.</p>
  ) : (
    <QuoteReadiness
      owner={owner}
      parts={parts}
      captures={captures}
      lastKnown={lastKnown}
      check={check}
      busy={busy}
    />
  );
}
