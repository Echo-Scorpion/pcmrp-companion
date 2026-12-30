import type {
  ProcedureContent,
  ProcedureTranslation,
  ProcedureStep,
  SopTextMark,
} from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import { align } from '../procedureComparison/alignment';
import { languageCode } from '../procedureWork';
import { cells } from '../sopTranslation';
import { chooseModel, invalidDraft, type LocalModel } from './model';
import { applyModelTranslation, revisedRows, translateBlanks } from './translation';

type Cell = ReturnType<typeof cells>['rows'][number];
type Preview = Awaited<ReturnType<typeof translateBlanks>>;
type Confirmation = {
  use: number[];
  edits: Map<number, { text: string; marks?: SopTextMark[] }>;
  warnings: Map<number, 'keep' | 'remove'>;
};
type Source = { current: string; previous?: string; currentMarks?: SopTextMark[] };
type Removed = { at: number; previous: string; current: string };

export type LanguagePlan = {
  draft: ProcedureContent;
  local: ProcedureTranslation;
  working: ProcedureTranslation;
  fields: Map<number, Source>;
  removed: Removed[];
  stamp: string;
};
export type PreparedLanguage = { plan: LanguagePlan; preview: Preview; issue?: UiFailure };

export function emptyReview(): Confirmation {
  return { use: [], edits: new Map(), warnings: new Map() };
}

function valid(signal: AbortSignal, current: () => boolean) {
  signal.throwIfAborted();
  if (!current())
    throw new UiFailure(
      'The draft or your access changed. Discard these suggestions and reopen the translation.',
    );
}

// Bind a decision to the exact language, source, wording and formatting the reviewer
// saw. Ignore all picture bytes. These values exist only inside the open editor.
function stamp(draft: ProcedureContent, local: ProcedureTranslation) {
  return JSON.stringify([
    draft.procedure_id,
    draft.language,
    local.language,
    local.auto_translate_on_save,
    cells(draft, local, true).rows.map((r) => [r.step, r.field, r.original, r.value, r.formatting]),
    draft.steps.map((s) => s.check),
  ]);
}

// Capture a newly selected language's baseline before the first draft save.
// Changing the target language keeps the old text for comparison, but it is
// never treated as a translation into the new language automatically.
export function rememberSources(
  baselines: Map<string, ProcedureContent>,
  draft: ProcedureContent,
  before?: ProcedureContent,
  last?: ProcedureContent,
) {
  const targets = draft.translations ?? [];
  for (const language of baselines.keys())
    if (!targets.some((t) => t.language === language)) baselines.delete(language);
  for (const local of targets) {
    if (
      !local.auto_translate_on_save ||
      !languageCode.test(local.language) ||
      baselines.has(local.language)
    )
      continue;
    // A typed edit may pass through an empty or incomplete code first.
    const renamed = last?.translations?.some(
      (t) => t.language !== local.language && t.steps === local.steps,
    );
    if (renamed) {
      // No old language pair can vouch for a relabelled translation.
      baselines.set(local.language, { ...draft, language: '' });
    } else if (!before?.translations?.some((t) => t.language === local.language)) {
      baselines.set(local.language, draft);
    }
  }
}

function member(step: ProcedureStep, kind: string) {
  if (kind === 'Choice') return step.check?.options ?? [];
  if (kind === 'Media')
    return [...(step.photo ? [step.photo.data] : []), ...(step.media ?? []).map((m) => m.sha256)];
  return (step.fields ?? []).map((f) => f.label);
}

// Headings, choices and attached pictures may move independently of their
// step. Reuse the editor's identity rules before comparing their text.
function originalMember(old: ProcedureStep, next: ProcedureStep, field: string) {
  const match = /^(Choice|Media|Heading|Detail) (\d+)$/.exec(field);
  if (!match) return field;
  const [, kind, index] = match;
  const name = member(next, kind)[Number(index) - 1];
  const at = member(old, kind).indexOf(name);
  return at < 0 ? field : kind + ' ' + (at + 1);
}

function anchor(before: ProcedureContent | undefined, draft: ProcedureContent, language: string) {
  const previous = before?.translations?.find((t) => t.language === language);
  if (!before || !previous) return undefined;
  const fields = new Map(
    cells(before, previous, true).rows.map((row) => [row.step + '|' + row.field, row]),
  );
  // Do not stringify inline photo bytes each time a language is reviewed.
  const images = new Map<string, string>();
  function comparable(step: ProcedureStep) {
    if (!step.photo) return step;
    const key = step.photo.data;
    if (!images.has(key)) images.set(key, String(images.size));
    return { ...step, photo: { ...step.photo, data: images.get(key)! } };
  }
  const positions = align(before.steps.map(comparable), draft.steps.map(comparable));
  const oldSteps = new Map<number, number>();
  for (const row of positions)
    if (row.before != null && row.after != null) oldSteps.set(row.after, row.before);
  // A complete rewrite can lose both title and text anchors. Pair the sole
  // remaining step only if unambiguous. A collision prompts a fresh review.
  const missing = positions.filter((row) => row.before == null);
  const removed = positions.filter((row) => row.after == null);
  if (
    missing.length === 1 &&
    removed.length === 1 &&
    !missing[0].uncertain &&
    !removed[0].uncertain
  ) {
    oldSteps.set(missing[0].after!, removed[0].before!);
  }
  return (row: Cell) => {
    if (row.step === 'Procedure') return fields.get(row.step + '|' + row.field);
    const next = Number(row.step.slice(5)) - 1;
    const old = oldSteps.get(next);
    if (old != null)
      return fields.get(
        'Step ' + (old + 1) + '|' + originalMember(before.steps[old], draft.steps[next], row.field),
      );
    return undefined;
  };
}

export function planOnSave(
  draft: ProcedureContent,
  before?: ProcedureContent,
  confirmed: ReadonlyMap<string, ProcedureContent> = new Map(),
) {
  const translations = draft.translations ?? [];
  if (!translations.some((t) => t.auto_translate_on_save)) return [];
  const codes = [draft.language, ...translations.map((t) => t.language)];
  if (new Set(codes).size !== codes.length || !codes.every((c) => languageCode.test(c)))
    throw new UiFailure('Choose two different languages first.');
  const jobs: LanguagePlan[] = [];
  for (const local of translations) {
    if (!local.auto_translate_on_save) continue;
    const baseline = confirmed.get(local.language) ?? before;
    const previous = anchor(baseline, draft, local.language);
    const { rows, translated: working } = cells(draft, local);
    const fields = new Map<number, Source>();
    const removed: Removed[] = [];
    for (const [index, row] of rows.entries()) {
      if (!row.original.trim()) continue;
      const old = previous?.(row);
      const changed =
        previous &&
        (!old ||
          baseline?.language !== draft.language ||
          old.original !== row.original ||
          JSON.stringify(old.formatting?.source ?? []) !==
            JSON.stringify(row.formatting?.source ?? []));
      if (row.value.trim() && !changed) continue;
      fields.set(index, {
        previous: old?.original,
        current: row.value,
        currentMarks: row.formatting?.marks,
      });
      // Mask only a disposable copy. Both the current translation and the
      // approved edition remain intact until a human chooses every replacement.
      row.apply('');
    }
    if (previous)
      for (const row of cells(draft, local, true).rows) {
        if (row.field !== 'Warning' || row.original || !row.value.trim()) continue;
        const prior = previous(row);
        if (prior?.original || !prior)
          removed.push({
            at: Number(row.step.slice(5)) - 1,
            previous: prior?.original ?? '',
            current: row.value,
          });
      }
    if (fields.size || removed.length)
      jobs.push({ draft, local, working, fields, removed, stamp: stamp(draft, local) });
  }
  return jobs;
}

// Missing local models never lead to a remote request. Still present the same
// rows and checks, with a blank proposal the author may complete by hand.
function manual(plan: LanguagePlan, issue?: UiFailure): PreparedLanguage {
  const phrases = new Map<string, string>();
  for (const [i, row] of cells(plan.draft, plan.working).rows.entries())
    if (plan.fields.has(i)) phrases.set(row.original, '');
  const source = {
    draft: plan.draft,
    local: plan.working,
    phrases,
    hints: new Map<string, string>(),
  };
  return { plan, issue, preview: { ...source, rows: revisedRows(source) } };
}

export async function prepareLanguage(
  plan: LanguagePlan,
  models: readonly LocalModel[],
  signal: AbortSignal,
  current: () => boolean,
): Promise<PreparedLanguage> {
  valid(signal, current);
  if (!plan.fields.size) return manual(plan);
  const language = plan.draft.language,
    target = plan.local.language;
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, language === 'en' && target === 'es' ? 90_000 : 330_000);
  try {
    return await Promise.race([
      (async (): Promise<PreparedLanguage> => {
        const choice = await chooseModel(models, { kind: 'translate', language, target });
        valid(request.signal, current);
        if (!choice.model) return manual(plan, choice.issue);
        const preview = await translateBlanks(
          choice.model,
          request.signal,
          plan.draft,
          plan.working,
        );
        valid(request.signal, current);
        if (
          preview.rows.length !== plan.fields.size ||
          preview.rows.some((row) => !plan.fields.has(row.index))
        )
          throw Error();
        return { plan, preview };
      })(),
      new Promise<never>((_, reject) =>
        request.signal.addEventListener('abort', () => reject(Error()), { once: true }),
      ),
    ]);
  } catch {
    valid(signal, current);
    return manual(
      plan,
      new UiFailure(
        request.signal.aborted
          ? 'The local model timed out. Try again or enter the text by hand.'
          : invalidDraft,
      ),
    );
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

export function reviewRows(result: PreparedLanguage, review: Confirmation) {
  return revisedRows(result.preview, review.edits).map((row) => {
    const field = result.plan.fields.get(row.index)!;
    return { ...row, ...field, individual: row.individual || !!field.current.trim() };
  });
}

export function readyToApply(result: PreparedLanguage, review: Confirmation) {
  const rows = reviewRows(result, review);
  return (
    rows.length === result.plan.fields.size &&
    rows.every((row) => !!row.proposed && review.use.includes(row.index)) &&
    result.plan.removed.every((row) => review.warnings.has(row.at))
  );
}

export function acceptReview(
  draft: ProcedureContent,
  prepared: PreparedLanguage[],
  decisions: Confirmation[],
  signal: AbortSignal,
  current: () => boolean,
): ProcedureContent {
  valid(signal, current);
  const replacements = new Map<ProcedureTranslation, ProcedureTranslation>();
  for (const [index, result] of prepared.entries()) {
    const { plan, preview } = result;
    const choice = decisions[index];
    if (
      plan.draft !== draft ||
      !draft.translations?.includes(plan.local) ||
      replacements.has(plan.local) ||
      stamp(draft, plan.local) !== plan.stamp ||
      !choice ||
      !readyToApply(result, choice)
    )
      throw new UiFailure('The source or translation changed. Request a fresh translation.');
    const text = plan.fields.size
      ? applyModelTranslation(
          draft,
          plan.working,
          preview,
          reviewRows(result, choice),
          choice.edits,
        )
      : cells(draft, plan.local).translated;
    const touched = new Set(
      preview.rows.flatMap((row) =>
        row.step === 'Procedure' ? [] : [Number(row.step.slice(5)) - 1],
      ),
    );
    for (const { at } of plan.removed)
      if (choice.warnings.get(at) === 'remove') {
        text.steps[at].warning = null;
        touched.add(at);
      }
    text.steps = text.steps.map((step, i) => (touched.has(i) ? step : plan.local.steps[i]));
    replacements.set(plan.local, text);
  }
  return { ...draft, translations: draft.translations?.map((t) => replacements.get(t) ?? t) };
}
