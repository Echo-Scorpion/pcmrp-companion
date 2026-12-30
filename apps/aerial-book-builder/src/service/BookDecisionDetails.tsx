import { useEffect, useState } from 'react';
import type { BookForces, BookUnits } from './generated/types.gen';
import { readBookInspection, type BookOrigin } from './bookInspection';
import BookSectionsReview from './BookSectionsReview';
import BookChecklistDraft from './BookChecklistDraft';
import type { OpenChecklist } from './bookChecklistSections';

type Evidence = BookUnits | BookForces;
type Request = BookOrigin & { kind: Evidence['kind'] };

// Read one immutable review across pages. Do not describe an assignment or
// count exceptions as complete when a later page cannot be verified.
async function readDetails(request: Request, signal: AbortSignal) {
  const first = await readBookInspection({ ...request, signal }, { kind: request.kind });
  if (first.kind === 'changes' || first.total > 10000) throw new Error('Selection unavailable.');
  let count = first.kind === 'units' ? first.units.length : first.rows.length;
  while (count < first.total) {
    const page = await readBookInspection(
      { ...request, signal },
      { kind: request.kind, offset: count },
    );
    if (page.total !== first.total) throw new Error('Review size changed.');
    if (first.kind === 'units' && page.kind === 'units') count = first.units.push(...page.units);
    else if (first.kind === 'forces' && page.kind === 'forces')
      count = first.rows.push(...page.rows);
    else throw new Error('Different review returned.');
  }
  return first;
}

const effects = {
  added: 'Added by Force WO',
  needed: 'Already needed',
  excluded: 'Excluded by assembly or type settings',
  unmatched: 'No matching part in this Book',
};

function ForceImpact({ details }: { details: BookForces }) {
  const [limit, setLimit] = useState(50);
  if (!details.total)
    return (
      <p>
        No forced Work Orders in this review. Use Force WO on a component to include an eligible
        packet even at zero net need.
      </p>
    );
  return (
    <>
      <p className="book-inspect-summary">
        <strong>{details.added} added</strong> · {details.needed} already needed
        {details.total > details.added + details.needed &&
          ' · ' + (details.total - details.added - details.needed) + ' excluded or unmatched'}
      </p>
      <p>
        Additional planned demand stays at 0. Each eligible path can print its own Work Order, even
        when the part is used more than once.
      </p>
      <div className="book-check-list" role="region" aria-label="Forced packet paths" tabIndex={0}>
        {details.rows.slice(0, limit).map((row, index) => (
          <div className="book-check-line" key={index}>
            <div>
              <strong>{row.part_number}</strong>
              {row.packet !== null && (
                <span>
                  Packet {row.packet}
                  {row.work_order !== null && ' · Work Order ' + row.work_order}
                </span>
              )}
            </div>
            <div>
              <strong>{effects[row.effect]}</strong>
              {row.net_needed !== null && <span>Net need {row.net_needed}</span>}
            </div>
            <span>{row.route.join(' / ')}</span>
          </div>
        ))}
        {limit < details.total && (
          <button className="book-text-btn" type="button" onClick={() => setLimit(limit + 50)}>
            Show more paths ({limit} of {details.total})
          </button>
        )}
      </div>
    </>
  );
}

export default function BookDecisionDetails(
  props: Request & { preview: boolean; openOriginal?: OpenChecklist },
) {
  const [request] = useState(props);
  const [attempt, setAttempt] = useState(0);
  const [details, setDetails] = useState<Evidence | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readDetails(request, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setDetails(result);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [request, attempt]);

  if (failed)
    return (
      <p role="status">
        The saved details are unavailable. The Book remains unchanged.{' '}
        <button
          type="button"
          className="book-text-btn"
          onClick={() => {
            setFailed(false);
            setAttempt(attempt + 1);
          }}
        >
          Retry details
        </button>
      </p>
    );
  if (!details) return <p role="status">Reading the saved review…</p>;
  if (details.kind === 'forces') return <ForceImpact details={details} />;
  if (props.preview)
    return (
      <BookChecklistDraft book={request.book} details={details} openOriginal={props.openOriginal} />
    );
  return <BookSectionsReview book={request.book} details={details} />;
}
