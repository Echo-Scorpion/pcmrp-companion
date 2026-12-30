import { sameContext } from '../lib/remoteProtocol';
import { validIndividualPart } from './individualIdentity';
import type { IndividualBasis } from './individualProtocol';
import type { ServiceIndividualSession } from './individualSession';
import type { ReportTimingObservation } from './reportTimingWork';

type Session = Pick<ServiceIndividualSession, 'calculateBom' | 'getSnapshot' | 'refreshSelected'>;
export type IndividualTimingEvidence = {
  root: string;
  basis: IndividualBasis;
  observations: ReportTimingObservation[];
  error: string | null;
  startedSearches: boolean;
  stoppedAdmission: boolean;
};

/** Preview-only explicit unit BOMs through the normal durable Work Order session. */
export async function runIndividualTimingWork(
  session: Session,
  root: string,
  basis: IndividualBasis,
  signal: AbortSignal,
  onRunning: () => void,
): Promise<IndividualTimingEvidence> {
  const evidence: IndividualTimingEvidence = {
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
    if (!validIndividualPart(root))
      throw new Error('Enter one canonical assembly for this preview check.');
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
        current.busy ||
        current.loading ||
        current.storageError ||
        current.historyFull ||
        current.indexFull ||
        current.pending.length ||
        current.references.some((item) => ['queued', 'running', 'uncertain'].includes(item.state))
      )
        throw new Error('Work Order basis, access or retained work prevents this preview check.');
      if (performance.now() >= deadline)
        throw new Error('Work Order preview check exceeded one minute.');
      if (!(await session.calculateBom(root)))
        throw new Error(
          'Work Order request was not confirmed. Preserve its history; do not repeat it.',
        );
      const id = session.getSnapshot().selectedId;
      if (!id || jobIds.has(id))
        throw new Error('Work Order preview returned a repeated job identity.');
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
            'Work Order observation changed or became unavailable. Nothing was repeated.',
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
        if (job.state === 'completed') {
          if (!job.bom || job.bom.unit_quantity !== 1 || job.bom.root.part_number !== root)
            throw new Error('Completed Work Order BOM differs from the reviewed root.');
          break;
        }
        if (!['queued', 'running'].includes(job.state))
          throw new Error('Work Order work ended ' + job.state + '. Nothing was repeated.');
        if (performance.now() >= deadline)
          throw new Error(
            'Work Order preview check exceeded one minute. Retained work remains recoverable.',
          );
        // Abandonment stops new admission; the current owned job remains observed.
        await new Promise((resolve) => setTimeout(resolve, 200));
        await session.refreshSelected();
      }
    }
    if (!evidence.startedSearches && !signal.aborted)
      throw new Error('No running Work Order attempt was observed; no mixed timing was started.');
    if (!signal.aborted && evidence.startedSearches)
      throw new Error(
        'Eight Work Order calculations finished before the timing check; preserve the incomplete load evidence.',
      );
  } catch (error) {
    evidence.error = error instanceof Error ? error.message : 'Work Order preview check failed.';
  }
  evidence.stoppedAdmission = signal.aborted;
  return evidence;
}
