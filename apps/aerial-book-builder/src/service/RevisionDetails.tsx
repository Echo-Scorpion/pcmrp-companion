import type { ProcedureResponse } from './generated/types.gen';
import { instructionLabels } from './instructionLabels';
import { revisionDates } from './revisionDates';

export function RevisionDetails({
  detail,
  language,
  supervise = false,
}: {
  detail: ProcedureResponse;
  language: string;
  supervise?: boolean;
}) {
  const labels = instructionLabels(language);
  const signers = supervise
    ? detail.reviews
        .filter(
          (item) =>
            (item.decision === 'approved' || item.decision === 'reviewing') && item.reviewer_name,
        )
        .map((item) => item.reviewer_name)
    : [];
  return (
    <div className="lean-stack tight sop-revision-details">
      <small lang={labels.locale}>{revisionDates(detail, language)}</small>
      {!!signers.length && (
        <small lang={labels.locale}>
          {labels.signers} · <bdi>{signers.join(', ')}</bdi>
        </small>
      )}
      {detail.selected.revision_note && (
        <span dir="auto" lang={detail.content.language}>
          {detail.selected.revision_note}
        </span>
      )}
    </div>
  );
}
