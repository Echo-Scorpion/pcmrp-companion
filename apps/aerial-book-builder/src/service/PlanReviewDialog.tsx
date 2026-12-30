import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { InventoryResponse } from './generated/types.gen';
import { readReview, writeReview } from './planningClient';
import type { ReviewCommand, ReviewPage, ReviewRow } from './planReview';
import { formatPurchasingQuantity as count } from './purchasingEvidence';
import { PlanComparison } from './PlanComparison';
import { PlanHandoffs } from './PlanHandoffs';
import './planningReview.css';

type Props = {
  view: InventoryResponse;
  part?: string;
  onAccessLost: () => void;
};

const empty = '—';
function balance(gap: number | null, risk: number | null, unit: string | null) {
  return gap == null
    ? empty
    : count(gap, unit) + ' short' + (risk ? ' · ' + count(risk, unit) + ' at risk' : '');
}

function reviewOrder(a: ReviewRow, b: ReviewRow) {
  return (
    Number(!!b.pending) - Number(!!a.pending) ||
    (Date.parse(a.next_check || '') || Infinity) - (Date.parse(b.next_check || '') || Infinity) ||
    Number(b.changed) - Number(a.changed) ||
    a.part_number.localeCompare(b.part_number)
  );
}

function ReviewIndex({
  page,
  busy,
  choose,
  submit,
  filter,
  setFilter,
  scope,
  setScope,
}: {
  page: ReviewPage;
  busy: boolean;
  choose: (part: string) => void;
  submit: (command: ReviewCommand) => void;
  filter: string;
  setFilter: (value: string) => void;
  scope: string;
  setScope: (value: string) => void;
}) {
  const [limit, setLimit] = useState(50);
  const rows = page.index
    .filter(
      (row) =>
        row.part_number.includes(filter.trim().toUpperCase()) &&
        (scope === 'all' || (scope === 'pending' ? row.pending > 0 : row.changed)),
    )
    .sort(reviewOrder);
  const { reviewed } = page;
  const policyChanged =
    reviewed &&
    (reviewed.stamp.policy_revision !== page.stamp.policy_revision ||
      reviewed.stamp.policy_version !== page.stamp.policy_version);
  return (
    <>
      <div className="planning-summary">
        <strong>
          {reviewed
            ? 'Last reviewed ' + new Date(reviewed.saved_at).toLocaleString()
            : 'No previous plan saved'}
        </strong>
        <p>
          Saving replaces your comparison point with all {page.total} current shortages and delivery
          risks before filters. Shared follow-ups stay open.
        </p>
        {policyChanged && (
          <p className="planning-warning">
            Policy changed. Check the reviewed and current amounts separately.
          </p>
        )}
        {!page.complete && (
          <p role="alert">
            The exception list exceeds the review limit. This partial plan cannot replace your
            comparison point.
          </p>
        )}
        <button
          type="button"
          disabled={!page.complete || busy}
          onClick={() =>
            submit({
              action: 'review',
              stamp: page.stamp,
              expected_revision: reviewed?.revision ?? null,
            })
          }
        >
          Mark plan reviewed
        </button>
      </div>
      <div className="planning-fields">
        <label>
          Find a part
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
        <label>
          Show
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">All review items</option>
            <option value="changed" disabled={!reviewed}>
              Changed since review
            </option>
            <option value="pending">Team follow-ups</option>
          </select>
        </label>
      </div>
      <small>
        {rows.length} parts · A dash means no saved or current exception. Open the part to check the
        current quantity.
      </small>
      <ul className="planning-builds" aria-label="Parts to review">
        {rows.slice(0, limit).map((row) => (
          <li key={row.part_number}>
            <div>
              <button
                type="button"
                className="planning-link"
                disabled={busy}
                onClick={() => choose(row.part_number)}
              >
                {row.part_number}
              </button>
              {row.pending > 0 && (
                <small>
                  {row.pending} follow-up{row.pending !== 1 ? 's' : ''} ·{' '}
                  {new Date(row.next_check!).toLocaleString()}
                </small>
              )}
            </div>
            <div>
              <small>Reviewed</small>
              {balance(row.previous_gap, row.previous_risk, row.prior_unit)}
            </div>
            <div>
              <small>Current{reviewed && row.changed ? ' · changed' : ''}</small>
              {balance(row.gap, row.risk, row.unit)}
            </div>
          </li>
        ))}
      </ul>
      {limit < rows.length && (
        <button type="button" onClick={() => setLimit(limit + 50)}>
          Show more parts
        </button>
      )}
    </>
  );
}

function ReviewDialog({ view, part, onAccessLost, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState({ part: part ?? null });
  const [filter, setFilter] = useState('');
  const [scope, setScope] = useState('all');
  const [page, setPage] = useState<ReviewPage>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const writing = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    return () => writing.current?.abort();
  }, []);
  useEffect(() => {
    const ctl = new AbortController();
    void readReview({ context: view.context, onAccessLost }, view, query.part, ctl.signal)
      .then((next) => {
        if (!ctl.signal.aborted) {
          setPage(next);
          setError('');
        }
      })
      .catch((e) => {
        if (!ctl.signal.aborted)
          setError(e instanceof Error ? e.message : 'Review unavailable. Try again.');
      })
      .finally(() => {
        if (!ctl.signal.aborted) setBusy(false);
      });
    return () => ctl.abort();
  }, [view, query, onAccessLost]);

  function load(part: string | null, message = '') {
    setPage(undefined);
    setBusy(true);
    setError('');
    setNotice(message);
    setQuery({ part });
    if (dialog.current) {
      const body = dialog.current.querySelector('.planning-body');
      body?.scrollTo(0, 0);
    }
  }

  async function submit(command: ReviewCommand) {
    if (busy || writing.current) return;
    const controller = new AbortController();
    writing.current = controller;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await writeReview({ context: view.context, onAccessLost }, command, controller.signal);
      if (controller.signal.aborted) return;
      load(
        query.part,
        command.action === 'review'
          ? 'Plan saved for comparison.'
          : command.action === 'assign'
            ? 'Follow-up saved for both shifts.'
            : 'Follow-up resolved.',
      );
    } catch (e) {
      if (!controller.signal.aborted) {
        setBusy(false);
        setError(e instanceof Error ? e.message : 'Save unconfirmed. Refresh before continuing.');
      }
    } finally {
      writing.current = null;
    }
  }

  return (
    <dialog
      className="planning-dialog"
      aria-labelledby="plan-review-title"
      ref={dialog}
      onClose={(event) => {
        event.stopPropagation();
        close();
      }}
      onCancel={(event) => event.stopPropagation()}
    >
      <header>
        <div>
          <h2 id="plan-review-title">Plan review{query.part && ' · ' + query.part}</h2>
          <p>
            {view.result.planning.as_of_date} · Policy {view.policy_revision}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close plan review"
          autoFocus
          onClick={() => dialog.current?.close()}
        >
          <X size={19} />
        </button>
      </header>
      <div className="planning-body">
        <div className="planning-fields">
          {query.part && (
            <button type="button" disabled={busy} onClick={() => load(null)}>
              All review items
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => load(query.part)}>
            Refresh review
          </button>
          {busy && <span role="status">{writing.current ? 'Saving…' : 'Reading plan…'}</span>}
          {notice && <strong role="status">{notice}</strong>}
        </div>
        {error && <p role="alert">{error}</p>}
        {(view.freshness.is_stale || view.freshness.offline) && (
          <p className="planning-warning">
            This capture may be out of date. Refresh the planning board before acting.
          </p>
        )}
        {page &&
          (page.focus ? (
            <>
              <PlanComparison part={page.focus} page={page} />
              <PlanHandoffs focus={page.focus} stamp={page.stamp} busy={busy} submit={submit} />
            </>
          ) : (
            <ReviewIndex
              page={page}
              busy={busy}
              submit={submit}
              choose={(part) => load(part)}
              filter={filter}
              setFilter={setFilter}
              scope={scope}
              setScope={setScope}
            />
          ))}
      </div>
    </dialog>
  );
}

export function PlanReviewButton(props: Props) {
  const [selected, setSelected] = useState<Props>();
  return (
    <>
      <button
        className="planning-link"
        type="button"
        aria-haspopup="dialog"
        onClick={() => setSelected(props)}
      >
        {props.part ? 'Review changes and follow-up' : 'Plan review'}
      </button>
      {selected &&
        createPortal(
          <ReviewDialog {...selected} close={() => setSelected(undefined)} />,
          document.body,
        )}
    </>
  );
}
