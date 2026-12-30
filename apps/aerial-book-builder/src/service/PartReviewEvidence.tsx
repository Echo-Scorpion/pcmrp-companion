import { useId, useRef, useState } from 'react';
import type { PartDecision, PartEvidence, PartMasterFields } from './generated/types.gen';
import { quantityReview } from './partReviewState';
import './partReview.css';

const reason = {
  reference: 'Supplier reference',
  description: 'Matching description',
  similar: 'Similar description',
  candidate: 'Possible match',
};
const kind = {
  balance: 'Stock',
  demand: 'Demand',
  supply: 'Supply',
  parent: 'Live BOM',
  draft: 'Saved BOM',
};

export function PartReviewEvidence({
  review,
  before,
  proposed,
  documents,
  decision = review,
  onChange,
  disabled,
  refresh,
}: {
  review: PartEvidence;
  before?: PartMasterFields | null;
  proposed: PartMasterFields;
  documents?: Record<string, string>;
  decision?: PartDecision;
  onChange?: (updated: PartDecision) => void;
  disabled?: boolean;
  refresh?: () => void;
}) {
  const { confirmed, missingSource, remaining } = quantityReview(review, decision);
  const [filtered, setFiltered] = useState<string>();
  const remainingOnly = !!onChange && filtered === review.digest;
  const list = useRef<HTMLUListElement>(null);
  const resolution = useRef<HTMLTextAreaElement>(null);
  const quantityId = useId();
  const identity =
    !!before && (before.unit !== proposed.unit || before.part_kind !== proposed.part_kind);
  if (!review.total_matches && !identity && !review.impacts.length) return null;
  function toggle(id: string) {
    if (confirmed.has(id)) confirmed.delete(id);
    else {
      confirmed.add(id);
      if (remainingOnly) {
        // Keep the keyboard in the review as the confirmed row leaves the screen.
        const next = list.current?.querySelector<HTMLInputElement>('input:enabled:not(:checked)');
        (next ?? resolution.current)?.focus();
      }
    }
    onChange?.({ ...decision, confirmed: [...confirmed] });
  }
  return (
    <section className="part-evidence" aria-label="Part comparison">
      {!!review.total_matches && (
        <>
          <h3>Possible duplicates · {review.total_matches}</h3>
          {review.total_matches > review.matches.length && (
            <p>
              Showing the {review.matches.length} closest candidates. Refine the description to
              narrow the list.
            </p>
          )}
          <ul aria-label="Matching parts" tabIndex={0}>
            {review.matches.map((match) => (
              <li key={match.part_number + '-' + match.status}>
                <strong>{match.part_number}</strong> · {match.description} ·{' '}
                {match.unit || 'Unit unknown'}
                <small>
                  {reason[match.match]} · {match.status}
                </small>
              </li>
            ))}
          </ul>
          {onChange ? (
            <label>
              Why is this a distinct part?
              <textarea
                rows={2}
                maxLength={2000}
                required
                value={decision.distinction ?? ''}
                disabled={disabled}
                onChange={(e) => onChange({ ...decision, distinction: e.target.value })}
              />
              <small>
                Cancel to inspect an existing number in Parts. Saving keeps each record separate.
              </small>
            </label>
          ) : (
            <p>
              <strong>Distinct part</strong> · {review.distinction || 'Review required'}
            </p>
          )}
        </>
      )}
      {identity && (
        <>
          <h3>Affected quantities · {review.impacts.length}</h3>
          <p>
            Stock unit {before.unit || 'unknown'} → {proposed.unit || 'unknown'} ·{' '}
            {before.part_kind === 'A' ? 'Assembly' : 'Part'} →{' '}
            {proposed.part_kind === 'A' ? 'Assembly' : 'Part'}
          </p>
          {before.part_kind !== proposed.part_kind && (
            <p>
              {proposed.part_kind === 'A'
                ? 'Planning can expand this BOM after release.'
                : 'Planning will stop expanding this BOM. Existing component records remain on file.'}
            </p>
          )}
          {review.impacts.length === 0 && <p>No affected quantities found in this capture.</p>}
        </>
      )}
      {!!review.impacts.length && (
        <>
          {onChange && (
            <p>
              Existing numbers stay unchanged. Confirm a row only if the same quantity will remain
              valid. Correct incompatible records at source and refresh before submission.
            </p>
          )}
          {onChange && (
            <div className="part-evidence-progress">
              <span role="status">
                {confirmed.size} of {review.impacts.length} confirmed.
                {!!missingSource &&
                  ` Check source records for ${missingSource} unresolved ${missingSource === 1 ? 'row' : 'rows'}.`}
                {!remaining &&
                  !decision.resolution?.trim() &&
                  ' Describe your checks below to finish.'}
              </span>
              {review.impacts.length > 5 && (
                <button
                  type="button"
                  className="settings-button"
                  aria-controls={quantityId}
                  aria-pressed={remainingOnly}
                  disabled={disabled}
                  onClick={() => setFiltered(remainingOnly ? undefined : review.digest)}
                >
                  Show remaining only
                </button>
              )}
            </div>
          )}
          <ul
            aria-label="Affected quantities"
            id={quantityId}
            ref={list}
            tabIndex={0}
            data-remaining-only={remainingOnly}
          >
            {review.impacts.map((row, index) => {
              const order = documents?.[row.id];
              const amountId = quantityId + '-amount-' + index;
              return (
                <li key={row.id} data-confirmed={confirmed.has(row.id)}>
                  <span>
                    {kind[row.kind]} · {order && order + ' · '}
                    {row.label}
                  </span>
                  <strong id={amountId}>
                    {row.quantity ?? 'Unknown'} {row.unit || 'unit unknown'}
                    {row.stock_quantity != null &&
                      ' · ' +
                        row.stock_quantity +
                        ' ' +
                        (before?.unit || 'stock units') +
                        ' open in stock units'}
                  </strong>
                  {row.unresolved ? (
                    <small>Unresolved · {row.unresolved}</small>
                  ) : onChange ? (
                    <label className="part-evidence-check">
                      <input
                        type="checkbox"
                        checked={confirmed.has(row.id)}
                        aria-label={'Confirm unchanged quantity for ' + row.label}
                        aria-describedby={amountId}
                        onChange={() => toggle(row.id)}
                        disabled={disabled}
                      />
                      Valid unchanged
                    </label>
                  ) : (
                    <small>{confirmed.has(row.id) ? 'Confirmed unchanged' : 'Unresolved'}</small>
                  )}
                </li>
              );
            })}
          </ul>
          {onChange ? (
            <label>
              How were the affected quantities checked?
              <textarea
                ref={resolution}
                rows={2}
                disabled={disabled}
                value={decision.resolution ?? ''}
                maxLength={2000}
                onChange={(e) => onChange({ ...decision, resolution: e.target.value })}
              />
              <small>Required for submission. You can save unresolved work as a Preliminary.</small>
            </label>
          ) : (
            <p>
              <strong>Quantity review</strong> · {review.resolution || 'Unresolved'}
            </p>
          )}
        </>
      )}
      {refresh && (
        <button type="button" className="settings-button" onClick={refresh} disabled={disabled}>
          Refresh comparison
        </button>
      )}
    </section>
  );
}
