import { useEffect, useRef, useState } from 'react';
import { previewInventoryPolicy } from './client';
import type { InventoryResponse, PolicyImpact, PolicyPreviewQuery } from './generated/types.gen';
import type { PolicyEdit } from './policyCommands';
import { positionChanges, proposedChange, verifiedImpact } from './inventoryPolicyPreview';
import './inventoryReview.css';

export function PolicyImpactSummary({ impact }: { impact: PolicyImpact }) {
  const book = impact.next_book;
  return (
    <section
      aria-label="Policy impact"
      tabIndex={0}
      className="inventory-review inventory-policy-impact"
    >
      <strong>Preview · saved policy is unchanged</strong>
      <dl>
        <div>
          <dt>Parts changed</dt>
          <dd>{impact.changed_parts}</dd>
        </div>
        <div>
          <dt>Newly set to Buy</dt>
          <dd>{impact.new_buy}</dd>
        </div>
        <div>
          <dt>Newly hidden parts</dt>
          <dd>{impact.hidden_parts}</dd>
        </div>
        <div>
          <dt>Hidden in MRP</dt>
          <dd>{impact.hidden_mrp}</dd>
        </div>
        <div>
          <dt>Hidden in Shortages</dt>
          <dd>{impact.hidden_shortages}</dd>
        </div>
        <div>
          <dt>Open sales orders affected</dt>
          <dd>{impact.order_count}</dd>
        </div>
      </dl>
      {impact.orders.length > 0 && (
        <p>
          {impact.orders.map((order) => 'SO ' + order).join(', ')}
          {impact.order_count > 20 ? ' (first 20)' : ''}
        </p>
      )}
      <small>
        Hidden counts cover outstanding requirements on the unfiltered boards. A part hidden on both
        is counted once.
      </small>
      {book ? (
        <p>
          Next Book to check by need date · SO {book.sales_order} · {book.root_part_number} ·{' '}
          {book.need_by ?? 'date unknown'}
        </p>
      ) : (
        <p>No open order identified for a Book work order change.</p>
      )}
      <small>
        Book eligibility uses enabled types. Check section choices and forced work orders when
        preparing a new Book. Saved documents stay unchanged.
      </small>
      {impact.rows.length > 0 && (
        <>
          <p>
            Before → after
            {impact.changed_parts > 20
              ? ' · first 20 changes, prioritizing Buy and hidden rows'
              : ''}
          </p>
          <ol>
            {impact.rows.map((row) => (
              <li key={row.part_number}>
                <strong>{row.part_number}</strong>
                {positionChanges(row.before, row.after).map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

export function PolicyPreviewPanel({
  view,
  edit,
  revision,
}: {
  view: InventoryResponse;
  edit: PolicyEdit;
  revision: string;
}) {
  const change = proposedChange(edit);
  if (!change || revision !== view.policy_revision) return null;
  const query = {
    expected_context: view.context,
    generation_id: view.generation_id,
    policy_revision: revision,
    snapshot_id: view.result.planning.snapshot_id,
    change,
  };
  return <Preview key={JSON.stringify([view.role, query])} query={query} />;
}

function Preview({ query }: { query: PolicyPreviewQuery }) {
  const [impact, setImpact] = useState<PolicyImpact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function compare() {
    if (busy) return;
    const abort = new AbortController();
    active.current = abort;
    setError('');
    setBusy(true);
    try {
      const reply = await previewInventoryPolicy({
        headers: { 'X-PCMRP-Contract': 'companion-v1' },
        body: query,
        signal: abort.signal,
      });
      if (abort.signal.aborted) return;
      const status = reply.response?.status;
      if (status === 409)
        setError('The policy or Inventory selection changed. Refresh and review the edit again.');
      else if (status === 401 || status === 403)
        setError('Your access changed. Refresh Inventory to check your permissions.');
      else if (status !== 200 || !reply.data || !verifiedImpact(reply.data, query))
        throw new Error();
      else setImpact(reply.data.impact);
    } catch {
      if (!abort.signal.aborted)
        setError('Could not verify the preview. Retry or refresh Inventory.');
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="inventory-policy-comparison">
      <button
        type="button"
        className="rounded border border-surface-3 px-3 py-1 text-sm text-sky disabled:opacity-60"
        disabled={busy}
        onClick={() => {
          if (impact) setImpact(null);
          else void compare();
        }}
      >
        {impact ? 'Hide policy preview' : busy ? 'Comparing policy…' : 'Preview impact'}
      </button>
      {error && <p role="alert">{error}</p>}
      {impact && <PolicyImpactSummary impact={impact} />}
    </div>
  );
}
