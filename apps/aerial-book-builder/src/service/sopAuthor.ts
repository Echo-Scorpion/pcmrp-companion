import type { ProcedureContent, ProcedureStep, StepText } from './generated/types.gen';
import { leanLabel } from './leanValues';

const emptyStep = () => ({ title: '', instruction: '', expected: '', warning: null });

export function plannedTime(steps: ProcedureStep[], parts = 1) {
  return steps.reduce(
    (total, step) => total + (step.planned_seconds ?? 0) + parts * (step.seconds_per_part ?? 0),
    0,
  );
}

export function timeLabel(seconds: number) {
  const hrs = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return (
    [hrs && hrs + ' h', minutes && minutes + ' min', seconds % 60 && (seconds % 60) + ' s']
      .filter(Boolean)
      .join(' ') || '0 s'
  );
}

export function insertStep(
  content: ProcedureContent,
  at: number,
  copy?: number,
  added?: ProcedureStep[],
): ProcedureContent {
  const extra = added ?? [emptyStep()];
  const count = content.steps.length;
  if (
    !Number.isInteger(at) ||
    at < 0 ||
    at > count ||
    !extra.length ||
    count + extra.length > 40 ||
    (copy != null &&
      (added !== undefined || !Number.isInteger(copy) || copy < 0 || copy >= count)) ||
    content.translations?.some((local) => local.steps.length !== count)
  )
    return content;
  const insert = <T>(steps: T[], values: T[]) => [
    ...steps.slice(0, at),
    ...values,
    ...steps.slice(at),
  ];
  return {
    ...content,
    steps: insert(content.steps, copy == null ? extra : [structuredClone(content.steps[copy])]),
    translations: content.translations?.map((t) => ({
      ...t,
      steps: insert(
        t.steps,
        copy == null
          ? extra.map((step) => alignTranslation({}, step))
          : [structuredClone(t.steps[copy])],
      ),
    })),
  };
}

export function stepCaptions(step: ProcedureStep) {
  return [...(step.photo ? [step.photo.alt] : []), ...(step.media ?? []).map((m) => m.alt)];
}

function photoKeys(step: ProcedureStep) {
  return [...(step.photo ? [step.photo.data] : []), ...(step.media ?? []).map((m) => m.sha256)];
}

function align<T>(next: string[], before: string[], values: T[] | undefined, blank: T): T[] {
  const used = new Set<number>();
  return next.map((k) => {
    const index = before.findIndex((old, i) => old === k && !used.has(i));
    used.add(index);
    return index < 0 ? blank : (values?.[index] ?? blank);
  });
}

export function alignTranslation(
  text: Partial<StepText>,
  step: ProcedureStep,
  before: ProcedureStep = step,
): StepText {
  const fields = align(
    (step.fields ?? []).map((f) => f.label),
    (before.fields ?? []).map((f) => f.label),
    text.fields,
    { label: '', text: '' },
  );
  return {
    ...emptyStep(),
    ...text,
    fields,
    captions: align(photoKeys(step), photoKeys(before), text.captions, ''),
    choices: align(step.check?.options ?? [], before.check?.options ?? [], text.choices, ''),
  };
}

export function editSourceStep(
  content: ProcedureContent,
  index: number,
  fields: Partial<ProcedureStep>,
): ProcedureContent {
  const before = content.steps[index];
  if (!before) return content;
  const step = { ...before, ...fields };
  // Dictation passes the unchanged prefix marks explicitly. A plain replacement
  // must never attach old emphasis to other words, even if their offsets fit.
  if (step.instruction !== before.instruction && !Object.hasOwn(fields, 'instruction_marks'))
    delete step.instruction_marks;
  if (step.expected !== before.expected && !Object.hasOwn(fields, 'expected_marks'))
    delete step.expected_marks;
  return {
    ...content,
    steps: content.steps.map((s, i) => (i === index ? step : s)),
    translations: content.translations?.map((t) => ({
      ...t,
      steps: t.steps.map((s, i) => (i === index ? alignTranslation(s, step, before) : s)),
    })),
  };
}

export function checkRequirement(step: ProcedureStep) {
  if (step.critical && step.check?.kind !== 'pass' && step.check?.kind !== 'measure')
    return {
      field: 'check',
      message: 'A critical step needs a pass or fail check or a measurement.' as const,
    };
  if (step.require_photo && !step.check)
    return { field: 'check', message: 'Choose a check for the photo.' as const };
  const list = step.check?.options ?? [];
  if (
    step.check?.kind === 'choice' &&
    (list.length < 2 || list.length > 12 || list.some((o) => !leanLabel(o)) || duplicates(list))
  )
    return { field: 'choices', message: 'Enter 2 to 12 different choices, one per line.' as const };
}

export function extraStepError(step: ProcedureStep, id: string) {
  const requirement = checkRequirement(step);
  if (requirement) return requirement.message;
  if (step.link && (!step.link.revision || step.link.procedure_id === id))
    return 'Choose a different approved procedure.' as const;
  for (const seconds of [step.planned_seconds, step.seconds_per_part]) {
    if (seconds != null && (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400))
      return 'Use whole seconds from 1 to 86,400.' as const;
  }
  if (step.media?.some((m) => !leanLabel(m.alt))) return 'Describe each image or video.' as const;
  if (
    step.fields?.some((f) => !leanLabel(f.label) || !f.text.trim()) ||
    duplicates((step.fields ?? []).map((f) => f.label))
  )
    return 'Fill in each detail and give it a different heading.' as const;
  return null;
}

function duplicates(values: string[]) {
  return new Set(values.map((o) => o.trim().toLowerCase())).size !== values.length;
}

export function translatedDetailsError(source: ProcedureStep, text: StepText) {
  if (
    (source.fields?.length ?? 0) !== (text.fields?.length ?? 0) ||
    text.fields?.some((f) => !leanLabel(f.label) || !f.text.trim())
  )
    return 'Translate each heading and detail.' as const;
  if (
    (source.check?.options?.length ?? 0) !== (text.choices?.length ?? 0) ||
    text.choices?.some((o) => !leanLabel(o)) ||
    duplicates(text.choices ?? [])
  )
    return 'Translate each choice separately.' as const;
  if (
    ((source.media?.length || source.photo_role || text.captions?.length) &&
      stepCaptions(source).length !== (text.captions?.length ?? 0)) ||
    text.captions?.some((c) => !leanLabel(c))
  )
    return 'Translate every image and video description.' as const;
  return null;
}
