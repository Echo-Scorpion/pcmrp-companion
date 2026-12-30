import { useEffect, useId, useMemo, useState } from 'react';
import { ListChecks, RefreshCw } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import { purchaseList, type BuyerIdentity } from './purchaseClient';
import { reviewPosting, type PostingReview } from './purchaseReadiness';
import './purchaseReadiness.css';

type Access = { buyer: BuyerIdentity; approve: boolean; receive: boolean };
type Result = PostingReview | 'failed' | 'unverified' | 'expired';

const problems = {
  failed:
    'The service could not confirm readiness. Check your connection and Purchasing access. Older services may require an update.',
  unverified:
    'The service did not provide a consistent, current check. Choose Refresh check. If this continues, ask support to confirm the connection.',
  expired: 'This check has expired. Refresh to check the connection and your access again.',
};
const sources = {
  published: 'New data published',
  unchanged: 'Checked, unchanged',
  failed: 'Check failed',
  unverified: 'Unverified',
  overdue: 'Check overdue',
};

function postingStatus(row: PostingReview['rows'][number]) {
  if (!row.admitted) return 'Not enabled';
  if (row.practice) return 'Practice only';
  const missing = [];
  if (!row.allowed)
    missing.push(row.role === 'approve' ? 'Approval access needed' : 'Receiving access needed');
  if (row.needsSource) missing.push('Source check needed');
  return missing.join(' · ');
}

function OperationReview({ review }: { review: PostingReview }) {
  const enabled = review.rows.filter((row) => row.admitted);
  const available = enabled.filter((row) => row.practice).length;
  return (
    <>
      <div className="po-readiness-facts" role="group" aria-label="Your Companion access and data">
        <span>PO approval · {review.approve ? 'Granted' : 'Restricted'}</span>
        <span>Receiving · {review.receive ? 'Granted' : 'Restricted'}</span>
        <span>
          Source · {sources[review.source]}
          {review.sourceAt !== null && ' at ' + new Date(review.sourceAt).toLocaleString()}
        </span>
      </div>
      {review.destination === 'practice' && (
        <p aria-live="polite">
          <strong>
            {available} of {review.rows.length} actions available in practice.
          </strong>{' '}
          Approval limits still apply.
          {enabled.some((row) => row.needsSource) &&
            ' Before issuing or revising a PO, wait for a current Inventory source check, then choose Refresh check.'}
          {enabled.some((row) => !row.allowed) &&
            ' Ask a Companion administrator to review restricted access.'}
        </p>
      )}
      <table aria-label="Posting by operation">
        <thead>
          <tr>
            <th scope="col">Action</th>
            <th scope="col">Can I post?</th>
            <th scope="col">What we tested in practice</th>
          </tr>
        </thead>
        <tbody>
          {review.rows.map((row) => (
            <tr key={row.operation}>
              <th scope="row">{row.title}</th>
              <td className={row.practice ? 'po-practice' : undefined}>{postingStatus(row)}</td>
              <td>{row.comparison}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Live use requires approval and checks of company settings, forms and simultaneous edits.
      </p>
    </>
  );
}

export function PostingChecks({ value, helpId }: { value: Result | undefined; helpId: string }) {
  return (
    <div className="po-readiness-body" role="region" aria-label="Posting checks" tabIndex={0}>
      {typeof value === 'string' && <p role="alert">{problems[value]}</p>}
      {typeof value === 'object' && (
        <p className="po-posting-scope">
          {value.destination === 'practice'
            ? 'Enabled actions reach the practice copy only. Live pc/MRP stays unchanged.'
            : 'Approvals stay in Companion. This connection cannot send orders or receipts to pc/MRP.'}
        </p>
      )}
      <p>
        <span id={helpId}>
          Refresh check reviews the connection, your access and source data. It sends no orders or
          receipts.
        </span>{' '}
        Approval alone creates no incoming stock.
      </p>
      <p>
        Waiting for confirmation? Open the original order and choose <strong>Check pc/MRP</strong>{' '}
        or ask an authorized coworker to check the PO or Receiver number.{' '}
        <strong>Do not post it again.</strong>
      </p>
      {typeof value === 'object' && <OperationReview review={value} />}
    </div>
  );
}

export function PostingReadiness({ buyer, approve, receive }: Access) {
  const helpId = useId();
  const [revision, setRevision] = useState(0);
  // Bind each reply to one opening, employee and pair of grants. A change hides
  // the previous check on the same render, before the pending read is aborted.
  const request = useMemo(
    () => ({ buyer, approve, receive, revision }),
    [buyer, approve, receive, revision],
  );
  const [result, setResult] = useState<{ request: typeof request; value: Result }>();
  const value = result?.request === request ? result.value : undefined;

  useEffect(() => {
    if (!request.revision) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const started = performance.now();
    let startWallTime = Date.now();
    void purchaseList(
      request.buyer,
      { queue: 'all', limit: 1, include_posting_readiness: true },
      signal,
    )
      .then(({ delivery, posting_readiness }) => {
        function display(first: boolean) {
          if (signal.aborted) return;
          const elapsed = performance.now() - started;
          // A wall clock adjustment cannot extend either deadline. Keep the
          // later estimate if the computer slept during a check.
          startWallTime = Math.max(startWallTime, Date.now() - elapsed);
          const review = reviewPosting(
            { delivery, posting_readiness },
            request,
            startWallTime + elapsed,
            elapsed,
          );
          setResult({ request, value: review ?? (first ? 'unverified' : 'expired') });
          if (review) timer = setTimeout(() => display(false), review.remainingMs);
        }
        display(true);
      })
      .catch(() => {
        if (!signal.aborted) setResult({ request, value: 'failed' });
      });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [request]);

  return (
    <>
      <button
        type="button"
        className="settings-button po-readiness-open"
        aria-haspopup="dialog"
        aria-label="Posting readiness"
        title="Check where orders and receipts can post without sending anything"
        onClick={() => setRevision(1)}
      >
        <ListChecks size={16} aria-hidden="true" />
        <span>Posting readiness</span>
      </button>
      {revision > 0 && (
        <LookupDialog
          title="Posting readiness"
          closeLabel="Close posting readiness"
          onClose={() => {
            setRevision(0);
            setResult(undefined);
          }}
        >
          <div className="po-modal po-wide po-readiness">
            <div className="po-readiness-bar">
              <div role="status" aria-atomic="true">
                {!value ? (
                  'Checking posting readiness…'
                ) : typeof value === 'string' ? (
                  <strong>Destination unverified</strong>
                ) : (
                  <>
                    <strong>
                      {value.destination === 'practice'
                        ? 'Isolated practice copy'
                        : 'Approval only'}
                    </strong>
                    <small>Connection checked {new Date(value.checkedAt).toLocaleString()}</small>
                  </>
                )}
              </div>
              <button
                type="button"
                className="settings-button"
                aria-disabled={!value}
                aria-describedby={helpId}
                onClick={() => value && setRevision((current) => current + 1)}
              >
                <RefreshCw size={15} aria-hidden="true" /> Refresh check
              </button>
            </div>
            <PostingChecks value={value} helpId={helpId} />
          </div>
        </LookupDialog>
      )}
    </>
  );
}
