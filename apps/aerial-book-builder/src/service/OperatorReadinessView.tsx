import { useState } from 'react';
import { readOperatorReadiness } from './client';
import type {
  OperatorExercise,
  OperatorReadinessResponse,
  ServiceContext,
} from './generated/types.gen';
import type { InventorySession } from './inventorySession';
import { coverage, packages, readiness } from './operatorReadiness';
import { reviewHeaders, useReviewEvidence } from './reviewEvidence';

function date(value: string) {
  return <time dateTime={value}>{value.slice(0, 19).replace('T', ' ')} UTC</time>;
}
function exercise(value: OperatorExercise | null) {
  if (!value) return 'Unknown';
  return (
    <>
      {value.scope === 'isolated' ? 'Isolated exercise' : 'Operational recovery'} ·{' '}
      {date(value.completed_at)}
      <p>{value.coverage.map((layer) => coverage[layer]).join(' · ')}</p>
    </>
  );
}
export function ReadinessFacts({ result }: { result: OperatorReadinessResponse }) {
  const { backup } = result;
  return (
    <>
      <p role="status">
        {result.recorded_at ? (
          <>Evidence recorded {date(result.recorded_at)}</>
        ) : (
          'No reviewed evidence is available for this service.'
        )}
      </p>
      <dl className="operator-facts">
        <dt>Last verified management upload</dt>
        <dd>
          {backup ? (
            <>
              {packages[backup.kind]} · {date(backup.uploaded_at)}
              <p>Captured {date(backup.captured_at)}</p>
            </>
          ) : (
            'Unknown'
          )}
        </dd>
        <dt>Last verified Companion restore</dt>
        <dd>{exercise(result.restore)}</dd>
        <dt>Independent source backup</dt>
        <dd>{result.source_backup_at ? date(result.source_backup_at) : 'Unknown'}</dd>
        <dt>Independent source restore</dt>
        <dd>{exercise(result.source_restore)}</dd>
      </dl>
      <p>
        Only the latest reviewed records provided to this service are shown. An unknown result means
        no matching evidence was verified.
      </p>
    </>
  );
}
function request(expected_context: ServiceContext, signal: AbortSignal) {
  return readOperatorReadiness({ headers: reviewHeaders, body: { expected_context }, signal });
}
type Props = { session: InventorySession; context: ServiceContext };
function ReadinessQuery({ session, context }: Props) {
  const { data, failed } = useReviewEvidence(session, context, request, readiness);
  if (failed)
    return (
      <p role="alert">
        Recovery records could not be checked. Verify administrator access and your connection.
      </p>
    );
  if (!data) return <p role="status">Checking reviewed recovery evidence…</p>;
  return <ReadinessFacts result={data} />;
}

export default function OperatorReadinessView(props: Props) {
  const [attempt, setAttempt] = useState(0);
  return (
    <>
      <div className="operator-head">
        <h3>Recovery readiness</h3>
        <button
          type="button"
          className="settings-button"
          onClick={() => setAttempt((count) => count + 1)}
        >
          Refresh evidence
        </button>
      </div>
      <ReadinessQuery key={attempt} {...props} />
      <details className="operator-guidance">
        <summary>How to interpret these checks</summary>
        <p>
          A single package can be recent while the restore chain is incomplete. Confirm the recovery
          point and coverage with the backup owner before relying on it.
        </p>
        <p>
          An isolated exercise checks only its listed areas. A source publication in Companion
          cannot prove the independent pc/MRP backup or restore.
        </p>
        <p>
          Use the approved Management backup alerts guide for notification checks. Alert delivery
          and release checks provide no restore evidence.
        </p>
      </details>
    </>
  );
}
