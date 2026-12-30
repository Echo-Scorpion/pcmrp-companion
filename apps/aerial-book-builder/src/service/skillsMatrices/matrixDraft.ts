import type { UiText } from '../interfaceLanguage';
import type {
  SkillsMatrices,
  SkillsMatrixEdition,
  SkillsMatrixSave,
  SkillsMatrixChoice,
} from '../generated/types.gen';
import { leanId, leanLabel } from '../leanValues';

export type MatrixDraft = Omit<SkillsMatrixSave, 'expected_context'>;
const canonical = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

export function sameSkill(saved?: SkillsMatrixChoice, current?: SkillsMatrixChoice) {
  return (
    !!saved &&
    current?.skill_id === saved.skill_id &&
    canonical(current.skill) === canonical(saved.skill) &&
    (!saved.procedure_id || current.procedure_id === saved.procedure_id)
  );
}

export function draftChoices(data: SkillsMatrices, value: MatrixDraft) {
  // A new approved column may have no target yet. Existing unavailable references
  // still require review, and the service checks every proposed link again at save.
  const known = new Set(data.choices.map((item) => item.skill_id));
  for (const item of data.selected?.definition.skills ?? []) known.add(item.skill_id);
  return [
    ...value.skills.filter((s) => s.procedure_id === s.skill_id && !known.has(s.skill_id)),
    ...data.choices,
  ];
}

export function matrixDraft(
  actor: string,
  source?: SkillsMatrixEdition,
  copy = false,
): MatrixDraft {
  const previous = source?.definition;
  const editing = !!source && !copy;
  return {
    matrix_id: editing
      ? source.matrix_id
      : 'M-' + crypto.randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase(),
    expected_version: editing ? source.version : '0',
    name: previous ? (copy ? ('Copy of ' + previous.name).slice(0, 96) : previous.name) : '',
    description: previous?.description ?? null,
    supervisor_sid: editing ? source.definition.supervisor_sid : actor,
    ...(editing && previous?.second_supervisor_sid
      ? { second_supervisor_sid: previous.second_supervisor_sid }
      : {}),
    employees: previous?.employees ?? [],
    skills: previous?.skills ?? [],
    levels: previous?.levels ?? [
      'Watch an experienced person demonstrate the work.',
      'Perform the work with help.',
      'Perform the work independently.',
      'Teach and check another person’s work.',
    ],
    archived: false,
    ...(previous?.display ? { display: previous.display } : {}),
    ...(previous?.require_signatures ? { require_signatures: true } : {}),
    ...(editing && previous?.archived ? { restore: true } : {}),
    ...(source && copy
      ? { copied_from: { matrix_id: source.matrix_id, version: source.version } }
      : {}),
  };
}

export function retireMatrix(edition: SkillsMatrixEdition): MatrixDraft {
  return { ...matrixDraft(edition.definition.supervisor_sid, edition), archived: true };
}

export function matrixProblem(value: MatrixDraft, data: SkillsMatrices, t: UiText = (key) => key) {
  if (!leanLabel(value.name)) return t('Enter a matrix name.');
  if (!leanId.test(value.matrix_id) || value.matrix_id === value.copied_from?.matrix_id)
    return t('Choose a different matrix code.');
  if (!data.supervisors.some((account) => account.sid === value.supervisor_sid))
    return t('Choose a current Skills supervisor.');
  if (
    value.second_supervisor_sid &&
    (value.second_supervisor_sid === value.supervisor_sid ||
      !data.supervisors.some((account) => account.sid === value.second_supervisor_sid))
  )
    return t('Choose a different current supervisor or remove the second supervisor.');
  if (!value.employees.length) return t('Choose at least one person.');
  const people = new Set(data.people.map((p) => p.employee_id));
  for (const entry of value.new_people ?? []) {
    if (people.has(entry.employee_id) || !value.employees.includes(entry.employee_id))
      return t(
        'Review an existing employee ID before saving. Uncheck the staged entry and select the current person.',
      );
    people.add(entry.employee_id);
  }
  if (
    value.employees.length > 100 ||
    new Set(value.employees).size !== value.employees.length ||
    value.employees.some((id) => !people.has(id))
  )
    return t('Review the selected people. Remove unavailable entries and select up to 100 people.');
  if (!value.skills.length) return t('Choose at least one skill.');
  if (
    value.skills.some(
      (item) =>
        item.minimum != null &&
        (!Number.isInteger(item.minimum) ||
          item.minimum < 1 ||
          item.minimum > value.employees.length),
    )
  )
    return t('Choose a staffing minimum from 1 to the number of people selected.');
  const current = new Map(draftChoices(data, value).map((s) => [s.skill_id, s]));
  if (
    value.skills.length > 30 ||
    new Set(value.skills.map((s) => s.skill_id)).size !== value.skills.length ||
    value.skills.some(
      (s) =>
        !sameSkill(s, current.get(s.skill_id)) ||
        !Number.isInteger(s.level) ||
        s.level < 1 ||
        s.level > 4,
    )
  )
    return t('Review the selected skills. Remove outdated entries and select up to 30 skills.');
  if (
    value.levels.some((l) => !l.trim() || l.length > 1200) ||
    new Set(value.levels.map(canonical)).size !== 4
  )
    return t('Give each level a different description.');
  return null;
}
