import { OperationLinks } from './CompanyWorkLinks';
import { useContext, useLayoutEffect, useState } from 'react';
import { DispatchDraftContext, useDispatchField } from './dispatchDraft';
import { createPortal, flushSync } from 'react-dom';
import { Printer } from 'lucide-react';
import { Approval, DispatchActions } from './DispatchActions';
import { CorrectionReview, DispatchHistory } from './DispatchHistory';
import { DispatchTraveler, Materials, TravelerCode } from './DispatchTraveler';
import { PartNumberLink } from './PartNumberLink';
import type { DispatchJob, DispatchStepView } from './generated/types.gen';
import type { DispatchSession, WorkAction } from './dispatchSession';
import { duration, reference, statusText, when } from './dispatchFormat';

type Props = {
  active?: boolean;
  job: DispatchJob;
  page: DispatchSession;
  stale: boolean;
  preferred?: number;
};

function firstOperation(operations: DispatchStepView[]) {
  return (
    operations.find((s) => s.working) ??
    operations.find((s) => s.assigned && !['waiting', 'finished'].includes(s.progress.status)) ??
    operations.find((s) => s.assigned && s.progress.status !== 'finished') ??
    operations.find((s) => s.progress.status !== 'finished') ??
    operations[operations.length - 1]
  );
}

function Timing({ job }: { job: DispatchJob }) {
  const { timing: t } = job;
  return (
    <section className="dispatch-panel">
      <div className="dispatch-bar">
        <h2>{job.finished_at ? 'Final production time' : 'Production time so far'}</h2>
        <span className="dispatch-muted">Hours · minutes · seconds</span>
      </div>
      <dl className="dispatch-metrics">
        <div>
          <dt>Elapsed</dt>
          <dd>{duration(t.elapsed_seconds)}</dd>
        </div>
        <div>
          <dt>Active</dt>
          <dd>{duration(t.active_seconds)}</dd>
        </div>
        <div>
          <dt>Waiting</dt>
          <dd>{duration(t.waiting_seconds)}</dd>
        </div>
        <div>
          <dt>Total labor</dt>
          <dd>{duration(t.labor_seconds)}</dd>
        </div>
      </dl>
      <p>
        Setup {duration(t.setup_seconds)} · Run {duration(t.run_seconds)} · Inspection{' '}
        {duration(t.inspection_seconds)} · Rework {duration(t.rework_seconds)}
      </p>
      <p className="dispatch-muted">
        Elapsed runs from release to the last operation’s finish. Active counts overlapping clocks
        once. Labor adds each worker’s time.
      </p>
      {job.finished_at && (
        <p>
          Finished {when(job.finished_at)}
          {job.approved_at && ' · Approved ' + when(job.approved_at)}
        </p>
      )}
    </section>
  );
}

function Provenance({ job }: { job: DispatchJob }) {
  const { source } = job;
  return (
    <details className="dispatch-panel">
      <summary>
        Released BOM and routing · {source.components.length} component{' '}
        {source.components.length === 1 ? 'line' : 'lines'}
      </summary>
      <p>
        Released by {job.released_by} on {when(job.released_at)} · Routing {job.routing_revision}
      </p>
      <p>
        Build {source.build_on} · {reference(source)}
        {source.demand.requested_on && ' · Customer requested ' + source.demand.requested_on}
      </p>
      <p className="dispatch-muted">
        Captured {when(source.captured_at)} · Policy revision {source.policy_revision} · Source{' '}
        {source.generation_id.slice(0, 12)} · BOM {source.bom_fingerprint.slice(0, 12)}
      </p>
      {source.packet && (
        <p>
          Work Order PDF {source.packet.job_id} · Packet {source.packet.artifact_id} ·{' '}
          {source.packet.page_count} page(s)
        </p>
      )}
      <Materials source={source} />
      {job.supervisor && (
        <>
          <h3>Assignments at release</h3>
          <ol className="dispatch-items">
            {job.operations.map((step) => (
              <li key={step.progress.operation_id}>
                {step.progress.operation_id}. {step.name} · {step.work_center} ·{' '}
                {step.original_workers.map((p) => p.name).join(', ')}
              </li>
            ))}
          </ol>
        </>
      )}
    </details>
  );
}

export function DispatchJobPanel({ active = true, job, page, stale, preferred }: Props) {
  const { source, operations } = job;
  const draft = useContext(DispatchDraftContext);
  const [selected, setSelected] = useDispatchField(
    'operation',
    operations.find((s) => s.progress.operation_id === preferred)?.progress.operation_id ??
      firstOperation(operations).progress.operation_id,
  );
  useLayoutEffect(() => draft?.write('operation', selected), [draft, selected]);
  const [printing, setPrinting] = useState<DispatchJob | null>(null);
  const current = operations[selected - 1];
  const finished = operations
    .filter((s) => s.progress.finished_at)
    .sort((a, b) => Date.parse(b.progress.finished_at!) - Date.parse(a.progress.finished_at!))[0];
  const record = (action: WorkAction) => void page.change(action);
  function print() {
    void page.print((latest) => {
      flushSync(() => setPrinting(latest));
      try {
        window.print();
      } finally {
        setPrinting(null);
      }
    });
  }
  return (
    <div className="dispatch-stack">
      <section className="dispatch-panel dispatch-bar" aria-label="Job overview">
        <div className="dispatch-identity">
          <TravelerCode job={job} />
          <div>
            <p>
              <strong className="dispatch-id">{job.job_id}</strong> ·{' '}
              <strong data-status={job.status}>{statusText(job.status)}</strong>
            </p>
            <h2>
              <PartNumberLink partNumber={source.part_number} /> · Rev{' '}
              {source.revision || 'unspecified'} · {source.quantity} {source.unit}
            </h2>
            <p>{source.description}</p>
            <p>
              {reference(source)} · Build {source.build_on} ·{' '}
              <strong>Required {source.required_on}</strong>
            </p>
            {finished && (
              <p>
                Last operation finished · {finished.progress.operation_id}. {finished.name} ·{' '}
                {when(finished.progress.finished_at!)}
              </p>
            )}
            <p className="dispatch-muted">
              Version {job.version} · As of {when(job.as_of)}
            </p>
          </div>
        </div>
        <button type="button" className="workspace-button" disabled={stale} onClick={print}>
          <Printer size={16} aria-hidden /> Print traveler
        </button>
      </section>
      {stale && (
        <p className="dispatch-warning-box" role="status">
          Refresh this job before making another entry.
        </p>
      )}
      <fieldset className="dispatch-controls dispatch-stack" disabled={stale}>
        {active && (
          <OperationLinks
            key={selected}
            job={job}
            number={current.progress.operation_id}
            name={current.name}
          />
        )}
        <CorrectionReview job={job} record={record} />
        <Approval job={job} record={record} />
        <div className="dispatch-route">
          <section className="dispatch-panel" aria-label="Operations">
            <h2>
              Operations · {operations.filter((op) => op.progress.finished_at).length} of{' '}
              {operations.length} finished
            </h2>
            {operations.map(({ name, work_center, assigned, working, depends_on, progress: p }) => (
              <button
                key={p.operation_id}
                type="button"
                className="dispatch-operation"
                aria-pressed={selected === p.operation_id}
                onClick={() => setSelected(p.operation_id)}
              >
                <strong>
                  {p.operation_id}. {name}
                </strong>
                <span>
                  {work_center}
                  {depends_on.length > 0 && ' · After ' + depends_on.join(', ')}
                </span>
                <span data-status={p.status}>
                  {working ? 'My clock running' : statusText(p.status)}
                  {assigned && !working && ' · Assigned to me'}
                </span>
                <span>
                  {p.good} good · {p.remaining} left
                </span>
              </button>
            ))}
          </section>
          <DispatchActions key={selected} job={job} step={current} record={record} />
        </div>
        <Timing job={job} />
        <Provenance job={job} />
        <DispatchHistory job={job} page={page} record={record} />
      </fieldset>
      {printing && createPortal(<DispatchTraveler job={printing} />, document.body)}
    </div>
  );
}
