import type { UiText } from '../interfaceLanguage';
import type { ProcedureContent, ProcedureStep } from '../generated/types.gen';
import { leanLabel } from '../leanValues';
import { canFill } from '../procedureImport/mapping';
import { moveStep, newStep } from '../procedureWork';
import { insertStep } from '../sopAuthor';

export type StepLayout = { title: string; headings: string[] };

export function headingsFrom(step: ProcedureStep): StepLayout {
  return { title: '', headings: (step.fields ?? []).map((field) => field.label) };
}

export const layouts = {
  safety: { title: 'Safety', headings: ['Hazard', 'Protection'] },
  setup: { title: 'Setup', headings: ['Tools and materials', 'Setup point'] },
  inspection: { title: 'Inspection', headings: ['Inspection point', 'Acceptance criteria'] },
};

function validLabel(value: string) {
  return leanLabel(value) && !/[\p{C}\p{Z}]/u.test(value.replaceAll(' ', ''));
}

export function layoutStart(draft: ProcedureContent) {
  return draft.steps.length - Number(canFill(draft));
}

export function layoutProblem(
  draft: ProcedureContent,
  rows: StepLayout[],
  t: UiText = (key) => key,
) {
  const at = layoutStart(draft);
  if (!rows.length) return t('Choose a layout.');
  if (at + rows.length > 40) return t('This layout would exceed 40 steps. Choose fewer steps.');
  if (draft.translations?.some((t) => t.steps.length !== draft.steps.length))
    return t('Align the translations with the source steps first.');
  for (const [i, row] of rows.entries()) {
    const name = t('Step') + ' ' + (at + i + 1) + ' · ';
    if (!validLabel(row.title)) return name + t('Enter a printable title of up to 96 characters.');
    const labels = row.headings.map((label) => label.trim().toLowerCase());
    if (
      labels.length > 4 ||
      new Set(labels).size !== labels.length ||
      !row.headings.every(validLabel)
    )
      return name + t('Use up to four different headings. Fill in or remove each blank.');
  }
}

export function applyLayout(draft: ProcedureContent, rows: StepLayout[]) {
  const problem = layoutProblem(draft, rows);
  if (problem) throw new Error(problem);
  const at = layoutStart(draft);
  const steps = rows.map(({ title, headings }) => ({
    ...newStep(),
    title: title.trim(),
    fields: headings.map((label) => ({ label: label.trim(), text: '' })),
  }));
  const prior = at < draft.steps.length ? moveStep(draft, at, -1) : draft;
  return { at, draft: insertStep(prior, at, undefined, steps) };
}
