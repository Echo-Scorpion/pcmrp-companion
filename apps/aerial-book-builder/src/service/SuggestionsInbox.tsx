import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, RefreshCw } from 'lucide-react';
import { counter, sameContext } from '../lib/remoteProtocol';
import { listServiceSuggestions } from './client';
import { SuggestionReviewEditor } from './SuggestionReviewEditor';
import { readSuggestionPage, reviewLabels, validReview } from './suggestionStatus';
import type {
  EmployeeSuggestion,
  ServiceContext,
  SuggestionsListResponse,
} from './generated/types.gen';

const pageSize = 25;
const firstPage: string[] = [];
const submittedAt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function validPage(data: SuggestionsListResponse, before: string | undefined) {
  if (!Array.isArray(data.suggestions) || data.suggestions.length > pageSize) return false;
  let previous = before;
  for (const row of data.suggestions) {
    if (
      !row ||
      !counter(row.suggestion_id) ||
      (previous && BigInt(row.suggestion_id) >= BigInt(previous)) ||
      typeof row.message !== 'string' ||
      typeof row.submitted_by !== 'string' ||
      (row.review != null && !validReview(row.review)) ||
      !Number.isFinite(Date.parse(row.submitted_at))
    )
      return false;
    previous = row.suggestion_id;
  }
  return (
    data.next_before_id === null ||
    (data.suggestions.length > 0 && data.next_before_id === previous)
  );
}

export function SuggestionsInbox({
  context,
  onAccessChanged,
  submissionRevision,
}: {
  context: ServiceContext;
  onAccessChanged: () => Promise<void>;
  submissionRevision: number;
}) {
  const { actor_sid, instance_id } = context;
  const [page, setPage] = useState<(SuggestionsListResponse & { guarded: boolean }) | null>(null);
  const [history, setHistory] = useState<string[]>(firstPage);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState('');
  const [manualCopy, setManualCopy] = useState('');
  const [editing, setEditing] = useState('');
  const manualField = useRef<HTMLTextAreaElement>(null);
  const readRequest = useRef<AbortController | null>(null);
  const seenRevision = useRef(submissionRevision);

  const read = useCallback(
    async (nextHistory: string[]) => {
      readRequest.current?.abort();
      const controller = new AbortController();
      readRequest.current = controller;
      setLoading(true);
      setError('');
      setCopied('');
      setManualCopy('');
      const before = nextHistory.at(-1);
      try {
        const { reply, guarded } = await readSuggestionPage(
          (options) =>
            listServiceSuggestions({
              headers: { 'X-PCMRP-Contract': 'companion-v1' },
              body: { before_id: before ?? null, limit: pageSize, ...options },
              signal: controller.signal,
            }),
          controller.signal,
        );
        const { data, response } = reply;
        if (controller.signal.aborted) return;
        if (
          response?.status === 401 ||
          response?.status === 403 ||
          (data && !sameContext(data.context, { actor_sid, instance_id }))
        ) {
          setPage(null);
          setError('Your sign-in cannot open the suggestions inbox.');
          await onAccessChanged();
          return;
        }
        if (
          response?.status !== 200 ||
          data?.contract !== 'companion-v1' ||
          !validPage(data, before)
        )
          throw new Error();
        setHistory(nextHistory);
        setPage({ ...data, guarded });
      } catch {
        if (!controller.signal.aborted)
          setError('Could not load suggestions. Check the connection and try again.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [actor_sid, instance_id, onAccessChanged],
  );

  useEffect(() => {
    void read(firstPage);
    return () => readRequest.current?.abort();
  }, [read]);
  useEffect(() => {
    if (editing || seenRevision.current === submissionRevision) return;
    seenRevision.current = submissionRevision;
    void read(firstPage);
  }, [editing, submissionRevision, read]);
  useEffect(() => {
    if (manualCopy) {
      manualField.current?.focus();
      manualField.current?.select();
    }
  }, [manualCopy]);

  async function copy(rows: EmployeeSuggestion[]) {
    const text = rows
      .map((row) => 'Companion suggestion #' + row.suggestion_id + '\n' + row.message)
      .join('\n\n');
    setCopied('');
    setManualCopy('');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(rows.length === 1 ? 'Suggestion copied.' : rows.length + ' suggestions copied.');
    } catch {
      setManualCopy(text);
    }
  }
  return (
    <section className="settings-types suggestions-inbox" aria-labelledby="suggestions-heading">
      <div className="settings-title">
        <h2 id="suggestions-heading">Suggestions inbox</h2>
        <div className="suggestion-actions">
          {page && page.suggestions.length > 1 && (
            <button className="settings-button" onClick={() => void copy(page.suggestions)}>
              <Copy size={15} /> Copy page
            </button>
          )}
          <button
            className="settings-button"
            disabled={loading || !!editing}
            onClick={() => void read(firstPage)}
          >
            <RefreshCw size={15} /> Refresh inbox
          </button>
        </div>
      </div>
      {error && (
        <p className="settings-notice" role="alert">
          {error}
        </p>
      )}
      {copied && (
        <p className="mb-3 text-sm text-success" role="status">
          {copied}
        </p>
      )}
      {manualCopy && (
        <div className="suggestion-manual">
          <label htmlFor="suggestion-copy">Press Ctrl+C to copy the selected text.</label>
          <textarea id="suggestion-copy" ref={manualField} readOnly rows={4} value={manualCopy} />
          <button className="settings-button" onClick={() => setManualCopy('')}>
            Close copy text
          </button>
        </div>
      )}
      {loading && <p role="status">Loading suggestions…</p>}
      {page?.suggestions.length === 0 && (
        <p className="settings-type-form">No suggestions have been sent yet.</p>
      )}
      {page && page.suggestions.length > 0 && (
        <>
          <ol className="suggestion-list" aria-label="Employee suggestions">
            {page.suggestions.map((row) => (
              <li key={row.suggestion_id}>
                <div className="suggestion-entry-head">
                  <strong>Suggestion #{row.suggestion_id}</strong>
                  <button
                    className="settings-button"
                    aria-label={'Copy suggestion ' + row.suggestion_id}
                    onClick={() => void copy([row])}
                  >
                    <Copy size={15} /> Copy
                  </button>
                </div>
                <div className="suggestion-byline">
                  {row.submitted_by} ·{' '}
                  <time dateTime={row.submitted_at}>
                    {submittedAt.format(new Date(row.submitted_at))}
                  </time>
                </div>
                <p className="suggestion-message">{row.message}</p>
                {row.review && (
                  <div className="suggestion-review-status">
                    <strong>
                      {reviewLabels[row.review.state]}
                      {row.review.linked_to && ' · Follows #' + row.review.linked_to}
                      {row.review.linked_count > 0 && ' · ' + row.review.linked_count + ' linked'}
                    </strong>
                    {editing !== row.suggestion_id && (
                      <button
                        className="settings-button"
                        aria-label={'Review suggestion #' + row.suggestion_id}
                        disabled={loading || !!editing}
                        onClick={() => setEditing(row.suggestion_id)}
                      >
                        Review
                      </button>
                    )}
                  </div>
                )}
                {row.review && editing === row.suggestion_id && (
                  <>
                    {row.review.reply && (
                      <p className="suggestion-message">Previous reply · {row.review.reply}</p>
                    )}
                    <SuggestionReviewEditor
                      context={context}
                      identity={row.suggestion_id}
                      review={row.review}
                      guarded={page.guarded}
                      supportsOutcomes={page?.supports_outcomes === true}
                      onCancel={() => setEditing('')}
                      onSaved={() => {
                        setEditing('');
                        setPage(null);
                        seenRevision.current = submissionRevision;
                        void read(history);
                      }}
                      onAccessLost={() => {
                        seenRevision.current = submissionRevision;
                        setEditing('');
                        setPage(null);
                        setManualCopy('');
                        setError('Your sign-in cannot update the suggestions inbox.');
                        void onAccessChanged();
                      }}
                    />
                  </>
                )}
              </li>
            ))}
          </ol>
          {(history.length > 0 || page.next_before_id) && (
            <nav aria-label="Suggestion pages" className="suggestion-pages">
              <button
                className="settings-button"
                disabled={loading || !!editing || !history.length}
                onClick={() => void read(history.slice(0, -1))}
              >
                <ChevronLeft size={15} /> Newer
              </button>
              <span>Page {history.length + 1}</span>
              <button
                className="settings-button"
                disabled={loading || !!editing || !page.next_before_id}
                onClick={() => {
                  if (page.next_before_id) void read([...history, page.next_before_id]);
                }}
              >
                Older <ChevronRight size={15} />
              </button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
