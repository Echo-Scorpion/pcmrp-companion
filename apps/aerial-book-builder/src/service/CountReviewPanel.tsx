import Big from 'big.js';
import { useEffect, useId, useRef, useState } from 'react';
import { counter, sameContext } from '../lib/remoteProtocol';
import { readCountReviews, recordRecount } from './client';
import type {
  CountCase,
  CountReviewQuery,
  CountReviews,
  RecountCommand,
} from './generated/types.gen';
import { areaLabel } from './inventoryTimeline';
import {
  confirmedCase,
  countReasons,
  recountRejection,
  observedCommand,
  verifiedReview,
} from './inventoryRecounts';
import './inventoryReview.css';
import './countEvidence.css';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const signed = (change: string) => (Number(change) > 0 ? '+' + change : change);
const fields = { onhand: 'Stores', area2qty: 'Paint', onorder: 'On order' };
type Attempt = { body: RecountCommand; id: string };

export function CountCaseCard({ item }: { item: CountCase }) {
  const count = item.observation;
  return (
    <>
      <strong>
        Case {item.case_id} · {areaLabel(item.area)} · {count ? 'Counted' : 'Open'}
      </strong>
      <small>
        {countReasons[item.reason]} · {item.mine ? 'Requested by you' : 'Employee request'} ·{' '}
        {item.requested_at}
      </small>
      <p>
        Opening → current balance{' '}
        <b>
          {item.opening_balance} → {item.current_balance ?? 'unavailable'}
        </b>
      </p>
      {!count && item.current_balance === null && (
        <p className="text-warning">
          This area has no captured balance. Refresh Inventory and check the area before recording a
          count.
        </p>
      )}
      {item.changed && (
        <details className="count-comparison">
          <summary>Capture or policy changed since the request</summary>
          <small>
            Opening capture {item.generation_id.slice(0, 12)} · policy {item.policy_revision}
          </small>
          {item.movements.map((m) => (
            <small key={m.generation_id + m.field}>
              {m.captured_at} · {fields[m.field]} {signed(m.change)}
            </small>
          ))}
          {item.more_movements && <small>Showing the latest 20 captured changes.</small>}
          {item.receipts.map((r) => (
            <p key={JSON.stringify([r.po_number, r.item_number])}>
              PO {r.po_number} · line {r.item_number} · received {signed(r.change)} {r.unit}
            </p>
          ))}
          {item.receipts_complete === false && (
            <small>Some purchase lines could not be compared.</small>
          )}
          <small>
            Captured changes cover Stores, Paint and on-order balances.
            {item.receipts_complete !== null &&
              ' Receipts compare matching PO totals. A change alone cannot explain its cause.'}
          </small>
        </details>
      )}
      {count && (
        <>
          <p>
            Counted {count.quantity} against {count.balance} · variance {signed(count.variance)}
          </p>
          <small>
            Recorded {count.recorded_at} · capture {count.generation_id.slice(0, 12)} · policy{' '}
            {count.policy_revision}
          </small>
        </>
      )}
    </>
  );
}

function CountEntry({
  item,
  query,
  blocked,
  onRecord,
}: {
  item: CountCase;
  query: CountReviewQuery;
  blocked: boolean;
  onRecord: (body: RecountCommand) => void;
}) {
  const [quantity, setQuantity] = useState('');
  const hint = useId();
  const command = observedCommand(query, item, quantity);
  const variance =
    command && item.current_balance !== null
      ? Big(quantity).minus(item.current_balance).toFixed()
      : null;
  return (
    <form
      aria-label={'Record count for case ' + item.case_id}
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked && command) onRecord(command);
      }}
    >
      <fieldset disabled={blocked}>
        <legend>
          Compare with {item.current_balance} in {areaLabel(item.area)}
        </legend>
        <label>
          Observed stock units
          <input
            inputMode="decimal"
            autoComplete="off"
            value={quantity}
            aria-describedby={hint}
            aria-invalid={!!quantity && !command}
            onChange={(event) => setQuantity(event.target.value)}
          />
        </label>
        <small id={hint} aria-live="polite">
          {variance !== null
            ? 'Variance ' + signed(variance) + ' · Recording this count leaves stock unchanged.'
            : quantity
              ? 'Enter zero or a positive quantity with up to 12 whole digits and six decimal places.'
              : 'Enter the full quantity counted in this area, including zero for an empty shelf.'}
        </small>
        <button type="submit" disabled={!command}>
          Record count only
        </button>
      </fieldset>
    </form>
  );
}

export function CountReviewPanel({
  query,
  online,
  onAccessLost,
  buyer,
}: {
  query: CountReviewQuery;
  online: boolean;
  onAccessLost: () => void;
  buyer: boolean;
}) {
  const [review, setReview] = useState<CountReviews | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Attempt | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [slot, setSlot] = useState('STORES');
  const [reason, setReason] = useState<CountCase['reason']>('unexpected_balance');
  const [selected, setSelected] = useState('');
  const current = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDetailsElement>(null);
  const focusCase = useRef('');
  useEffect(() => () => current.current?.abort(), []);
  useEffect(() => {
    if (busy || !focusCase.current) return;
    const id = focusCase.current;
    focusCase.current = '';
    const root = panel.current;
    if (
      !root?.open ||
      (document.activeElement !== document.body && !root.contains(document.activeElement))
    )
      return;
    const card = root.querySelector<HTMLElement>('[data-count-case="' + id + '"]');
    const control =
      card?.querySelector<HTMLElement>('input,button') ??
      card ??
      root.querySelector<HTMLElement>('[data-count-refresh]');
    control?.focus();
  }, [busy, review, error]);
  const blocked = busy || !online;
  const slots = review
    ? Object.keys(review.areas).sort((a, b) =>
        a === 'STORES' ? -1 : b === 'STORES' ? 1 : a.localeCompare(b, 'en', { numeric: true }),
      )
    : [];
  const active = slots.includes(slot) ? slot : slots[0];
  const alreadyOpen = review?.cases.some(
    (item) => item.mine && item.area === active && !item.observation,
  );
  const stale =
    'Inventory changed. Refresh Inventory and compare the latest capture before recording a count.';

  async function compare(attempt?: Attempt, selectCase = '') {
    if (blocked || current.current) return;
    const task = new AbortController();
    current.current = task;
    setBusy(true);
    setError('');
    setMessage('');
    setReview(null);
    setSelected('');
    focusCase.current = selectCase || (attempt ? 'retry' : '');
    let caseId = '';
    try {
      if (attempt) {
        setPending(attempt);
        const command = await recordRecount({
          headers: { ...headers, 'X-PCMRP-Command-Id': attempt.id },
          body: attempt.body,
          signal: task.signal,
        });
        if (task.signal.aborted) return;
        const status = command.response?.status ?? 0;
        if ([401, 403, 426].includes(status)) {
          onAccessLost();
          return;
        }
        if (status === 409) {
          const reason = recountRejection(command.error?.error);
          if (!reason) throw new Error('Unconfirmed recount');
          setPending(null);
          setError(
            reason === 'stale_inventory'
              ? stale
              : reason === 'count_already_open'
                ? 'You already have a request for this area. Refresh count cases to find it.'
                : 'This area or case is no longer available. Refresh count cases before continuing.',
          );
          return;
        }
        const result = command.data;
        if (
          status !== 200 ||
          !result ||
          result.contract !== 'companion-v1' ||
          !sameContext(result.context, query.expected_context) ||
          result.command_id !== attempt.id ||
          !counter(result.case_id) ||
          result.status !== (attempt.body.operation === 'request' ? 'requested' : 'observed') ||
          (attempt.body.operation === 'observe' && result.case_id !== attempt.body.case_id)
        )
          throw new Error();
        caseId = result.case_id;
      }
      const reply = await readCountReviews({ headers, body: query, signal: task.signal });
      if (task.signal.aborted) return;
      const status = reply.response?.status ?? 0;
      if ([401, 403, 426].includes(status)) {
        onAccessLost();
        return;
      }
      if (status === 409) {
        setError(stale);
        return;
      }
      const page = reply.data;
      if (status !== 200 || !page || !verifiedReview(page, query)) throw new Error();
      if (attempt && !confirmedCase(page, attempt.body, caseId)) throw new Error();
      setReview(page);
      setSelected(selectCase);
      setPending(null);
      focusCase.current = selectCase || caseId;
      if (attempt)
        setMessage(
          attempt.body.operation === 'request'
            ? 'Recount requested. Compare the latest capture before entering your count.'
            : 'Count recorded. Stock is unchanged.',
        );
    } catch {
      if (task.signal.aborted) return;
      setError(
        attempt
          ? 'The result is unconfirmed. Retry the same request to check its recorded case.'
          : 'Count reviews could not be loaded. Check your connection or service version and retry.',
      );
    } finally {
      current.current = null;
      if (!task.signal.aborted) setBusy(false);
    }
  }

  return (
    <details
      ref={panel}
      className="inventory-review inventory-recounts"
      onToggle={(e) => {
        if (e.currentTarget.open && !review && !pending && !error && !busy) void compare();
      }}
    >
      <summary>Review a balance or request a recount</summary>
      <p>
        Check open cases first. Request a recount for one area, then compare the latest balance with
        your physical count. Stock, orders and Planning stay unchanged.
      </p>
      {busy && <p role="status">Checking count cases…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {pending ? (
        <button
          data-count-refresh
          type="button"
          disabled={blocked}
          onClick={() => void compare(pending)}
        >
          Retry the same count request
        </button>
      ) : (
        <button data-count-refresh type="button" disabled={blocked} onClick={() => void compare()}>
          Refresh count cases
        </button>
      )}
      {review && (
        <>
          <small>
            Current capture {query.generation_id.slice(0, 12)} · policy {query.policy_revision}
          </small>
          {active ? (
            <fieldset disabled={blocked}>
              <legend>Request a recount</legend>
              <label>
                Inventory area
                <select value={active} onChange={(e) => setSlot(e.target.value)}>
                  {slots.map((key) => (
                    <option key={key} value={key}>
                      {areaLabel(key)} · {review.areas[key]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Reason to check
                <select
                  value={reason}
                  onChange={(e) => setReason(e.target.value as CountCase['reason'])}
                >
                  {Object.entries(countReasons).map(([key, value]) => (
                    <option key={key} value={key}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              {alreadyOpen ? (
                <small>You already have an open case for this area.</small>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    void compare({
                      id: crypto.randomUUID(),
                      body: { ...query, operation: 'request', area: active, reason },
                    })
                  }
                >
                  Request recount
                </button>
              )}
            </fieldset>
          ) : (
            <p>No captured area balances are available.</p>
          )}
          <p>
            {review.cases.length
              ? 'Your open cases first, then recent activity.'
              : 'No count cases for this part.'}
          </p>
          <ol aria-label="Count cases">
            {review.cases.map((item) => {
              return (
                <li key={item.case_id} data-count-case={item.case_id} tabIndex={-1}>
                  <CountCaseCard
                    item={buyer ? item : { ...item, receipts: [], receipts_complete: null }}
                  />
                  {item.mine &&
                    !item.observation &&
                    item.current_balance !== null &&
                    (selected !== item.case_id ? (
                      <button
                        type="button"
                        disabled={blocked}
                        onClick={() => void compare(undefined, item.case_id)}
                      >
                        Compare current capture for case {item.case_id}
                      </button>
                    ) : (
                      <CountEntry
                        item={item}
                        query={query}
                        blocked={blocked}
                        onRecord={(body) => void compare({ id: crypto.randomUUID(), body })}
                      />
                    ))}
                </li>
              );
            })}
          </ol>
          {review.more_cases && <small>Only the first 20 cases are shown.</small>}
        </>
      )}
    </details>
  );
}
