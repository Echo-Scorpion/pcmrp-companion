import { useEffect, useSyncExternalStore } from 'react';
import { sameContext } from './client';
import type { PolicySessionState } from './policySession';
import { canRetryReport, occupiesGeneration, ReportSession } from './reportSession';
import { ReportPdf } from './ReportPdf';

export function ReportPanel({
  session,
  connection,
}: {
  session: ReportSession;
  connection: PolicySessionState;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => session.start(), [session]);
  const paused =
    !connection.online ||
    state.busy ||
    state.storageError ||
    state.pending.length > 0 ||
    state.reports.some(({ report }) => occupiesGeneration(report));
  return (
    <section className="pilot-panel pilot-reports" aria-labelledby="reports-heading">
      <div className="pilot-report-header">
        <div>
          <h2 id="reports-heading">Captured Reports</h2>
          <p className="pilot-muted">
            Each Report keeps the policy revision used to prepare it, even after the default
            changes.
          </p>
        </div>
        <button
          className="pilot-button"
          type="button"
          disabled={paused || !connection.policy}
          onClick={() => {
            void session.prepare();
          }}
        >
          Prepare Report
        </button>
      </div>
      {state.message && (
        <p className="pilot-message" role="status" data-testid="report-message">
          {state.message}
        </p>
      )}
      {state.pending.map((command) => (
        <div className="pilot-report-recovery" key={command.id}>
          <strong>
            Unconfirmed {command.body.kind === 'prepare' ? 'preparation' : 'generation retry'}
          </strong>
          <p>
            The original request is retained. Recovering it may submit the work if it was not
            accepted earlier.
          </p>
          {!sameContext(command.body.expected_context, connection.context) &&
            connection.context && (
              <p>Sign in with the Windows account that created this request to recover it.</p>
            )}
          <button
            type="button"
            className="pilot-button"
            disabled={
              !connection.online ||
              state.busy ||
              state.storageError ||
              !sameContext(command.body.expected_context, connection.context)
            }
            onClick={() => {
              void session.recover(command.id);
            }}
          >
            Recover original Report request
          </button>
        </div>
      ))}
      {state.reports.length === 0 ? (
        <p className="pilot-empty">No Reports retained on this device yet.</p>
      ) : (
        <ul className="pilot-report-list">
          {state.reports.map(({ report, at }) => (
            <li key={report.report_id}>
              <div className="pilot-report-header">
                <div>
                  <h3>
                    Policy revision {report.policy_revision}{' '}
                    <span className="pilot-report-status">{report.state}</span>
                  </h3>
                  <p className="pilot-muted">
                    Last confirmed: <time dateTime={at}>{new Date(at).toLocaleString()}</time>
                  </p>
                  <code>{report.report_id}</code>
                </div>
                <div className="pilot-report-actions">
                  <button
                    className="pilot-button"
                    type="button"
                    disabled={!connection.online}
                    onClick={() => {
                      void session.refresh(report.report_id);
                    }}
                  >
                    Refresh status
                  </button>
                  {canRetryReport(report) && (
                    <button
                      className="pilot-button"
                      type="button"
                      disabled={paused}
                      onClick={() => {
                        void session.retryGeneration(report.report_id);
                      }}
                    >
                      Retry generation
                    </button>
                  )}
                </div>
              </div>
              {state.refreshFailures.includes(report.report_id) && (
                <p className="pilot-message" role="status">
                  Report status could not be refreshed. The last confirmed status is retained.
                </p>
              )}
              {report.state === 'uncertain' && (
                <p className="pilot-conflict">
                  Rendering stopped without verified cleanup. Another attempt stays blocked until
                  cleanup is confirmed.
                </p>
              )}
              {report.state === 'failed' && (
                <p className="pilot-muted">
                  {report.error === 'worker_lost' || report.error === 'cleanup_unverified'
                    ? 'The previous generation was interrupted. Process cleanup is now verified.'
                    : report.error === 'deadline_exceeded'
                      ? 'Rendering exceeded its time limit.'
                      : report.error === 'invalid_artifact'
                        ? 'The generated PDF did not pass validation.'
                        : 'Rendering failed.'}{' '}
                  {canRetryReport(report)
                    ? 'An explicit retry uses the same captured inputs.'
                    : 'Cleanup must be confirmed before another attempt.'}
                </p>
              )}
              {report.state === 'completed' && (
                <ReportPdf reportId={report.report_id} online={connection.online} />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
