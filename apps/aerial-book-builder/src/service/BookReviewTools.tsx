import { useEffect, useId, useRef, useState } from 'react';
import { GitCompareArrows, ListChecks, GitFork, ClipboardList } from 'lucide-react';
import BookDecisionDetails from './BookDecisionDetails';
import type { OpenChecklist } from './bookChecklistSections';
import { compareBook, readBookInspection, type BookOrigin } from './bookInspection';
import type { BookChange, BookWorkResponse } from './generated/types.gen';
import './bookReview.css';

type Props = BookOrigin & {
  canInspect: boolean;
  disabled: boolean;
  openReview: (id: string) => void;
  openOriginal?: OpenChecklist;
};
type Comparison = Awaited<ReturnType<typeof compareBook>>;
type Tool = 'changes' | 'units' | 'forces' | 'drafts';
const tools = [
  { kind: 'units', label: 'Check sections', region: 'Section check', Icon: ListChecks },
  { kind: 'forces', label: 'Force WO impact', region: 'Forced Work Orders', Icon: GitFork },
  {
    kind: 'drafts',
    label: 'Checklist preview',
    region: 'Checklist revisions',
    Icon: ClipboardList,
  },
] as const;

function dateLabel(book: BookWorkResponse) {
  const source = book.reviewed?.source ?? book.delivery?.source;
  return `${book.business_date} · Policy ${book.policy_revision}${
    source?.offline ? ' · Offline source' : source?.is_stale ? ' · Older source' : ''
  }`;
}

function count(value: number, singular: string, plural = singular + 's') {
  return `${value} ${value === 1 ? singular : plural}`;
}

function value(text: string | null, row: BookChange) {
  if (text === null) return row.aspect === 'unknown' ? 'Unknown' : 'Not included';
  if (/^[a-f0-9]{64}$/.test(text))
    return (
      <details className="book-digest">
        <summary>
          <code>{text.slice(0, 12)}…</code>
        </summary>
        <code className="select-all">{text}</code>
      </details>
    );
  return text;
}

function Changes({ original, comparison }: { original: BookWorkResponse; comparison: Comparison }) {
  const { current, changes } = comparison;
  return (
    <>
      <p className="book-inspect-summary">
        <strong>{count(changes.drawings, 'drawing change')}</strong> ·{' '}
        <strong>{count(changes.quantities, 'quantity change')}</strong> ·{' '}
        {count(changes.changed_packets, 'changed packet')} ·{' '}
        {count(changes.unchanged_packets, 'unchanged packet')}
        {!!changes.unknown_packets && (
          <strong>
            {' '}
            ·{' '}
            {count(
              changes.unknown_packets,
              'packet with unknown inputs',
              'packets with unknown inputs',
            )}
          </strong>
        )}
      </p>
      <p>
        Saved {dateLabel(original)}. New review {dateLabel(current)}.
      </p>
      <p>
        Compare sections, packet choices, quantities, units, revisions, printed notes and retained
        files. Different SHA-256 values mean the content changed. The saved Book has not changed.
      </p>
      {changes.total === 0 ? (
        <strong>No changes in the compared inputs.</strong>
      ) : (
        <div
          className="book-check-list"
          tabIndex={0}
          role="region"
          aria-label="Changed Book inputs"
        >
          {changes.rows.map((row, index) => (
            <div className="book-inspect-diff" key={index}>
              <div>
                <strong>
                  {row.unit} · {row.label}
                </strong>
                <span>
                  Packet {row.packet} {row.route.length ? ' / ' + row.route.join(' / ') : ''}
                </span>
              </div>
              <div>
                <small>Saved</small>
                {value(row.previous, row)}
              </div>
              <div>
                <small>New review</small>
                {value(row.current, row)}
              </div>
            </div>
          ))}
        </div>
      )}
      <p>
        New preparation <code className="select-all">{current.job_id}</code>
      </p>
    </>
  );
}

export default function BookReviewTools({
  book,
  onAccessLost,
  canInspect,
  disabled,
  openReview,
  openOriginal,
}: Props) {
  const id = useId();
  const [active, setActive] = useState<Tool | null>(null);
  const [opened, setOpened] = useState<Set<Tool>>(() => new Set());
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const read = useRef<AbortController | null>(null);
  useEffect(() => () => read.current?.abort(), []);

  async function compare(more = false) {
    if (read.current) return;
    const controller = new AbortController();
    read.current = controller;
    const request = { book, onAccessLost, signal: controller.signal };
    setChecking(true);
    setFailed(false);
    if (!more) setComparison(null);
    try {
      if (more && comparison) {
        const { current, changes } = comparison;
        const next = await readBookInspection(request, {
          kind: 'changes',
          compare_to: current.job_id,
          offset: changes.rows.length,
        });
        if (next.kind !== 'changes' || next.total !== changes.total)
          throw new Error('Incomplete comparison.');
        if (!controller.signal.aborted)
          setComparison({ current, changes: { ...next, rows: [...changes.rows, ...next.rows] } });
      } else {
        const result = await compareBook(request);
        if (!controller.signal.aborted) setComparison(result);
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) {
        setChecking(false);
        read.current = null;
      }
    }
  }

  return (
    <div className="book-inspect">
      <div className="book-inspect-actions" role="group" aria-label="Review tools">
        {tools.map(({ kind, label, Icon }) => (
          <button
            type="button"
            className="book-btn book-btn-quiet"
            key={kind}
            disabled={!canInspect}
            aria-expanded={active === kind}
            aria-controls={id + kind}
            onClick={() => {
              setOpened((previous) => new Set(previous).add(kind));
              setActive(active === kind ? null : kind);
            }}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
          </button>
        ))}
        <button
          className="book-btn book-btn-quiet"
          type="button"
          disabled={!canInspect}
          aria-expanded={active === 'changes'}
          aria-controls={id + '-changes'}
          onClick={() => {
            if (active === 'changes') setActive(null);
            else {
              setActive('changes');
              if (!comparison && !checking && !failed) void compare();
            }
          }}
        >
          <GitCompareArrows aria-hidden="true" size={16} />
          Compare with current
        </button>
      </div>
      {tools.map(({ kind, region }) => (
        <section
          key={kind}
          className="book-inspect-panel"
          id={id + kind}
          aria-label={region}
          hidden={active !== kind}
        >
          {opened.has(kind) && (
            <BookDecisionDetails
              kind={kind === 'drafts' ? 'units' : kind}
              book={book}
              onAccessLost={onAccessLost}
              preview={kind === 'drafts'}
              openOriginal={openOriginal}
            />
          )}
        </section>
      ))}
      <section
        id={id + '-changes'}
        className="book-inspect-panel"
        hidden={active !== 'changes'}
        aria-label="Book comparison"
      >
        {checking && (
          <p role="status">
            {comparison
              ? 'Loading changes…'
              : 'Preparing a separate review with the saved choices…'}
          </p>
        )}
        {failed && (
          <p role="status">
            {comparison
              ? 'Further changes unavailable.'
              : 'Comparison unknown. Check the saved inputs and current source. The original Book is unchanged.'}
          </p>
        )}
        {comparison && <Changes original={book} comparison={comparison} />}
        <div className="book-inspect-actions">
          {comparison && comparison.changes.total > comparison.changes.rows.length && (
            <button
              className="book-btn"
              type="button"
              disabled={checking}
              onClick={() => void compare(true)}
            >
              More changes ({comparison.changes.rows.length} of {comparison.changes.total})
            </button>
          )}
          {comparison && (
            <button
              className="book-btn"
              type="button"
              disabled={disabled || checking}
              onClick={() => openReview(comparison.current.job_id)}
            >
              Open new review
            </button>
          )}
          {(failed || comparison) && (
            <button
              className="book-text-btn"
              type="button"
              disabled={checking}
              onClick={() => void compare()}
            >
              {comparison ? 'Compare again' : 'Retry comparison'}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
