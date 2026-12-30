import { AlertTriangle } from 'lucide-react';
import { PartNumberLink, PartNumberList } from './PartNumberLink';
import type { BookPreparationView, IndividualProblem } from './generated/types.gen';
import { bookCaptureTime } from './bookBasis';

const problemReason: Record<IndividualProblem['reason'], string> = {
  root_unavailable: 'Drawing library unavailable',
  no_association: 'No drawing linked',
  custom_file_missing: 'Selected drawing missing',
  file_missing: 'Drawing file missing',
  unreadable_file: 'Drawing could not be read',
};

export function BookWarnings({
  reviewed,
  disabled,
  accepted,
  onAcceptance,
}: {
  reviewed: BookPreparationView;
  disabled: boolean;
  accepted: boolean;
  onAcceptance: (value: boolean) => void;
}) {
  if (!Array.isArray(reviewed.warning_ids))
    return (
      <p className="book-notice book-warning" role="alert">
        Warning list unavailable. Reopen this Book or prepare a new review before building.
      </p>
    );
  if (!reviewed.warning_ids.length) return null;
  const missing = Array.isArray(reviewed.missing_drawings) ? reviewed.missing_drawings : [];
  const problems = Array.isArray(reviewed.drawing_problems) ? reviewed.drawing_problems : [];
  const captured = bookCaptureTime(reviewed.source?.last_load);
  return (
    <div className="book-notice book-warning">
      <AlertTriangle size={18} aria-hidden="true" />
      <div>
        <h3>Review before building</h3>
        {reviewed.source?.is_stale && (
          <p>
            The snapshot had an old or unknown capture time when this Book was reviewed.
            {captured && ` Source captured ${captured}.`}
          </p>
        )}
        {reviewed.source?.offline && <p>The source was offline at preparation.</p>}
        {!reviewed.source?.offline &&
          !reviewed.source?.is_stale &&
          reviewed.warning_ids.includes(reviewed.preparation_id + ':source') && (
            <p>Source details unavailable for the saved warning.</p>
          )}
        {missing.length > 6 ? (
          <details className="book-missing-drawings">
            <summary>{missing.length} missing drawings</summary>
            <ul aria-label="Parts with missing drawings" tabIndex={0}>
              {missing.map((part, index) => (
                <li key={index}>
                  <PartNumberLink partNumber={part} />
                </li>
              ))}
            </ul>
          </details>
        ) : missing.length > 0 ? (
          <p>
            Missing drawings: <PartNumberList parts={missing} />
          </p>
        ) : null}
        {!!problems.length && (
          <details className="book-missing-drawings">
            <summary>
              {problems.length} {problems.length === 1 ? 'drawing problem' : 'drawing problems'}
            </summary>
            <ul aria-label="Drawing problems" tabIndex={0}>
              {problems.map((problem, index) => (
                <li key={index}>
                  <PartNumberLink partNumber={problem.part_number} /> ·{' '}
                  {problemReason[problem.reason] ?? 'Drawing unavailable'}
                </li>
              ))}
            </ul>
          </details>
        )}
        {!missing.length &&
          !problems.length &&
          reviewed.warning_ids.includes(reviewed.preparation_id + ':drawings') && (
            <p>Drawing details unavailable for the saved warning.</p>
          )}
        <label className="book-warning-accept">
          <input
            type="checkbox"
            disabled={disabled}
            checked={accepted}
            onChange={(event) => onAcceptance(event.target.checked)}
          />
          I accept these warnings
        </label>
      </div>
    </div>
  );
}
