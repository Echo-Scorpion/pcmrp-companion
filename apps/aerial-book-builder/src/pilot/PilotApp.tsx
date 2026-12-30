import { useEffect, useState, useSyncExternalStore } from 'react';
import type { PolicyView } from './generated/types.gen';
import { PolicySession } from './policySession';
import { sameContext } from './client';
import { InventoryAreas } from './InventoryAreas';
import { ReportPanel } from './ReportPanel';
import { ReportSession } from './reportSession';
import './pilot.css';

export default function PilotApp({ instanceId }: { instanceId: string | null }) {
  return (
    <main className="pilot-app">
      <div className="pilot-shell">
        <header className="pilot-header">
          <div>
            <p className="pilot-eyebrow">PCMRP Companion · Isolated pilot</p>
            <h1>Production lead time</h1>
            <p>Shared policy and captured Reports for the synthetic trial.</p>
          </div>
          <span className="pilot-badge">Test data</span>
        </header>
        {instanceId ? (
          <EnrolledPolicy instanceId={instanceId} />
        ) : (
          <section className="pilot-panel" aria-labelledby="enrollment-heading">
            <h2 id="enrollment-heading">Pilot setup is incomplete</h2>
            <p>This device needs the prepared pilot enrollment before it can connect.</p>
          </section>
        )}
      </div>
    </main>
  );
}

function EnrolledPolicy({ instanceId }: { instanceId: string }) {
  const [services] = useState(() => {
    try {
      const storage = window.localStorage;
      const policy = new PolicySession(instanceId, storage);
      return {
        policy,
        storage,
        reports: new ReportSession(instanceId, storage, policy.getSnapshot),
      };
    } catch {
      return null;
    }
  });
  if (!services)
    return (
      <section className="pilot-panel" role="alert">
        <h2>Device recovery storage is unavailable</h2>
        <p>Close and reopen the pilot after storage access is restored. Changes are paused.</p>
      </section>
    );
  return (
    <ConnectedPolicy
      session={services.policy}
      storage={services.storage}
      reports={services.reports}
      instanceId={instanceId}
    />
  );
}

function ConnectedPolicy({
  session,
  storage,
  instanceId,
  reports,
}: {
  session: PolicySession;
  storage: Storage;
  instanceId: string;
  reports: ReportSession;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => session.start(), [session]);
  const paused = !state.online || state.busy || state.storageError || state.pending.length > 0;
  return (
    <>
      <section className="pilot-connection" aria-label="Service connection">
        <div>
          <strong>
            {state.online
              ? 'Connected'
              : state.policy
                ? 'Offline · cached read'
                : state.checked
                  ? 'Service unavailable'
                  : 'Connecting…'}
          </strong>
          <p>
            {state.online
              ? 'Changes are checked against the service revision.'
              : 'Changes and Report generation are paused.'}
          </p>
          {state.observedAt && (
            <p>
              Last confirmed read:{' '}
              <time dateTime={state.observedAt}>{new Date(state.observedAt).toLocaleString()}</time>
            </p>
          )}
        </div>
        <button
          className="pilot-button"
          type="button"
          onClick={() => {
            void session.refresh();
          }}
        >
          Refresh connection
        </button>
      </section>
      <div className="pilot-grid">
        <section className="pilot-panel" aria-labelledby="current-heading">
          <h2 id="current-heading">Current default</h2>
          {state.policy ? (
            <>
              <p className="pilot-value">
                <span data-testid="current-days">{state.policy.days}</span> <span>days</span>
              </p>
              <dl className="pilot-facts">
                <div>
                  <dt>Classification</dt>
                  <dd>{state.policy.classification}</dd>
                </div>
                <div>
                  <dt>Revision</dt>
                  <dd data-testid="current-revision">{state.policy.revision}</dd>
                </div>
              </dl>
              <p className="pilot-muted">
                The trial part has no part override or positive PCMRP lead time, so Planning uses
                this default.
              </p>
            </>
          ) : (
            <p>Waiting for an authorized policy read.</p>
          )}
        </section>
        {state.policy && <PolicyEditor policy={state.policy} session={session} paused={paused} />}
      </div>
      {state.message && (
        <p className="pilot-message" role="status">
          {state.message}
        </p>
      )}
      {state.pending.length > 0 && (
        <section className="pilot-panel pilot-recovery" aria-labelledby="recovery-heading">
          <h2 id="recovery-heading">Unconfirmed changes</h2>
          <p>
            A response was not confirmed. Retrying uses the original command and may apply it if it
            was not committed earlier.
          </p>
          <ul>
            {state.pending.map((command) => (
              <li key={command.id}>
                <div>
                  <strong>{command.body.days} days</strong> · based on revision{' '}
                  {command.body.expected_revision}
                  <br />
                  <code>{command.id}</code>
                  {state.context && !sameContext(state.context, command.body.expected_context) && (
                    <p>Sign in with the Windows account that created this command to retry it.</p>
                  )}
                </div>
                <button
                  className="pilot-button"
                  type="button"
                  disabled={
                    !state.online ||
                    state.busy ||
                    state.storageError ||
                    !sameContext(state.context, command.body.expected_context)
                  }
                  onClick={() => {
                    void session.retry(command.id);
                  }}
                >
                  Retry original command
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {state.online && state.context && (
        <InventoryAreas key={state.context.actor_sid} context={state.context} storage={storage} />
      )}
      <ReportPanel session={reports} connection={state} />
      <footer className="pilot-footer">
        Isolated policy trial · Instance <code>{instanceId}</code>
      </footer>
    </>
  );
}

function PolicyEditor({
  policy,
  session,
  paused,
}: {
  policy: PolicyView;
  session: PolicySession;
  paused: boolean;
}) {
  // Mount once with the first displayed revision. Incoming reads preserve both
  // the draft and its original comparison base until the person changes it.
  const [draft, setDraft] = useState({ days: String(policy.days), revision: policy.revision });
  const valid = /^(0|[1-9][0-9]{0,3})$/.test(draft.days) && Number(draft.days) <= 3650;
  const changed = draft.revision !== policy.revision;
  return (
    <section className="pilot-panel" aria-labelledby="edit-heading">
      <h2 id="edit-heading">Change the default</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!paused && valid) void session.change(Number(draft.days), draft.revision);
        }}
      >
        <label htmlFor="pilot-days">Lead time in days</label>
        <input
          id="pilot-days"
          type="text"
          inputMode="numeric"
          value={draft.days}
          maxLength={4}
          aria-describedby="days-help"
          aria-invalid={!valid}
          onChange={(event) => setDraft({ ...draft, days: event.target.value })}
        />
        <p id="days-help" className="pilot-muted">
          Enter a whole number from 0 to 3,650.
        </p>
        <p>
          Editing revision <strong>{draft.revision}</strong>
        </p>
        {changed && (
          <div className="pilot-conflict">
            <p>
              The current policy is revision {policy.revision}. Your draft is preserved. Applying it
              now will check its original revision.
            </p>
            <button
              type="button"
              className="pilot-link"
              onClick={() => setDraft({ ...draft, revision: policy.revision })}
            >
              Use current revision with my draft
            </button>
          </div>
        )}
        <button type="submit" className="pilot-button pilot-primary" disabled={paused || !valid}>
          Apply change
        </button>
      </form>
    </section>
  );
}
