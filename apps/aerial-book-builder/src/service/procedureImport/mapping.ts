import type { UiText } from '../interfaceLanguage';
import { formatUi, UiFailure } from '../interfaceLanguage/issue';
import type { ProcedureContent, ProcedureStep } from '../generated/types.gen';
import { newStep } from '../procedureWork';
import type { ImportRow, Source } from './source';
import { leanLabel } from '../leanValues';

export type Placement = 'append' | 'fill';

export function splitStep(source: Source, at: number, cursor: number): Source {
  const rows = [...source.rows];
  const current = rows[at];
  const left = current.instruction.slice(0, cursor);
  const right = current.instruction.slice(cursor);
  if (!left.trim() || !right.trim() || /\p{Cs}$/u.test(left))
    throw new UiFailure('Place the cursor between two parts of the instruction, then split.');
  if (rows.length >= 500)
    throw new UiFailure('Finish or remove some steps before splitting this file again.');
  const title = 'Step ' + (at + 2);
  rows.splice(
    at,
    1,
    { ...current, instruction: left },
    {
      ...current,
      title,
      suggestedTitle: title,
      instruction: right,
      expected: '',
      warning: '',
      includePhoto: false,
      caption: '',
    },
  );
  return { ...source, rows };
}

export function splitLongInstructions(source: Source): Source {
  let result = source;
  for (let i = 0; i < result.rows.length; i++) {
    const row = result.rows[i];
    if (!row.selected || row.instruction.length <= 1200) continue;
    // Prefer a line or sentence ending near the limit. Never split a single
    // uninterrupted word, measurement or part number automatically.
    const prefix = row.instruction.slice(0, 1200);
    let sentence = 0,
      word = 0;
    for (const match of prefix.matchAll(/\s+/gu)) {
      const index = match.index!;
      word = index + match[0].length;
      if (match[0].includes('\n') || '.!?'.includes(prefix[index - 1])) sentence = word;
    }
    const cursor = sentence >= 600 ? sentence : word;
    if (!cursor || !prefix.slice(0, cursor).trim())
      throw new UiFailure('No safe break in step {step}. Place the cursor and split it manually.', {
        step: i + 1,
      });
    result = splitStep(result, i, cursor);
  }
  return result;
}

export function joinNext(source: Source, at: number): Source {
  const rows = [...source.rows];
  const current = rows[at],
    next = rows[at + 1];
  if (!next || current.selected !== next.selected)
    throw new UiFailure('Select both adjacent steps or leave both unchecked before joining them.');
  if (
    source.kind === 'pdf' &&
    (current.parts[0] !== next.parts[0] || next.includePhoto || next.caption)
  )
    throw new UiFailure('Keep separate PDF pages and photos on their own steps.');
  if (next.warning || next.expected || (next.title && next.title !== next.suggestedTitle))
    throw new UiFailure(
      'The next step has an edited title, warning or result. Move those details first.',
    );
  rows.splice(at, 2, {
    ...current,
    instruction: current.instruction + '\n' + next.instruction,
    parts: Array.from(new Set([...current.parts, ...next.parts])),
  });
  return { ...source, rows };
}

// Preserve checks, timing, local media, and any new step fields we don't understand.
function blank(step: object) {
  return Object.values(step).every(
    (value) =>
      value == null ||
      value === false ||
      (typeof value === 'string' && !value.trim()) ||
      (Array.isArray(value) && value.length === 0),
  );
}

export function canFill(draft: ProcedureContent) {
  const at = draft.steps.length - 1;
  return (
    at >= 0 &&
    blank(draft.steps[at]) &&
    (draft.translations ?? []).every(
      (t) => t.steps.length === draft.steps.length && blank(t.steps[at]),
    )
  );
}

// Match LeanLabel and LeanText. Keep the source visible so the author can
// resolve unsupported characters rather than stripping them from a quantity.
function label(text: string) {
  return text.length <= 96 && leanLabel(text) && !/[\p{Z}\p{C}]/u.test(text.replaceAll(' ', ''));
}
export function rowProblem(row: ImportRow, t: UiText = (key) => key) {
  if (!label(row.title)) return t('Enter a printable step title of up to 96 characters.');
  if (row.includePhoto && (!row.parts[0].photo || (row.caption && !label(row.caption))))
    return t('Use a printable photo description of up to 96 characters.');
  if (!row.instruction.trim() && !row.includePhoto)
    return t('Enter an instruction or include the page photo.');
  for (const [name, text] of [
    ['Instruction', row.instruction],
    ['Warning', row.warning],
    ['Expected result', row.expected],
  ] as const) {
    if (text.length > 1200)
      return formatUi(t('{field} exceeds 1,200 characters. Split or edit this step.'), {
        field: t(name),
      });
    if (/[\p{Z}\p{C}]/u.test(text.replace(/[ \r\n\t]/g, '')))
      return formatUi(
        t('{field} contains hidden characters. Check the original and replace them.'),
        { field: t(name) },
      );
  }
  return null;
}

export function mapDraft(
  draft: ProcedureContent,
  source: Source,
  placement: Placement,
  t: UiText = (key) => key,
) {
  if (draft.translations?.some((t) => t.steps.length !== draft.steps.length))
    throw new UiFailure('Align the translations with the existing source steps first.');
  if (placement === 'fill' && !canFill(draft))
    throw new UiFailure('Only a final step that is empty in every language can be filled.');
  const at = draft.steps.length - Number(placement === 'fill');
  const selected = source.rows.filter((r) => r.selected);
  if (!selected.length) throw new UiFailure('Select at least one step.');
  if (at + selected.length > 40)
    throw new UiFailure(
      'Each procedure holds 40 steps. Select up to {count} or start another procedure.',
      { count: 40 - at },
    );
  for (const row of selected) {
    const problem = rowProblem(row, t);
    if (problem) throw Error(problem);
  }
  const steps = selected.map<ProcedureStep>(
    ({ title, instruction, expected, warning, parts, includePhoto, caption }) => ({
      ...newStep(),
      title,
      instruction,
      expected,
      warning: warning.trim() ? warning : null,
      ...(includePhoto && parts[0].photo ? { photo: { ...parts[0].photo, alt: caption } } : {}),
    }),
  );
  const content: ProcedureContent = {
    ...draft,
    steps: [...draft.steps.slice(0, at), ...steps],
    translations: draft.translations?.map((t) => ({
      ...t,
      steps: [
        ...t.steps.slice(0, at),
        ...steps.map((step) => (step.photo ? { ...newStep(), captions: [''] } : newStep())),
      ],
    })),
  };
  return { content, at, remaining: source.rows.filter((r) => !r.selected) };
}
