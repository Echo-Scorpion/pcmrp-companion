import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { sameContext } from '../lib/remoteProtocol';
import { listMySuggestions } from './client';
import type { MySuggestionsResponse, ServiceContext } from './generated/types.gen';
import { readSuggestionPage, reviewLabels, reviewTime, validHistory } from './suggestionStatus';

export function MySuggestions({
  context: { actor_sid, instance_id },
  onBack,
  onAccessChanged,
}: {
  context: ServiceContext;
  onBack: () => void;
  onAccessChanged: () => Promise<void>;
}) {
  const [page, setPage] = useState<MySuggestionsResponse | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const read = useCallback(
    async (pages: string[]) => {
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      setError('');
      setPage(null);
      const context = { actor_sid, instance_id };
      const before = pages.at(-1);
      try {
        const { reply } = await readSuggestionPage(
          (options) =>
            listMySuggestions({
              body: { expected_context: context, before_id: before ?? null, limit: 10, ...options },
              headers: { 'X-PCMRP-Contract': 'companion-v1' },
              signal: controller.signal,
            }),
          controller.signal,
        );
        const { data, response } = reply;
        if (controller.signal.aborted) return;
        if (
          [401, 403, 409].includes(response?.status ?? 0) ||
          (data && !sameContext(data.context, context))
        ) {
          setError('Unable to verify your sign-in. Check access before trying again.');
          void onAccessChanged();
          return;
        }
        if (
          response?.status !== 200 ||
          data?.contract !== 'companion-v1' ||
          !validHistory(data, before)
        )
          throw new Error();
        setHistory(pages);
        setPage(data);
      } catch {
        if (!controller.signal.aborted)
          setError('Could not load your suggestions. Check your connection and refresh.');
      }
    },
    [actor_sid, instance_id, onAccessChanged],
  );
  useEffect(() => {
    void read([]);
    return () => pending.current?.abort();
  }, [read]);
  return (
    <section aria-label="My suggestions">
      <div className="suggestion-entry-head">
        <button type="button" className="settings-button" autoFocus onClick={onBack}>
          Back to suggestion
        </button>
        <button type="button" className="settings-button" onClick={() => void read([])}>
          <RefreshCw size={14} aria-hidden="true" /> Refresh
        </button>
      </div>
      <h3>My suggestions</h3>
      {error && (
        <p className="settings-notice" role="alert">
          {error}
        </p>
      )}
      {!error && !page && <p role="status">Loading your suggestions…</p>}
      {page && !page.suggestions.length && <p>No suggestions from this sign-in yet.</p>}
      <ol className="suggestion-list">
        {page?.suggestions.map((item) => (
          <li key={item.suggestion_id}>
            <strong>
              #{item.suggestion_id} · {reviewLabels[item.history[0]?.state ?? 'received']}
            </strong>
            <p className="suggestion-message">{item.message}</p>
            <p className="suggestion-byline">
              Received · {reviewTime.format(new Date(item.submitted_at))}
            </p>
            {!!item.history.length && (
              <div className="suggestion-history">
                {item.history.length === 10 && <p>Latest 10 updates</p>}
                {item.history.map((event, index) => (
                  <div key={index}>
                    <p className="suggestion-byline">
                      {reviewLabels[event.state]} · {reviewTime.format(new Date(event.updated_at))}
                    </p>
                    {event.reply && <p className="suggestion-message">{event.reply}</p>}
                  </div>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
      {page && (!!history.length || page.next_before_id) && (
        <nav className="suggestion-pages" aria-label="My suggestion pages">
          <button
            type="button"
            className="settings-button"
            disabled={!history.length}
            onClick={() => void read(history.slice(0, -1))}
          >
            Newer
          </button>
          <span>Page {history.length + 1}</span>
          <button
            type="button"
            className="settings-button"
            disabled={!page.next_before_id}
            onClick={() => page.next_before_id && void read([...history, page.next_before_id])}
          >
            Older
          </button>
        </nav>
      )}
    </section>
  );
}
