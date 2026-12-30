import type { UiText } from './interfaceLanguage';
import { formatUi } from './interfaceLanguage/issue';
import type { Assessment, SkillCoverage, SkillTarget } from './generated/types.gen';
import { leanId, leanIdHint, leanLabel } from './leanValues';
import { sameManual } from './skillsMaterials/reference';

export const skillLevels = [
  'Not demonstrated',
  'Observing',
  'Assisted',
  'Independent',
  'Trainer',
] as const;
const gapNames = {
  unassessed: 'Not assessed',
  below_target: 'Below target',
  expired: 'Expired',
  reverify: 'Re-verify',
  unavailable: 'Procedure unavailable',
  archived: 'Archived',
  name_conflict: 'Conflicting skill names',
} as const;

export function skillReasons(row: SkillCoverage, t: UiText = (key) => key) {
  return row.gaps.length
    ? row.gaps.map((gap) =>
        t(gap === 'unavailable' && row.target.manual ? 'Document unavailable' : gapNames[gap]),
      )
    : [t('Meets target')];
}

export function checkedSkills(rows: SkillCoverage[]) {
  const skills = new Map<string, string | null>();
  const key = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
  for (const { target, gaps } of rows) {
    const previous = skills.get(target.skill_id);
    if (gaps.includes('name_conflict') || (previous && key(previous) !== key(target.skill)))
      skills.set(target.skill_id, null);
    else if (previous === undefined) skills.set(target.skill_id, target.skill);
  }
  const items = rows.map(
    (row): SkillCoverage =>
      skills.get(row.target.skill_id) === null && !row.gaps.includes('name_conflict')
        ? { ...row, gaps: [...row.gaps, 'name_conflict'] }
        : row,
  );
  return { items, skills: [...skills] };
}

export function matrixRows(rows: SkillCoverage[]) {
  const { items, skills } = checkedSkills(rows);
  const people = new Map<
    string,
    { key: string; target: SkillTarget; entries: Map<string, SkillCoverage> }
  >();
  for (const item of items) {
    const { target } = item;
    const key = JSON.stringify([target.employee_id, target.station, target.shift]);
    const group = people.get(key) ?? { key, target, entries: new Map<string, SkillCoverage>() };
    group.entries.set(target.skill_id, item);
    people.set(key, group);
  }
  return { skills, employees: [...people.values()] };
}

export function targetProblem(
  target: SkillTarget,
  today?: string,
  previousPlan?: string | null,
  t: UiText = (key) => key,
) {
  if (
    ![target.employee_id, target.skill_id].every((id) => leanId.test(id)) ||
    (target.procedure_id && !leanId.test(target.procedure_id))
  )
    return t(leanIdHint);
  if (
    ![target.employee, target.skill, target.station, target.shift].every((field) =>
      leanLabel(field),
    )
  )
    return t('Enter the employee, skill, station and shift.');
  if (target.planned_on && !target.archived) {
    if (today && target.planned_on !== previousPlan && target.planned_on < today)
      return t('Plan the individual session for today or a later date.');
    if (target.due_on && target.planned_on > target.due_on)
      return t('Plan the session on or before the target date.');
  }
  return null;
}

export type AssessmentDraft = Omit<Assessment, 'assessed_on'> & { assessed_on?: string };

// A suggested date follows the current service day. A date explicitly entered
// (including clearing the input) is part of the supervisor's original evidence.
export function datedAssessment(draft: AssessmentDraft, today: string): Assessment {
  return { ...draft, assessed_on: draft.assessed_on ?? today };
}

export function assessmentProblem(
  row: SkillCoverage,
  evidence: Assessment,
  today: string,
  t: UiText = (key) => key,
) {
  if (
    !sameManual(row.target.manual, evidence.manual) ||
    (row.target.manual && row.gaps.includes('unavailable'))
  )
    return t('Check the approved document before recording the assessment.');
  if (!evidence.assessed_on || evidence.assessed_on > today)
    return t('Enter an assessment date no later than today.');
  if (evidence.expires_on && evidence.expires_on < evidence.assessed_on)
    return t('The expiry cannot be earlier than the assessment.');
  if (!evidence.evidence.trim())
    return t('Describe the observed result or reference the course or certificate.');
  if (evidence.original && !leanLabel(evidence.original.alt))
    return t('Describe the evidence image.');
  if (
    row.target.procedure_id &&
    (!row.current_revision ||
      row.current_revision !== evidence.procedure_revision ||
      row.target.procedure_id !== evidence.procedure_id)
  )
    return t('Check the current revision before recording the assessment.');
  if (row.reverify_on && evidence.assessed_on < row.reverify_on)
    return formatUi(
      t('Use an assessment performed on or after {date}, when re-verification was approved.'),
      { date: row.reverify_on },
    );
  return null;
}
