import type { LeanPhoto, LeanReceipt, ProcedureRecord } from './generated/types.gen';
import { instructionLabels } from './instructionLabels';

type Scope = {
  procedureId: string;
  revision: string;
  job: string;
  operation: string;
  operationId?: number;
  serial: string;
  operatorName?: string;
  quantity?: string;
};

export type StepEntries = {
  answers: Record<number, string>;
  comments: Record<number, string>;
  proof: Record<number, LeanPhoto | null>;
};

export type ProcedureRun = StepEntries & {
  scope: Scope;
  startId?: string;
  note: string;
  notes: Record<number, string>;
  confirmed: boolean;
  notice: string;
  heldOperations: readonly string[];
};

export function hasStepEntries(entries: Partial<StepEntries>) {
  return [entries.answers, entries.proof, entries.comments].some(
    (values) => values && Object.values(values).some(Boolean),
  );
}

export function hasRunEntries(run: ProcedureRun) {
  return !!(
    run.startId ||
    run.note ||
    Object.values(run.notes).some(Boolean) ||
    hasStepEntries(run)
  );
}

// The service holds an entire operation. Changing serial numbers cannot release it.
function operationKey({ procedureId, job, operation, operationId }: Scope) {
  return JSON.stringify([
    procedureId,
    job.trim().toLowerCase(),
    operationId ?? operation.trim().toLowerCase(),
  ]);
}

export function operationHeld(run: ProcedureRun) {
  return run.heldOperations.includes(operationKey(run.scope));
}

export function sameOperation(a: Scope, b: Scope) {
  return operationKey(a) === operationKey(b);
}

export function resumeRun(saved: ProcedureRun, current: ProcedureRun): ProcedureRun {
  if (
    saved.scope.procedureId !== current.scope.procedureId ||
    saved.scope.revision !== current.scope.revision ||
    saved.scope.operationId !== current.scope.operationId
  )
    return current;
  // The fresh detail supplies today's holds. An operator must confirm a restored
  // observation again, even when the assigned revision is unchanged.
  return { ...saved, confirmed: false, notice: '', heldOperations: current.heldOperations };
}

export function startRun(scope: Scope, held = false): ProcedureRun {
  return {
    scope,
    answers: {},
    comments: {},
    proof: {},
    note: '',
    notes: {},
    confirmed: false,
    notice: '',
    heldOperations: held ? [operationKey(scope)] : [],
  };
}

export function changeRun(run: ProcedureRun, change: Partial<Scope>): ProcedureRun {
  return { ...startRun({ ...run.scope, ...change }), heldOperations: run.heldOperations };
}

export function receiveRun(
  run: ProcedureRun,
  submitted: Scope,
  action: ProcedureRecord['action'],
  receipt: Pick<LeanReceipt, 'outcome' | 'reference'>,
  feedbackStep: number,
  language = 'en',
): ProcedureRun {
  const held = receipt.outcome === 'held';
  const heldOperations = held
    ? [...run.heldOperations, operationKey(submitted)]
    : run.heldOperations;
  // A late receipt can mark its own operation held, never replace another run's observations.
  if (run.scope !== submitted) return { ...run, heldOperations };
  const labels = instructionLabels(language);
  const message = held
    ? labels.heldSaved
    : action === 'feedback'
      ? labels.feedbackSaved
      : action === 'read'
        ? labels.acknowledgeSaved
        : labels.runSaved;
  const notice =
    message + ' · ' + labels.revision + ' ' + submitted.revision + ' · ' + receipt.reference;
  if (action === 'run') return { ...startRun(submitted), heldOperations, notice };
  const notes = action === 'feedback' ? { ...run.notes, [feedbackStep]: '' } : run.notes;
  return { ...run, notes, notice };
}
