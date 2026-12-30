import { useContext, useId, useLayoutEffect, useRef } from 'react';
import { DispatchDraftContext, useDispatchField } from './dispatchDraft';
import { QuantityFields } from './DispatchActions';
import { duration, millionths, statusText, validQuantity, when } from './dispatchFormat';
import type { DispatchSession, WorkAction } from './dispatchSession';
import type {
  DispatchCounts,
  DispatchEmployee,
  DispatchEntry,
  DispatchJob,
  DispatchLabor,
} from './generated/types.gen';

function counts(values: DispatchCounts) {
  return (
    (values.good ?? '0') +
    ' good · ' +
    (values.scrap ?? '0') +
    ' scrap · ' +
    (values.rework ?? '0') +
    ' rework'
  );
}

function describe(action: WorkAction) {
  switch (action.kind) {
    case 'start':
    case 'resume':
      return statusText(action.phase ?? 'run');
    case 'report':
    case 'finish':
      return counts(action);
    case 'assign':
      return 'New assignment · ' + action.worker_sids.length + ' employee(s)';
    case 'replace':
      return action.quantity + ' replacement(s) authorized';
    case 'correct':
      return (
        'Entry ' +
        action.target_version +
        ' → ' +
        (action.replacement
          ? counts(action.replacement)
          : duration(action.worked_seconds ?? 0) + ' worked')
      );
    case 'accept':
    case 'reject':
    case 'withdraw':
      return 'Correction request ' + action.request_version;
    case 'approve':
      return 'Job completion approved';
    default:
      return '';
  }
}

type RecordAction = (action: WorkAction) => void;
type Target = { kind: 'time'; session: DispatchLabor } | { kind: 'quantity'; entry: DispatchEntry };
type EmployeeLabel = (employee: DispatchEmployee) => string;

// One station stop can include several people with the same display name.
// Use the short account identifier only when the name alone is ambiguous.
function historyNames(job: DispatchJob): EmployeeLabel {
  if (!job.supervisor) return (person) => person.name;
  const accounts = new Map<string, Set<string>>();
  const key = (person: DispatchEmployee) => person.name.trim().toLowerCase();
  for (const person of [
    ...job.employees,
    ...job.events.map((e) => e.actor),
    ...job.sessions.map((s) => s.employee),
  ]) {
    const name = key(person);
    const ids = accounts.get(name) ?? new Set<string>();
    ids.add(person.sid);
    accounts.set(name, ids);
  }
  return (person) => {
    const ids = accounts.get(key(person));
    if (!ids || ids.size < 2) return person.name;
    const suffix = person.sid.split('-').at(-1)!;
    const unique = !Array.from(ids).some((id) => id !== person.sid && id.endsWith('-' + suffix));
    return person.name + ' · employee ' + (unique ? suffix : person.sid);
  };
}

function intervalLimit({ started_at, ended_at }: DispatchLabor) {
  // Date.parse truncates the server's microseconds to milliseconds. Compare
  // the full fractions before accepting the final second of a closed clock.
  const whole = (time: string) => Math.floor(Date.parse(time) / 1000);
  const fraction = (time: string) => (time.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0');
  const incomplete = fraction(ended_at) < fraction(started_at) ? 1 : 0;
  return Math.min(2_147_483_647, whole(ended_at) - whole(started_at) - incomplete);
}

function Correction({
  target,
  employeeLabel,
  record,
  close,
}: {
  target: Target;
  employeeLabel: EmployeeLabel;
  record: RecordAction;
  close: () => void;
}) {
  const form = useRef<HTMLElement>(null);
  const hint = useId();
  useLayoutEffect(() => {
    form.current?.querySelector('input')?.focus();
  }, []);
  const entry = target.kind === 'quantity' ? target.entry : null;
  const session = target.kind === 'time' ? target.session : null;
  const group = session
    ? session.stop_version + '/' + session.employee.sid
    : 'entry/' + entry!.version;
  const draft = useContext(DispatchDraftContext);
  const [seconds, setSeconds] = useDispatchField(
    'seconds',
    String(session?.worked_seconds ?? 0),
    group,
  );
  const [reason, setReason] = useDispatchField('correctionReason', '', group);
  const [amounts, setAmounts] = useDispatchField(
    'corrected',
    {
      good: entry?.effective_output?.good ?? '0',
      scrap: entry?.effective_output?.scrap ?? '0',
      rework: entry?.effective_output?.rework ?? '0',
    },
    group,
  );
  const max = session ? intervalLimit(session) : 0;
  const withinClock = /^[0-9]+$/.test(seconds) && Number(seconds) <= max;
  const formatted = Object.values(amounts).every(validQuantity);
  const recorded = entry?.effective_output;
  const changed = session
    ? withinClock && Number(seconds) !== session.worked_seconds
    : formatted &&
      recorded &&
      (['good', 'scrap', 'rework'] as const).some(
        (key) => millionths(amounts[key]) !== millionths(recorded[key] ?? '0'),
      );
  const valid = reason.trim() && changed;
  return (
    <section ref={form} className="dispatch-panel" aria-label="Request a correction">
      <h3>Correct entry {session?.stop_version ?? entry?.version}</h3>
      {session ? (
        <>
          <p>
            {employeeLabel(session.employee)} · {when(session.started_at)} –{' '}
            {when(session.ended_at)}
          </p>
          <label>
            Actual seconds worked
            <input
              inputMode="numeric"
              aria-describedby={hint}
              aria-invalid={!withinClock}
              value={seconds}
              maxLength={10}
              onChange={(event) => setSeconds(event.target.value)}
            />
          </label>
          <small id={hint}>
            Use 0 through {max} seconds. Recorded time is {session.worked_seconds} seconds. The
            original start and stop stay in history.
          </small>
        </>
      ) : (
        <>
          <p>
            Enter replacement counts for this entry only. Prior counts stay in the audit history.
          </p>
          <QuantityFields counts={amounts} change={setAmounts} />
          <small>Recorded for this entry · {counts(entry!.effective_output!)}</small>
        </>
      )}
      <label>
        Reason for correction
        <input value={reason} maxLength={256} onChange={(event) => setReason(event.target.value)} />
      </label>
      {!valid && (
        <p role="status" className="dispatch-muted">
          {session && !withinClock
            ? 'Enter a whole number of seconds within the recorded interval.'
            : !session && !formatted
              ? 'Use 0 for none. Enter up to six decimal places.'
              : !changed
                ? session
                  ? 'Change the worked seconds to request a correction.'
                  : 'Change at least one recorded quantity.'
                : 'Explain why this entry needs a correction.'}
        </p>
      )}
      <div className="dispatch-actions">
        <button
          className="workspace-primary"
          disabled={!valid}
          onClick={() =>
            record(
              session
                ? {
                    kind: 'correct',
                    reason: reason.trim(),
                    target_version: session.stop_version,
                    employee_sid: session.employee.sid,
                    worked_seconds: Number(seconds),
                  }
                : {
                    kind: 'correct',
                    reason: reason.trim(),
                    target_version: entry!.version,
                    replacement: amounts,
                  },
            )
          }
        >
          Request correction
        </button>
        <button
          className="workspace-button"
          onClick={() => {
            draft?.clear(group);
            close();
          }}
        >
          Cancel correction
        </button>
      </div>
    </section>
  );
}

function correctionTarget(
  job: DispatchJob,
  change: Extract<WorkAction, { kind: 'correct' }>,
  employeeLabel: EmployeeLabel,
) {
  const entry = job.events.find((item) => item.version === change.target_version);
  if (change.replacement) {
    return entry?.effective_output && 'operation_id' in entry.action
      ? employeeLabel(entry.actor) +
          ' · Step ' +
          entry.action.operation_id +
          ' · ' +
          counts(entry.effective_output) +
          ' recorded'
      : 'Find the original quantity entry in earlier history.';
  }
  // A block or handoff can stop a whole crew with one entry. Match the owner as well as the stop.
  const sid = change.employee_sid ?? entry?.actor.sid;
  const session = job.sessions.find(
    (item) => item.stop_version === change.target_version && item.employee.sid === sid,
  );
  if (session)
    return (
      employeeLabel(session.employee) +
      ' · Step ' +
      session.operation_id +
      ' · ' +
      duration(session.worked_seconds) +
      ' recorded'
    );
  const worker = job.employees.find((person) => person.sid === sid);
  const owner = worker ? employeeLabel(worker) : undefined;
  return (owner ? owner + ' · ' : '') + 'Find the original clock interval in earlier history.';
}

export function CorrectionReview({ job, record }: { job: DispatchJob; record: RecordAction }) {
  const [reason, setReason] = useDispatchField('review', '');
  if (!job.pending_version) return null;
  const request = job.events.find((event) => event.version === job.pending_version);
  const change = request?.action;
  if (!request || change?.kind !== 'correct')
    return (
      <p className="dispatch-warning-box">
        Correction {job.pending_version} awaits supervisor review. Check the latest history.
      </p>
    );
  const own = request.actor.sid === job.context.actor_sid;
  const employeeLabel = historyNames(job);
  return (
    <section className="dispatch-panel">
      <h2>Correction {request.version} awaiting review</h2>
      <p>
        {employeeLabel(request.actor)} · {when(request.at)} · {change.reason}
      </p>
      <p>{correctionTarget(job, change, employeeLabel)}</p>
      <p>{describe(change)}</p>
      {own || !job.supervisor ? (
        <p>A different supervisor must review this request.</p>
      ) : (
        <p>
          Accepting replaces the reported fact and clears any completion approval. Check the
          original entry in history first.
        </p>
      )}
      {(own || job.supervisor) && (
        <div className="dispatch-actions">
          <label className="dispatch-grow">
            {own ? 'Reason for withdrawal' : 'Decision reason'}
            <input maxLength={256} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          {own ? (
            <button
              className="workspace-button"
              disabled={!reason.trim()}
              onClick={() =>
                record({
                  kind: 'withdraw',
                  request_version: request.version,
                  reason: reason.trim(),
                })
              }
            >
              Withdraw request
            </button>
          ) : (
            (['accept', 'reject'] as const).map((kind) => (
              <button
                key={kind}
                disabled={!reason.trim()}
                className="workspace-button"
                onClick={() =>
                  record({ kind, request_version: request.version, reason: reason.trim() })
                }
              >
                {statusText(kind)} correction
              </button>
            ))
          )}
        </div>
      )}
    </section>
  );
}

export function DispatchHistory({
  job,
  page,
  record,
}: {
  job: DispatchJob;
  page: DispatchSession;
  record: RecordAction;
}) {
  const [expanded, setExpanded] = useDispatchField('historyOpen', false);
  const [focus, setTarget] = useDispatchField('correction', null);
  const summary = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const session = focus?.employee
    ? job.sessions.find(
        (row) => row.stop_version === focus.version && row.employee.sid === focus.employee,
      )
    : undefined;
  const entry =
    focus && !focus.employee
      ? job.events.find((row) => row.version === focus.version && row.effective_output)
      : undefined;
  const target: Target | null = session
    ? { kind: 'time', session }
    : entry
      ? { kind: 'quantity', entry }
      : null;
  const earlierPage = !!job.before_version;
  const employeeLabel = historyNames(job);
  return (
    <details
      className="dispatch-panel"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary ref={summary}>Labor sessions and history</summary>
      <p className="dispatch-muted">
        {job.supervisor
          ? 'All assigned workers and review decisions.'
          : 'Your entries and closed sessions for this job.'}{' '}
        A correction preserves the original record.
      </p>
      {job.earlier && !job.sessions.length && !job.events.length && (
        <p role="status" className="dispatch-muted">
          You have no entries on this page. Choose Earlier entries to check older work.
        </p>
      )}
      {target && (
        <Correction
          key={JSON.stringify(target)}
          target={target}
          employeeLabel={employeeLabel}
          record={record}
          close={() => {
            setTarget(null);
            (opener.current?.isConnected ? opener.current : summary.current)?.focus();
            opener.current = null;
          }}
        />
      )}
      {job.sessions.length > 0 && (
        <div
          className="dispatch-table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Closed labor sessions"
        >
          <table className="dispatch-table">
            <caption>Closed labor sessions</caption>
            <thead>
              <tr>
                <th>Stop entry</th>
                <th>Step</th>
                <th>Worker</th>
                <th>Labor type</th>
                <th>Start</th>
                <th>Original stop</th>
                <th>Worked</th>
                <th>Correction</th>
              </tr>
            </thead>
            <tbody>
              {job.sessions.map((s) => (
                <tr key={s.stop_version + '/' + s.employee.sid}>
                  <td>{s.stop_version}</td>
                  <td>{s.operation_id}</td>
                  <td>{employeeLabel(s.employee)}</td>
                  <td>{statusText(s.phase)}</td>
                  <td>{when(s.started_at)}</td>
                  <td>{when(s.ended_at)}</td>
                  <td>{duration(s.worked_seconds)}</td>
                  <td>
                    <button
                      className="dispatch-link"
                      disabled={!!job.pending_version}
                      aria-label={
                        'Correct time for ' +
                        employeeLabel(s.employee) +
                        ' at entry ' +
                        s.stop_version
                      }
                      onClick={(event) => {
                        opener.current = event.currentTarget;
                        setTarget({ version: s.stop_version, employee: s.employee.sid });
                      }}
                    >
                      Correct time
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Job history">
        <table className="dispatch-table">
          <caption>Recorded actions</caption>
          <thead>
            <tr>
              <th>Entry</th>
              <th>When</th>
              <th>Employee</th>
              <th>Action</th>
              <th>Details</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {job.events.map((entry) => (
              <tr key={entry.version}>
                <td>{entry.version}</td>
                <td>{when(entry.at)}</td>
                <td>{employeeLabel(entry.actor)}</td>
                <td>
                  {statusText(entry.action.kind)}
                  {'operation_id' in entry.action && ' · Step ' + entry.action.operation_id}
                </td>
                <td>
                  {describe(entry.action)}
                  {entry.decision && (
                    <strong>
                      {' '}
                      ·{' '}
                      {entry.decision === 'accept'
                        ? 'Accepted'
                        : entry.decision === 'withdraw'
                          ? 'Withdrawn'
                          : 'Rejected'}
                    </strong>
                  )}
                  {entry.effective_output && (
                    <>
                      {describe(entry.action) !== counts(entry.effective_output) && (
                        <small>Corrected to {counts(entry.effective_output)}</small>
                      )}
                      <button
                        className="dispatch-link"
                        disabled={!!job.pending_version}
                        aria-label={'Correct quantities for entry ' + entry.version}
                        onClick={(event) => {
                          opener.current = event.currentTarget;
                          setTarget({ version: entry.version });
                        }}
                      >
                        Correct quantities
                      </button>
                    </>
                  )}
                </td>
                <td>{'reason' in entry.action ? entry.action.reason : '—'}</td>
              </tr>
            ))}
            {!job.earlier && (
              <tr>
                <td>1</td>
                <td>{when(job.released_at)}</td>
                <td>{job.released_by}</td>
                <td>Release</td>
                <td>Routing {job.routing_revision}</td>
                <td>—</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="dispatch-actions">
        {job.earlier && (
          <button
            className="workspace-button"
            onClick={() => {
              setTarget(null);
              void page.lookup(job.job_id, job.earlier!);
            }}
          >
            Earlier entries
          </button>
        )}
        {earlierPage && (
          <button
            className="workspace-button"
            onClick={() => {
              setTarget(null);
              void page.lookup(job.job_id);
            }}
          >
            Latest entries
          </button>
        )}
      </div>
    </details>
  );
}
