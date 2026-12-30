import { sameContext } from '../lib/remoteProtocol';
import type { ReportBasis } from './reportProtocol';
import type { ServiceReportSession } from './reportSession';

type Session = Pick<ServiceReportSession, 'calculate' | 'getSnapshot' | 'refreshSelected'>;
export type ReportTimingObservation = {
  atUtc: string;
  jobId: string;
  state: string;
  revision: string;
  error: string | null;
};
export type ReportTimingEvidence = {
  root: string;
  basis: ReportBasis;
  observations: ReportTimingObservation[];
  error: string | null;
  startedSearches: boolean;
  stoppedAdmission: boolean;
};

/** Preview-only, explicit read-only load. Every calculation uses the normal durable session. */
export async function runReportTimingWork(
  session: Session,
  root: string,
  basis: ReportBasis,
  signal: AbortSignal,
  onRunning: () => void,
): Promise<ReportTimingEvidence> {
  const evidence: ReportTimingEvidence = {
    root,
    basis: structuredClone(basis),
    observations: [],
    error: null,
    startedSearches: false,
    stoppedAdmission: false,
  };
  const deadline = performance.now() + 60000;
  const jobIds = new Set<string>();
  try {
    if (!root.trim() || root.length > 256 || [...root].some((char) => char.charCodeAt(0) < 32))
      throw new Error('Enter one reviewed root part for this preview check.');
    for (let index = 0; index < 8 && !signal.aborted; index++) {
      const current = session.getSnapshot();
      if (
        !current.basis ||
        !sameContext(current.basis.expected_context, basis.expected_context) ||
        current.basis.generation_id !== basis.generation_id ||
        current.basis.policy_revision !== basis.policy_revision ||
        current.basis.business_date !== basis.business_date ||
        !current.online ||
        current.blocked ||
        current.storageError ||
        current.pending.length ||
        current.references.some((item) => ['queued', 'running', 'uncertain'].includes(item.state))
      )
        throw new Error('Report basis, access or retained work prevents this preview check.');
      if (performance.now() >= deadline)
        throw new Error('Report preview check exceeded one minute.');
      if (!(await session.calculate({ aerials: [root], sales_order: [], unit_types: [] })))
        throw new Error(
          'Report request was not confirmed. Preserve its history; do not repeat it.',
        );
      const id = session.getSnapshot().selectedId;
      if (!id || jobIds.has(id))
        throw new Error('Report preview returned a repeated job identity.');
      jobIds.add(id);
      for (;;) {
        const state = session.getSnapshot();
        const job = state.selected;
        if (
          !state.online ||
          state.blocked ||
          state.storageError ||
          !job ||
          job.job_id !== id ||
          job.operation !== 'table' ||
          !sameContext(job.context, basis.expected_context) ||
          job.generation_id !== basis.generation_id ||
          job.policy_revision !== basis.policy_revision ||
          job.business_date !== basis.business_date
        )
          throw new Error(
            'Report observation changed or became unavailable. Nothing was repeated.',
          );
        const previous = evidence.observations.at(-1);
        if (previous?.jobId !== id || previous.revision !== job.state_revision)
          evidence.observations.push({
            atUtc: new Date().toISOString(),
            jobId: id,
            state: job.state,
            revision: job.state_revision,
            error: job.error,
          });
        if (job.state === 'running' && !evidence.startedSearches && !signal.aborted) {
          evidence.startedSearches = true;
          onRunning();
        }
        if (job.state === 'completed') break;
        if (!['queued', 'running'].includes(job.state))
          throw new Error(`Report work ended ${job.state}. Nothing was repeated.`);
        if (performance.now() >= deadline)
          throw new Error(
            'Report preview check exceeded one minute. Retained work remains recoverable.',
          );
        // Abandonment stops admission, while the current owned job is observed to completion.
        await new Promise((resolve) => setTimeout(resolve, 200));
        await session.refreshSelected();
      }
    }
    if (!evidence.startedSearches && !signal.aborted)
      throw new Error('No running Report attempt was observed; no mixed timing was started.');
    if (!signal.aborted && evidence.startedSearches)
      throw new Error(
        'Eight Report calculations finished before the timing check; preserve the incomplete load evidence.',
      );
  } catch (error) {
    evidence.error = error instanceof Error ? error.message : 'Report preview check failed.';
  }
  evidence.stoppedAdmission = signal.aborted;
  return evidence;
}
