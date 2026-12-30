import type { SkillsObservedResult, TrainingEvent } from '../generated/types.gen';

// This view can outlive its initial read. A substituted, restricted or paged reply cannot
// stand in for the one assessment that created this observation.
export function sessionProof(
  row: SkillsObservedResult,
  skillId: string,
  events: TrainingEvent[],
  next: number | null,
) {
  const event = events[0];
  const proof = event?.assessment;
  if (
    next !== null ||
    events.length !== 1 ||
    !proof ||
    proof.kind !== 'observed' ||
    (row.skill_id && row.skill_id !== skillId) ||
    event.version !== row.version ||
    event.target.employee_id !== row.employee_id ||
    event.target.skill_id !== skillId ||
    event.recorded_by !== row.recorded_by ||
    event.recorded_at !== row.recorded_at ||
    proof.trainer !== row.trainer ||
    proof.evidence !== row.evidence ||
    proof.level !== row.level ||
    Boolean(proof.original) !== row.has_photo ||
    (event.has_signatures && !proof.signatures)
  )
    return null;
  return proof;
}
