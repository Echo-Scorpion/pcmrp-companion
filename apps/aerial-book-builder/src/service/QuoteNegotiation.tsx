import { useEffect, useRef, useState } from 'react';
import Big from 'big.js';
import type {
  QuoteActionLine,
  QuoteDetail,
  QuoteHistory,
  QuoteHistoryEntry,
} from './generated/types.gen';
import { LookupDialog } from './LookupDialog';
import type { BuyerIdentity } from './purchaseClient';
import { currentReply, money } from './purchaseProjection';
import { activityFor, specText } from './quoteReview';
import { readQuoteHistory, saveQuoteReplies } from './supplierQuoteClient';
import { quoteDecimal } from './supplierQuoteSeed';

function HistoryItem({ entry }: { entry: QuoteHistoryEntry }) {
  const terms = entry.terms;
  return (
    <li>
      <strong>
        {entry.kind === 'reply'
          ? `Supplier reply ${entry.reply_revision}`
          : entry.kind === 'decline'
            ? 'Supplier declined'
            : `Buyer counteroffer on reply ${entry.reply_revision}`}
      </strong>
      {terms && entry.kind !== 'decline' && (
        <span>
          {' '}
          · {money(entry.counter_price ?? terms.price, terms.currency)}
          {terms.price_basis === 'pack' ? ` per pack of ${terms.units_per_pack}` : ' per unit'}
        </span>
      )}
      {terms && entry.kind === 'reply' && (
        <p>
          {[
            terms.reference,
            specText(terms.specification),
            terms.arrival_date && 'Estimated ' + terms.arrival_date,
            terms.valid_until && 'Valid through ' + terms.valid_until,
            terms.lead_days != null && `${terms.lead_days} days lead time`,
            terms.payment_terms,
            terms.minimum_units && 'Minimum ' + terms.minimum_units,
            terms.discount_percent && terms.discount_percent + '% off',
            terms.tax_percent && terms.tax_percent + '% tax',
            terms.freight && 'Freight ' + terms.freight,
            terms.lot_charge && 'Setup ' + terms.lot_charge,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      {entry.evidence && <p>{entry.evidence}</p>}
      <small>
        Recorded by {entry.recorded_by} · {new Date(entry.recorded_at).toLocaleString()}
      </small>
    </li>
  );
}

function History({
  authority,
  requestId,
  part,
  vendor,
}: {
  authority: BuyerIdentity;
  requestId: string;
  part: string;
  vendor: string;
}) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<QuoteHistory>();
  const [error, setError] = useState('');
  useEffect(() => {
    const task = new AbortController();
    void readQuoteHistory(
      authority,
      requestId,
      { part_number: part, supplier_id: vendor, offset },
      task.signal,
    )
      .then((result) => {
        if (!task.signal.aborted) setPage(result);
      })
      .catch((e) => {
        if (!task.signal.aborted)
          setError(e instanceof Error ? e.message : 'Could not load history.');
      });
    return () => task.abort();
  }, [authority, requestId, part, vendor, offset]);
  function move(n: number) {
    setOffset(n);
    setPage(undefined);
    setError('');
  }
  return (
    <section className="quote-history" aria-label="Reply history">
      <h3>Reply history</h3>
      {error ? (
        <p role="alert">{error}</p>
      ) : !page ? (
        <p role="status">Loading history…</p>
      ) : page.entries.length ? (
        <ol>
          {page.entries.map((entry, i) => (
            <HistoryItem key={i} entry={entry} />
          ))}
        </ol>
      ) : (
        <p>No response recorded.</p>
      )}
      {offset > 0 && (
        <button type="button" onClick={() => move(offset - 20)}>
          Newer entries
        </button>
      )}
      {page?.next_offset != null && (
        <button type="button" onClick={() => move(page.next_offset!)}>
          Older entries
        </button>
      )}
    </section>
  );
}

export function QuoteNegotiation({
  request,
  authority,
  part,
  vendor,
  label,
  prepare,
  close,
  onSaved,
}: {
  request: QuoteDetail;
  authority: BuyerIdentity;
  part: string;
  vendor: string;
  label: string;
  prepare: boolean;
  close: () => void;
  onSaved: (saved: QuoteDetail) => void;
}) {
  // Freeze the exact replies the buyer saw. A refresh must never update an open form's expectations.
  const [before] = useState(request);
  const [kind, setKind] = useState<QuoteActionLine['kind']>();
  const [evidence, setEvidence] = useState('');
  const [price, setPrice] = useState('');
  const [all, setAll] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const reply = before.replies.find((r) => r.supplier_id === vendor && r.part_number === part);
  const activity = activityFor(before, part, vendor);
  const counter = quoteDecimal(price);
  const canCounter = !!reply && currentReply(reply);
  const unchanged =
    !!counter &&
    !!reply &&
    (Big(counter).eq(reply.price) ||
      (activity?.counter_price != null && Big(counter).eq(activity.counter_price)));
  const lines = before.lines
    .filter((l) => l.part_number === part || (all && kind === 'decline'))
    .filter((l) => activityFor(before, l.part_number, vendor)?.kind !== 'decline');
  const valid =
    prepare &&
    kind &&
    lines.length > 0 &&
    !!evidence.trim() &&
    (kind === 'decline' || (canCounter && !!counter && !unchanged));
  async function save() {
    if (!valid || !kind || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setPending(true);
    setError('');
    const actions: QuoteActionLine[] = lines.map(({ part_number }) => {
      const event = activityFor(before, part_number, vendor);
      const saved = before.replies.find(
        (r) => r.part_number === part_number && r.supplier_id === vendor,
      );
      return {
        part_number,
        kind,
        evidence: evidence.trim(),
        counter_price: kind === 'counter' ? counter : undefined,
        expected_revision: saved?.revision ?? event?.reply_revision ?? null,
        expected_activity: event?.event_id ?? null,
      };
    });
    try {
      const result = await saveQuoteReplies(
        authority,
        { request_id: before.request_id, supplier_id: vendor, lines: actions },
        controller.signal,
      );
      if (!controller.signal.aborted) onSaved(result);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not save this record.');
    } finally {
      if (!controller.signal.aborted) {
        task.current = null;
        setPending(false);
      }
    }
  }
  return (
    <LookupDialog
      title={`${label} · ${part} · RFQ ${request.request_id}`}
      closeLabel="Close reply history"
      onClose={() => {
        if (!pending) close();
      }}
    >
      <div className="quote-conversation">
        {reply && (
          <p>
            Supplier reply {reply.revision} · {money(reply.price, reply.currency)}
            {reply.price_basis === 'pack' ? ` per pack of ${reply.units_per_pack}` : ' per unit'}
          </p>
        )}
        {prepare && activity?.kind !== 'decline' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={pending}>
              <legend>Record a conversation</legend>
              <p>Internal record only. Companion sends no message.</p>
              <div className="quote-actions">
                {canCounter && (
                  <button
                    type="button"
                    aria-pressed={kind === 'counter'}
                    onClick={() => {
                      setKind('counter');
                      setEvidence('');
                      setError('');
                    }}
                  >
                    Buyer counteroffer
                  </button>
                )}
                <button
                  type="button"
                  aria-pressed={kind === 'decline'}
                  onClick={() => {
                    setKind('decline');
                    setEvidence('');
                    setError('');
                  }}
                >
                  Supplier declined
                </button>
              </div>
              {kind === 'counter' && reply && (
                <>
                  <label>
                    Proposed price ({reply.currency} per {reply.price_basis})
                    <input
                      value={price}
                      inputMode="decimal"
                      maxLength={20}
                      onChange={(e) => setPrice(e.target.value)}
                    />
                  </label>
                  <p>
                    The supplier price remains {money(reply.price, reply.currency)}. Record a new
                    supplier reply if accepted.
                  </p>
                  {unchanged && <p role="status">Enter a different proposal to record a change.</p>}
                </>
              )}
              {kind === 'decline' && (
                <>
                  {before.lines.length > 1 && (
                    <label className="quote-review-confirm">
                      <input
                        type="checkbox"
                        checked={all}
                        onChange={(e) => setAll(e.target.checked)}
                      />
                      The supplier declined every part on this request
                    </label>
                  )}
                  <p>
                    Withdraw any current offers for {lines.map((l) => l.part_number).join(', ')}.
                    Silence alone is not a decline.
                  </p>
                </>
              )}
              {kind && (
                <>
                  <label>
                    {kind === 'decline' ? 'Evidence of supplier decline' : 'Counteroffer record'}
                    <input
                      maxLength={240}
                      value={evidence}
                      onChange={(e) => setEvidence(e.target.value)}
                      placeholder={
                        kind === 'decline'
                          ? 'Supplier response reference or call date'
                          : 'Date and how the request was made'
                      }
                    />
                  </label>
                  <button className="workspace-primary" type="submit" disabled={!valid}>
                    {pending
                      ? 'Saving…'
                      : kind === 'decline'
                        ? 'Save decline'
                        : 'Save counteroffer'}
                  </button>
                </>
              )}
            </fieldset>
            {error && <p role="alert">{error}</p>}
          </form>
        )}
        <History authority={authority} requestId={request.request_id} part={part} vendor={vendor} />
      </div>
    </LookupDialog>
  );
}
