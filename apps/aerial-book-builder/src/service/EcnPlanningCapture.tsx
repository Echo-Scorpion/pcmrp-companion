import type { EcnQueueItem } from './generated/types.gen';

function stamp(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function EcnPlanningCapture({ row }: { row: EcnQueueItem }) {
  if (row.status !== 'verified') return null;
  const capture = row.planning_capture;
  return (
    <section className="ecn-plan-receipt" aria-label="Planning visibility">
      <h3>Planning visibility</h3>
      {!capture ? (
        <p role="status">
          Verified in pc/MRP. No matching planning capture has been confirmed yet. Refresh the queue
          after Inventory updates.
        </p>
      ) : (
        <>
          <p>
            First matching capture ·{' '}
            <time dateTime={capture.captured_at}>{stamp(capture.captured_at)}</time>
          </p>
          <p>
            {capture.current_selection
              ? 'The current planning selection uses this capture.'
              : 'The planning selection has changed since this first match.'}
          </p>
          <details>
            <summary>
              First plan · {capture.planning_as_of} · policy {capture.policy_revision}
            </summary>
            <dl className="brq-metadata">
              <div>
                <dt>Plan confirmed</dt>
                <dd>{stamp(capture.observed_at)}</dd>
              </div>
              <div>
                <dt>Publication cursor</dt>
                <dd>{capture.cursor}</dd>
              </div>
              <div>
                <dt>Capture</dt>
                <dd>{capture.capture_id}</dd>
              </div>
              <div>
                <dt>Source generation</dt>
                <dd>{capture.generation_id}</dd>
              </div>
            </dl>
          </details>
        </>
      )}
    </section>
  );
}
