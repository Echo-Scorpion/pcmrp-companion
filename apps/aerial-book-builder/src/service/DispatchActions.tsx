import { RecoveryHelp } from './guides/PageHelp';
import { useDispatchField } from './dispatchDraft';
import { CirclePause, CirclePlay, CircleStop, ShieldCheck } from 'lucide-react';
import type { DispatchCounts, DispatchJob, DispatchStepView } from './generated/types.gen';
import type { WorkAction } from './dispatchSession';
import { CrewPicker } from './DispatchReleasePanel';
import { duration, millionths, positive, statusText, validQuantity, when } from './dispatchFormat';

type RecordAction = (action: WorkAction) => void;
type Counts = Required<DispatchCounts>;
type Props = { job: DispatchJob; step: DispatchStepView; record: RecordAction };

export function QuantityFields({
  counts,
  change,
}: {
  counts: Counts;
  change: (values: Counts) => void;
}) {
  return (
    <div className="dispatch-actions dispatch-counts">
      {(['good', 'scrap', 'rework'] as const).map((key) => (
        <label key={key}>
          {statusText(key)}
          <input
            inputMode="decimal"
            autoComplete="off"
            maxLength={19}
            value={counts[key]}
            onFocus={(e) => e.target.select()}
            aria-invalid={!!counts[key] && !validQuantity(counts[key])}
            onChange={(e) => change({ ...counts, [key]: e.target.value })}
          />
        </label>
      ))}
    </div>
  );
}

function Clock({ job, step, record }: Props) {
  const { operation_id, blocker } = step.progress;
  const [phase, setPhase] = useDispatchField('phase', 'run', operation_id);
  const [reason, setReason] = useDispatchField('reason', '', operation_id);
  const [counts, setCounts] = useDispatchField(
    'counts',
    { good: '0', scrap: '0', rework: '0' },
    operation_id,
  );
  const note = reason.trim();
  const explained = (!positive(counts.scrap) && !positive(counts.rework)) || !!note;
  const formatted = Object.values(counts).every(validQuantity);
  const fits =
    formatted &&
    millionths(counts.good) + millionths(counts.scrap) <= millionths(step.progress.in_process);
  const valid = fits && explained;
  const complete = valid && millionths(counts.good) === millionths(step.progress.remaining);
  const output = (kind: 'report' | 'finish') =>
    record({ kind, operation_id, ...counts, reason: note || null });
  if (!step.assigned)
    return (
      <p className="dispatch-muted">
        Only the assigned employees can record work on this operation.
      </p>
    );
  if (step.progress.status === 'waiting')
    return (
      <p className="dispatch-warning">
        Waiting for operation{' '}
        {step.depends_on
          .filter((n) => job.operations[n - 1].progress.status !== 'finished')
          .join(', ')}{' '}
        to finish.
      </p>
    );
  if (job.pending_version && !step.working) return <p>Awaiting a correction decision.</p>;
  const running = job.operations.find((operation) => operation.working);
  if (!step.working && running)
    return (
      <p className="dispatch-warning" role="status">
        Your clock is running on step {running.progress.operation_id} · {running.name}. Select that
        step and pause your clock before starting another one.
      </p>
    );
  if (!step.working)
    return (
      <div className="dispatch-stack">
        <div className="dispatch-actions">
          <label>
            Labor type
            <select
              value={phase}
              onChange={(event) => setPhase(event.target.value as typeof phase)}
            >
              <option value="run">Run</option>
              <option value="setup">Setup</option>
              <option value="inspection">Inspection</option>
              <option value="rework">Rework</option>
            </select>
          </label>
          {(blocker || phase === 'rework') && (
            <label className="dispatch-grow">
              {blocker ? 'How was the block resolved?' : 'Reason for rework'}
              <input
                required
                maxLength={256}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          )}
          <button
            className="workspace-primary"
            disabled={!!(blocker || phase === 'rework') && !note}
            onClick={() =>
              record({
                kind: step.can_resume ? 'resume' : 'start',
                operation_id,
                phase,
                reason: blocker || phase === 'rework' ? note : null,
              })
            }
          >
            <CirclePlay size={17} aria-hidden />
            {step.can_resume ? 'Resume operation' : 'Start operation'}
          </button>
        </div>
      </div>
    );
  return (
    <div className="dispatch-stack">
      <strong data-status="active">Your clock is running · {step.active_count} working</strong>
      {!job.pending_version && (
        <>
          <p>
            Enter new quantities only. Use Record quantities to keep your clock running. Finish
            operation also saves the new counts and stops your clock.
          </p>
          <small>Enter 0 for none. Rework is tracked separately from good units.</small>
          <QuantityFields counts={counts} change={setCounts} />
          {!formatted ? (
            <p className="dispatch-warning">
              Enter nonnegative quantities with up to six decimal places. Enter 0 for none.
            </p>
          ) : !fits ? (
            <p className="dispatch-warning">
              Good and scrap together exceed {step.progress.in_process} {job.source.unit} in
              process.
            </p>
          ) : !explained ? (
            <p className="dispatch-warning">Enter the reason for scrap or rework.</p>
          ) : (
            !complete && (
              <p className="dispatch-muted">
                Finish after accounting for the remaining {step.progress.remaining} good{' '}
                {job.source.unit}.
              </p>
            )
          )}
        </>
      )}
      <label>
        Reason for scrap, rework, pause or block
        <input maxLength={256} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {!job.pending_version && (
        <div className="dispatch-actions">
          <button
            className="workspace-primary"
            disabled={!valid || !Object.values(counts).some(positive)}
            onClick={() => output('report')}
          >
            Record quantities
          </button>
          <button
            className="workspace-button"
            disabled={!complete || step.active_count > 1}
            onClick={() => output('finish')}
          >
            Finish operation
          </button>
        </div>
      )}
      {step.active_count > 1 && (
        <p className="dispatch-muted">Other workers must pause before you finish this operation.</p>
      )}
      <div className="dispatch-actions">
        <button
          className="workspace-button"
          disabled={!note}
          onClick={() => record({ kind: 'pause', operation_id, reason: note })}
        >
          <CirclePause size={17} aria-hidden />
          Pause my clock
        </button>
        <button
          className="workspace-button"
          disabled={!note}
          onClick={() => record({ kind: 'block', operation_id, reason: note })}
        >
          <CircleStop size={17} aria-hidden />
          Block operation
        </button>
      </div>
      <small>
        Pause and block save no quantities. Blocking stops every clock on this operation.{' '}
        <RecoveryHelp topic="trouble-dispatch" />
      </small>
    </div>
  );
}

function Supervise({ job, step, record }: Props) {
  const { operation_id, worker_sids, unresolved_scrap } = step.progress;
  const [expanded, setExpanded] = useDispatchField('assignmentOpen', false, operation_id);
  const [selected, setSelected] = useDispatchField(
    'workers',
    worker_sids.filter((s) => job.employees.some((person) => person.sid === s)),
    operation_id,
  );
  const [reason, setReason] = useDispatchField('handoff', '', operation_id);
  const [amount, setAmount] = useDispatchField('replacement', unresolved_scrap, operation_id);
  const [replacementReason, setReplacementReason] = useDispatchField(
    'replacementReason',
    '',
    operation_id,
  );
  const changed =
    worker_sids.length !== selected.length || worker_sids.some((s) => !selected.includes(s));
  return (
    <>
      {positive(unresolved_scrap) && (
        <div className="dispatch-warning-box">
          <h3>Replacement decision</h3>
          <p>
            Authorize up to {unresolved_scrap} {job.source.unit} to replace scrap. This does not
            issue material.
          </p>
          <div className="dispatch-actions">
            <label>
              Replace
              <input
                inputMode="decimal"
                value={amount}
                maxLength={19}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            <label className="dispatch-grow">
              Reason for replacement
              <input
                maxLength={256}
                value={replacementReason}
                onChange={(e) => setReplacementReason(e.target.value)}
              />
            </label>
            <button
              className="workspace-button"
              disabled={
                !positive(amount) ||
                millionths(amount) > millionths(unresolved_scrap) ||
                !replacementReason.trim()
              }
              onClick={() =>
                record({
                  kind: 'replace',
                  operation_id,
                  quantity: amount,
                  reason: replacementReason.trim(),
                })
              }
            >
              Authorize replacement
            </button>
          </div>
        </div>
      )}
      <details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary>Change assignment</summary>
        <div className="dispatch-stack">
          <p>
            Removing a worker stops their clock. The released routing and labor history are
            preserved.
          </p>
          <CrewPicker
            label="Assigned employees"
            people={job.employees}
            selected={selected}
            change={setSelected}
          />
          <label>
            Reason for handoff
            <input maxLength={256} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button
            className="workspace-button"
            disabled={!selected.length || !changed || !reason.trim()}
            onClick={() =>
              record({ kind: 'assign', operation_id, worker_sids: selected, reason: reason.trim() })
            }
          >
            Confirm assignment
          </button>
        </div>
      </details>
    </>
  );
}

export function DispatchActions({ job, step, record }: Props) {
  const { progress: p } = step;
  const components = job.source.components.filter((item) => step.line_ids.includes(item.line_id));
  return (
    <section className="dispatch-panel dispatch-current">
      <div className="dispatch-bar">
        <h2>
          {p.operation_id}. {step.name}
        </h2>
        <strong data-status={p.status}>{statusText(p.status)}</strong>
      </div>
      <p>
        {step.work_center} · {duration(p.labor_seconds)} labor{' '}
        {step.depends_on.length > 0 && ' · After ' + step.depends_on.join(', ')}
      </p>
      {job.supervisor && (
        <p className="dispatch-muted">
          Assigned to{' '}
          {p.worker_sids
            .map(
              (sid) =>
                job.employees.find((person) => person.sid === sid)?.name ?? 'Unavailable employee',
            )
            .join(', ')}
        </p>
      )}
      {step.instruction && <p className="dispatch-instruction">{step.instruction}</p>}
      {!!components.length && (
        <ul className="dispatch-items">
          {components.map((item) => (
            <li key={item.line_id}>
              <strong>
                {item.item_number} {item.part_number}
              </strong>{' '}
              · {item.quantity} {item.unit}
              {item.instruction && ' · ' + item.instruction}
            </li>
          ))}
        </ul>
      )}
      {p.blocker && (
        <p className="dispatch-warning-box">
          <strong>Blocked</strong> · {p.blocker}
        </p>
      )}
      <dl className="dispatch-metrics">
        <div>
          <dt>Good</dt>
          <dd>{p.good}</dd>
        </div>
        <div>
          <dt>Still needed</dt>
          <dd>{p.remaining}</dd>
        </div>
        <div>
          <dt>In process</dt>
          <dd>{p.in_process}</dd>
        </div>
        <div>
          <dt>Scrap</dt>
          <dd>{p.scrap}</dd>
        </div>
        <div>
          <dt>Rework</dt>
          <dd>{p.rework}</dd>
        </div>
        <div>
          <dt>Replacements</dt>
          <dd>{p.replacements}</dd>
        </div>
      </dl>
      {positive(p.unresolved_scrap) && (
        <p className="dispatch-warning">
          {p.unresolved_scrap} {job.source.unit} of scrap awaiting a supervisor’s decision.
        </p>
      )}
      {p.finished_at ? (
        <p>Finished {when(p.finished_at)}</p>
      ) : (
        <>
          <Clock job={job} step={step} record={record} />
          {job.supervisor && !job.pending_version && (
            <Supervise job={job} step={step} record={record} />
          )}
        </>
      )}
    </section>
  );
}

export function Approval({ job, record }: { job: DispatchJob; record: RecordAction }) {
  if (job.status !== 'awaiting_approval') return null;
  return (
    <section className="dispatch-panel dispatch-bar">
      <div>
        <h2>Awaiting supervisor approval</h2>
        <p>
          All {job.operations.length} operations finished. Check quantities and labor before
          approval. No stock receipt will be posted.
        </p>
      </div>
      {job.supervisor && (
        <button className="workspace-primary" onClick={() => record({ kind: 'approve' })}>
          <ShieldCheck size={18} aria-hidden /> Approve completion
        </button>
      )}
    </section>
  );
}
