import { useEffect, useReducer, useRef } from 'react';
import { bookCaptureTime, checkBookAccess } from './bookBasis';
import { readLibraryStatus } from './client';
import { drawingBasis, drawingCheck, initialDrawingCheck } from './decisionBasis';
import type { BookWorkResponse } from './generated/types.gen';
import { validLibraryStatus } from './librarySession';
import { sourceCheckText, useSourceCheck } from './sourceCheck';
import './decisionBasis.css';

const drawingText = {
  matched: 'Drawings match the checked publication',
  changed: 'Different drawing set published · Review a new Book',
  unknown: 'Drawing set unverified',
  absent: 'No drawing set used',
};

export function BookDeliveryReadiness({
  book,
  active,
  deny,
}: {
  book: BookWorkResponse;
  active: boolean;
  deny: () => void;
}) {
  const source = useSourceCheck(book.context, book.generation_id);
  const [{ published, state }, update] = useReducer(drawingCheck, initialDrawingCheck);
  const current = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
      update('leave');
    },
    [active],
  );
  const reviewed = book.reviewed;
  if (!reviewed) return null;
  async function check() {
    if (!active || current.current) return;
    const task = new AbortController();
    current.current = task;
    update('reading');
    try {
      const reply = await readLibraryStatus({
        headers: { 'X-PCMRP-Contract': 'companion-v1' },
        body: {},
        signal: task.signal,
      });
      if (task.signal.aborted) return;
      checkBookAccess(reply, book.context, () => {
        update('denied');
        deny();
      });
      if (!reply.response?.ok || !validLibraryStatus(reply.data, book.context.instance_id)) {
        update('failed');
        return;
      }
      update(reply.data);
    } catch {
      if (!task.signal.aborted) update('failed');
    } finally {
      if (current.current === task) current.current = null;
    }
  }
  const status = drawingBasis(reviewed.library, published);
  const missing = Array.isArray(reviewed.missing_drawings)
    ? reviewed.missing_drawings.length
    : null;
  const problems = Array.isArray(reviewed.drawing_problems)
    ? reviewed.drawing_problems.length
    : null;
  const date = bookCaptureTime(published?.observed_at);
  const captured = bookCaptureTime(reviewed.source?.last_load);
  return (
    <div className="decision-basis">
      <details>
        <summary>
          <strong>Book readiness</strong>
          <span role="status">
            {state === 'reading'
              ? 'Reading the published drawing set…'
              : state === 'failed'
                ? 'Drawing check unavailable'
                : drawingText[status]}
            {date && state === 'idle' && ' · Observed ' + date}
            {missing === null ? ' · Missing count unknown' : missing > 0 && ' · Missing ' + missing}
            {problems === null
              ? ' · Problem count unknown'
              : problems > 0 && ' · Problems ' + problems}
          </span>
        </summary>
        <p>
          Stock · {captured ? 'Captured ' + captured : 'Capture time unknown'}.{' '}
          {source ? sourceCheckText(source) : 'No matching stock check for this Book.'}
        </p>
        <p>
          {reviewed.library === undefined ? 'The service did not identify the reviewed set. ' : ''}
          {published && !published.generation_id
            ? 'There is no published drawing set to compare. '
            : ''}
          {state !== 'idle' && date && 'Last known publication observed ' + date + '. '}
          Checking compares saved sets only. It cannot verify changes since publication or correct
          missing drawings.
        </p>
      </details>
      {reviewed.library && (
        <button
          type="button"
          className="book-btn"
          disabled={!active || state === 'reading'}
          onClick={check}
        >
          Check drawings
        </button>
      )}
    </div>
  );
}
