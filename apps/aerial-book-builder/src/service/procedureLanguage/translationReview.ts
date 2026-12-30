import { UiFailure } from '../interfaceLanguage/issue';
import type {
  ProcedureContent,
  ProcedureResponse,
  ProcedureSummary,
  ProcedureTranslation,
  SopTextMark,
} from '../generated/types.gen';
import { cells } from '../sopTranslation';
import { stepOrigins } from '../procedureComparison/alignment';
import { validMarks } from '../procedureFormatting/format';
import { languageCode } from '../procedureWork';

type Reference = Pick<ProcedureSummary, 'procedure_id' | 'revision' | 'status' | 'languages'>;
type Approval = Pick<ProcedureResponse, 'held' | 'content' | 'links_changed'> & {
  selected: Reference;
  current: Reference | null;
};

export function offersTranslation(item: Reference, source: string, target: string) {
  return (
    item.status === 'approved' &&
    source !== target &&
    languageCode.test(source) &&
    languageCode.test(target) &&
    item.languages[0] === source &&
    item.languages.includes(target)
  );
}

export type Suggestion = {
  index: number;
  step: string;
  field: string;
  original: string;
  proposed: string | null;
  marks?: SopTextMark[];
  reason?: 'conflict' | 'values' | 'length' | 'duplicate';
};

// Keep literals in reading order. Decimal punctuation, repeated quantities and the
// case of a unit matter. A difference asks for a human check, never a conversion.
const units = new Set(
  (
    'mm cm m km µm μm nm ft yd mil inch inches in-lb lb-in lb-ft ft-lb ft-lbs in-lbs N-m ' +
    'mg g kg oz lb lbs lbf N kN Nm N·m Pa kPa MPa psi bar mbar rpm RPM ' +
    'mL ml L l s sec min h hr Hz kHz mA V kV W kW Ω kΩ mm/s m/s m/min'
  ).split(' '),
);

function measurementUnits(draft: ProcedureContent) {
  return new Map(draft.steps.map((step, n) => ['Step ' + (n + 1), step.check?.unit]));
}

export function literals(text: string, unit?: string | null) {
  const tokens =
    text.match(
      /\p{L}[\p{L}\p{M}0-9]*(?:[._:/·-][\p{L}\p{M}0-9]+)*|(?:[+−-]\s*)?[.,]?\p{N}+(?:[.,/]\p{N}+)*[A-Za-z]*|°\s*[CFK]\b|(?<=\p{N})["']|[°<=>≤≥±%‰×Ø⌀#″′]/gu,
    ) ?? [];
  return tokens
    .map((t) => t.trim())
    .filter(
      (token, index) =>
        /[\p{N}<=>≤≥±%‰×Ø⌀#″′°"']/u.test(token) ||
        units.has(token) ||
        token === unit ||
        (/^[A-Z]$/.test(token) && /^rev(?:ision)?$/i.test(tokens[index - 1] ?? '')) ||
        /^[A-Z]{2,}(?:[-_./:][A-Za-z]+)*$/.test(token) ||
        ((token === 'in' || token === 'A') && /\p{N}$/u.test(tokens[index - 1] ?? '')),
    );
}

export function changedValues(source: string, translated: string, unit?: string | null) {
  const before = literals(source, unit),
    after = literals(translated, unit);
  if (before.length !== after.length || before.some((value, n) => value !== after[n]))
    return { before, after };
}

export function reviewTranslations(
  draft: ProcedureContent,
  local: ProcedureTranslation,
  item: Reference,
  approval: Approval,
) {
  const { content } = approval;
  const matches = content.translations?.filter((t) => t.language === local.language);
  if (
    ![item, approval.selected, approval.current].every(
      (summary) =>
        summary &&
        summary.procedure_id === item.procedure_id &&
        summary.revision === item.revision &&
        offersTranslation(summary, draft.language, local.language),
    ) ||
    approval.held ||
    approval.links_changed?.length ||
    content.procedure_id !== item.procedure_id ||
    content.language !== draft.language ||
    matches?.length !== 1 ||
    matches[0].steps.length !== content.steps.length
  )
    throw new UiFailure(
      'Choose a current approved procedure with this language pair and up-to-date links.',
    );
  const reviewed = matches[0];
  const phrases = new Map<string, string | null>();
  const emphasis = new Map<string, { source?: SopTextMark[]; marks?: SopTextMark[] } | undefined>();
  for (const { original, value, formatting } of cells(content, reviewed).rows) {
    if (!original.trim() || !value.trim()) continue;
    const previous = phrases.get(original);
    phrases.set(original, previous === undefined || previous === value ? value : null);
    if (previous === undefined) emphasis.set(original, formatting);
    else if (JSON.stringify(emphasis.get(original)) !== JSON.stringify(formatting))
      emphasis.set(original, undefined);
  }
  const { rows } = cells(draft, local);
  return reviewPhrases(draft, local, phrases).map((row) => {
    const previous = emphasis.get(row.original);
    const current = rows[row.index].formatting;
    if (
      !row.proposed ||
      !current ||
      !previous?.marks?.length ||
      JSON.stringify(previous.source ?? []) !== JSON.stringify(current.source ?? []) ||
      !validMarks(row.proposed, previous.marks)
    )
      return row;
    return { ...row, marks: previous.marks.map((mark) => ({ ...mark })) };
  });
}

export function reviewPhrases(
  draft: ProcedureContent,
  local: ProcedureTranslation,
  phrases: ReadonlyMap<string, string | null>,
  edits?: ReadonlyMap<number, { text: string }>,
) {
  const measurements = measurementUnits(draft);
  const { rows } = cells(draft, local);
  const choices = new Map<string, number>();
  const choiceKey = (step: string, text: string) => step + ' ' + text.trim().toLowerCase();
  for (const [index, { step, field, original, value }] of rows.entries()) {
    if (!field.startsWith('Choice ')) continue;
    const text = value.trim() || (edits?.get(index)?.text.trim() ?? phrases.get(original));
    if (!text) continue;
    const key = choiceKey(step, text);
    choices.set(key, (choices.get(key) ?? 0) + 1);
  }
  return rows.flatMap<Suggestion>(({ step, field, original, value, limit }, index) => {
    const proposed = edits?.get(index)?.text.trim() ?? phrases.get(original);
    if (value.trim() || proposed === undefined) return [];
    const row = { index, step, field, original };
    if (!proposed) return [{ ...row, proposed: null, reason: 'conflict' }];
    if (Array.from(proposed).length > limit) return [{ ...row, proposed: null, reason: 'length' }];
    if (field.startsWith('Choice ') && (choices.get(choiceKey(step, proposed)) ?? 0) > 1)
      return [{ ...row, proposed: null, reason: 'duplicate' }];
    if (changedValues(original, proposed, measurements.get(step)))
      return [{ ...row, proposed: null, reason: 'values' }];
    return [{ ...row, proposed }];
  });
}

export function applyTranslations(
  draft: ProcedureContent,
  local: ProcedureTranslation,
  item: Reference,
  fresh: Approval,
  selection: Suggestion[],
) {
  return insertReviewedText(draft, local, reviewTranslations(draft, local, item, fresh), selection);
}

export function insertReviewedText(
  draft: ProcedureContent,
  local: ProcedureTranslation,
  checked: Suggestion[],
  selection: Suggestion[],
) {
  const available = new Map(checked.map((row) => [row.index, row]));
  const { rows, translated } = cells(draft, local);
  for (const chosen of selection) {
    const match = available.get(chosen.index);
    if (
      !match?.proposed ||
      match.proposed !== chosen.proposed ||
      JSON.stringify(match.marks ?? []) !== JSON.stringify(chosen.marks ?? []) ||
      match.original !== chosen.original ||
      match.step !== chosen.step ||
      match.field !== chosen.field
    ) {
      throw new UiFailure('The draft or its reference changed. Preview the suggestions again.');
    }
    rows[chosen.index].apply(match.proposed, match.marks);
  }
  return translated;
}

export function translationFields(
  draft: ProcedureContent,
  local: ProcedureTranslation,
  original?: ProcedureContent,
  origins?: ReadonlyMap<number, number>,
) {
  const earlier = original?.translations?.find((t) => t.language === local.language);
  const measurements = measurementUnits(draft);
  const previous = new Map(
    original && earlier
      ? cells(original, earlier, true).rows.map((row) => [row.step + row.field, row])
      : [],
  );
  const previousSteps = new Map([['Procedure', 'Procedure']]);
  if (original && earlier)
    for (const [next, old] of origins ?? stepOrigins(original.steps, draft.steps))
      previousSteps.set('Step ' + (next + 1), 'Step ' + (old + 1));
  return cells(draft, local, true).rows.map(
    ({ step, field, original: source, value, limit, formatting }, index) => {
      const label = previousSteps.get(step);
      const old = label ? previous.get(label + field) : undefined;
      const stale =
        old &&
        value.trim() &&
        old.value === value &&
        (source !== old.original || draft.language !== original?.language);
      const emphasisChanged = !!(
        old &&
        value.trim() &&
        old.value === value &&
        source === old.original &&
        JSON.stringify(old.formatting?.source) !== JSON.stringify(formatting?.source) &&
        JSON.stringify(old.formatting?.marks) === JSON.stringify(formatting?.marks)
      );
      return {
        index,
        step,
        field,
        original: source,
        value,
        limit,
        formatting,
        emphasisChanged,
        required: field !== 'Warning' || !!source,
        previous: stale ? old.original : undefined,
        difference:
          source.trim() && value.trim()
            ? changedValues(source, value, measurements.get(step))
            : undefined,
      };
    },
  );
}

export type Field = ReturnType<typeof translationFields>[number];

export function editField(
  draft: ProcedureContent,
  local: ProcedureTranslation,
  index: number,
  value: string,
  marks?: SopTextMark[],
) {
  const { rows, translated } = cells(draft, local, true);
  rows[index].apply(value, marks);
  return translated;
}

export function needsCheck(field: Field) {
  return !!field.difference || field.previous !== undefined || field.emphasisChanged;
}

export function isBlank(field: Field) {
  return field.required && !field.value.trim();
}

export function nextField(fields: Field[], after: number, kind: 'blank' | 'check' = 'blank') {
  for (let n = 1; n <= fields.length; n++) {
    const index = (after + n) % fields.length;
    if (kind === 'blank' ? isBlank(fields[index]) : needsCheck(fields[index])) return index;
  }
  return -1;
}
