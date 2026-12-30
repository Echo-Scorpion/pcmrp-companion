import type { BinderHistory } from './generated/types.gen';
import { findings, reprintReasons, type PacketPages } from './binderReview';

export function BinderEntries({
  history,
  pages,
}: {
  history: BinderHistory;
  pages: PacketPages[];
}) {
  if (!history.checks.length) return <p>No physical checks recorded for this submission.</p>;
  return (
    <ol aria-label="Recorded binder checks">
      {history.checks.map(({ revision, recorded_at, check }) => (
        <li key={revision}>
          <strong>
            {check.packet}. {pages[check.packet - 1].name} · {findings[check.finding]}
          </strong>
          {check.missing_pages && <span>Missing pages {check.missing_pages}</span>}
          {check.reprint_reason && (
            <span>Reprint requested · {reprintReasons[check.reprint_reason]}</span>
          )}
          <span>
            Checked by {check.checker} · Recorded{' '}
            <time dateTime={recorded_at}>{new Date(recorded_at).toLocaleString()}</time> · Entry{' '}
            {revision}
          </span>
        </li>
      ))}
    </ol>
  );
}
