import type { ProcedureStep } from './generated/types.gen';
import type { StepEntries } from './procedureRun';
import { answerResult } from './procedureWork';

export function progressOf(steps: ProcedureStep[], run: StepEntries) {
  const missing: number[] = [];
  let failed = false;
  let partial = false;
  for (const [n, step] of steps.entries()) {
    if (!step.check) continue;
    const value = run.answers[n] ?? '';
    const photo = run.proof[n];
    const result = answerResult(step.check, value);
    if (result === 'fail') failed = true;
    if (result === 'missing' || ((photo || step.require_photo) && !photo?.alt.trim())) {
      missing.push(n);
      // Never discard a partial observation, even when another step failed.
      if (value.trim() || run.comments[n]?.trim() || photo) partial = true;
    }
  }
  const stopped = failed && missing.length > 0 && !partial;
  return { missing, failed, stopped, incomplete: missing.length > 0 && !stopped };
}
