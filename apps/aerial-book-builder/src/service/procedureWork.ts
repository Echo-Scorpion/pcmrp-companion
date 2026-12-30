import type { UiText } from './interfaceLanguage';
import { formatUi, UiFailure } from './interfaceLanguage/issue';
import Big from 'big.js';
import type {
  ProcedureCheck,
  ProcedureContent,
  ProcedureResponse,
  ProcedureStep,
  StepText,
} from './generated/types.gen';
import { leanCode, leanId, leanIdHint, leanLabel } from './leanValues';
import type { ProcedureLink } from './leanHooks';
import { extraStepError, translatedDetailsError } from './sopAuthor';
import { checkCover } from './sopCoverWork';
import { formattingProblem } from './procedureFormatting/format';

export const languageCode = /^[a-z]{2,3}(-[A-Z]{2})?$/;
const decimal = /^-?(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?$/;

export function operationText(name?: string | null, id?: number | null, label = 'Operation') {
  return id == null ? name : label + ' ' + id + ' · ' + name;
}

// A page also carries the live Inventory session, callbacks and command state.
// None of those should become part of a saved selection or its print reload key.
export function procedureLink(link: ProcedureLink): ProcedureLink {
  return {
    copyId: link.copyId,
    task: link.task && { task_id: link.task.task_id, due_on: link.task.due_on },
    procedureId: link.procedureId,
    revision: link.revision,
    partNumber: link.partNumber,
    job: link.job,
    operation: link.operation,
    operationId: link.operationId,
    occurrence: link.occurrence,
    serial: link.serial,
  };
}

export function operationFields({ job, operation, operationId }: ProcedureLink) {
  return {
    job: job || null,
    operation: operation || null,
    operation_id: operationId,
  };
}

export function validOperationLink({ job, operation, operationId }: ProcedureLink) {
  if (operation !== undefined && (!operation.trim() || Array.from(operation).length > 256))
    return false;
  return (
    operationId === undefined ||
    (!!job?.trim() &&
      !!operation &&
      Number.isInteger(operationId) &&
      operationId >= 1 &&
      operationId <= 40)
  );
}
export const newStep = (): ProcedureStep => ({
  title: '',
  instruction: '',
  expected: '',
  warning: null,
});
export function newProcedure(link: ProcedureLink): ProcedureContent {
  return {
    procedure_id: '',
    title: '',
    language: 'en',
    station: '',
    part_number: link.partNumber || null,
    operation: link.operation || null,
    occurrence: link.occurrence || null,
    revision_note: '',
    requires_reverification: true,
    signoffs: 1,
    steps: [newStep()],
    translations: [],
  };
}

export function parseStation(value: string) {
  const code = leanCode(value);
  const id = code.startsWith('SOP/') ? code.slice(4) : code;
  return leanId.test(id) ? { procedureId: id } : null;
}

export function languageName(language: string) {
  return languageNameIn(language, 'en');
}
export function languageNameIn(language: string, locale: string) {
  if (!languageCode.test(language)) return language;
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(language) ?? language;
  } catch {
    return language;
  }
}

export function displayedProcedure(content: ProcedureContent, language: string) {
  if (language === content.language) return { title: content.title, steps: content.steps };
  const translation = content.translations?.find((entry) => entry.language === language);
  if (!translation || translation.steps.length !== content.steps.length)
    throw new UiFailure('This translation is unavailable for the selected revision.');
  return {
    title: translation.title,
    steps: content.steps.map((step, n) => {
      const text = translation.steps[n];
      const captions = text.captions;
      return {
        ...step,
        ...text,
        // An unstyled translation must never inherit selections from another language.
        instruction_marks: text.instruction_marks,
        expected_marks: text.expected_marks,
        fields: text.fields,
        photo: step.photo && captions?.[0] ? { ...step.photo, alt: captions[0] } : step.photo,
        media: step.media?.map((media, index) => ({
          ...media,
          alt: captions?.[index + Number(!!step.photo)] ?? media.alt,
        })),
      };
    }),
  };
}

function reorder<T>(values: T[], from: number, to: number) {
  const result = [...values];
  const [moved] = result.splice(from, 1);
  if (to >= 0) result.splice(to, 0, moved);
  return result;
}

export function moveStep(content: ProcedureContent, from: number, to: number) {
  // Only -1 means remove. A stale drag or a misaligned restored translation
  // must never pass a partial position through Array.splice's coercions.
  const count = content.steps.length;
  if (
    !Number.isInteger(from) ||
    from < 0 ||
    from >= count ||
    !Number.isInteger(to) ||
    to < -1 ||
    to >= count ||
    from === to ||
    content.translations?.some((copy) => copy.steps.length !== count)
  )
    return content;
  return {
    ...content,
    steps: reorder(content.steps, from, to),
    translations: content.translations?.map((t) => ({ ...t, steps: reorder(t.steps, from, to) })),
  };
}

function complete(step: StepText) {
  return (
    leanLabel(step.title) &&
    step.instruction.trim() &&
    step.expected.trim() &&
    step.instruction.length <= 1200 &&
    step.expected.length <= 1200 &&
    (!step.warning || step.warning.trim())
  );
}

export function measurementProblem(check: ProcedureStep['check']) {
  if (check?.kind !== 'measure') return;
  const { unit, minimum, maximum } = check;
  if (!leanLabel(unit, 12))
    return { field: 'unit', message: 'Enter the measurement unit, up to 12 characters.' as const };
  if (!minimum || !decimal.test(minimum))
    return { field: 'minimum', message: 'Enter a minimum with up to six decimal places.' as const };
  if (!maximum || !decimal.test(maximum))
    return { field: 'maximum', message: 'Enter a maximum with up to six decimal places.' as const };
  if (Big(minimum).gt(maximum))
    return {
      field: 'minimum',
      message: 'The minimum exceeds the maximum. Check both limits.' as const,
    };
}

export type ContentIssue = { message: string; step?: number; translation?: number };

// The editor uses zero-based positions. Source steps use the same -1 translation index
// as the editor. Headings, titles and translated words must never choose the target.
export function contentIssue(
  content: ProcedureContent,
  t: UiText = (key) => key,
): ContentIssue | null {
  if (!leanId.test(content.procedure_id)) return { message: t(leanIdHint) };
  if (content.operation != null && !validOperationLink({ operation: content.operation }))
    return { message: t('Use an operation name of up to 256 characters.') };
  if (!leanLabel(content.title) || !leanLabel(content.station) || !content.revision_note.trim())
    return { message: t('Enter a title, station and reason for this revision.') };
  if (!languageCode.test(content.language))
    return { message: t('Use a language code such as en, es or fr-CA.') };
  if (!content.steps.length || content.steps.length > 40)
    return { message: t('Use one to 40 steps.') };
  if (
    content.steps.some(
      (step) =>
        step.document_source?.manual &&
        (content.steps.length !== 1 || step.document_source.page !== 1),
    )
  )
    return {
      message: t(
        'Keep the full manual on a single step. Use a private page reference for a procedure with several steps.',
      ),
    };
  const coverError = checkCover(content, t);
  if (coverError) return { message: coverError };
  if (
    content.steps.flatMap((s) => s.media ?? []).reduce((n, m) => n + m.size, 0) >
    24 * 1024 * 1024
  )
    return {
      message: t(
        'Keep photos and videos under 24 MB per procedure. Split the work into linked procedures.',
      ),
    };
  if (
    (content.tags?.length ?? 0) > 8 ||
    content.tags?.some((t) => !leanLabel(t)) ||
    new Set(content.tags?.map((t) => t.trim().toLowerCase())).size !== (content.tags?.length ?? 0)
  )
    return { message: t('Use up to eight different tags.') };
  for (const [index, step] of content.steps.entries()) {
    const problem = !complete(step)
      ? 'Enter the title, instruction and expected result.'
      : step.photo && !leanLabel(step.photo.alt)
        ? 'Describe this photo.'
        : (extraStepError(step, content.procedure_id) ??
          formattingProblem(step) ??
          measurementProblem(step.check)?.message);
    if (problem)
      return {
        step: index,
        translation: -1,
        message: t('Step') + ' ' + (index + 1) + ' · ' + t(problem),
      };
  }
  const languages = new Set([content.language]);
  for (const [translation, local] of (content.translations ?? []).entries()) {
    const { language } = local;
    if (!languageCode.test(language) || languages.has(language))
      return { translation, message: t('Use a distinct language code for each translation.') };
    if (!leanLabel(local.title) || local.steps.length !== content.steps.length)
      return {
        translation,
        message: formatUi(t('Complete the translation for {language}.'), { language }),
      };
    languages.add(language);
    for (const [index, step] of local.steps.entries()) {
      const problem = !complete(step)
        ? 'Translate the title, instruction and expected result.'
        : content.steps[index].warning && !step.warning?.trim()
          ? 'Translate the warning.'
          : (translatedDetailsError(content.steps[index], step) ?? formattingProblem(step));
      if (problem)
        return {
          step: index,
          translation,
          message: language + ' · ' + t('Step') + ' ' + (index + 1) + ' · ' + t(problem),
        };
    }
  }
  return null;
}

export function checkContent(content: ProcedureContent) {
  return contentIssue(content)?.message ?? null;
}

export function answerResult(check: ProcedureCheck | undefined | null, value: string) {
  const entry = value.trim();
  if (!check) return 'pass';
  if (!entry) return 'missing';
  if (check.kind === 'pass') return entry === 'pass' || entry === 'fail' ? entry : 'missing';
  if (check.kind === 'text') return 'pass';
  if (check.kind === 'choice') return check.options?.includes(entry) ? 'pass' : 'missing';
  if (check.kind === 'confirm') return entry === 'confirmed' ? 'pass' : 'missing';
  if (!decimal.test(entry) || !check.minimum || !check.maximum) return 'missing';
  return Big(entry).lt(check.minimum) || Big(entry).gt(check.maximum) ? 'fail' : 'pass';
}

export function revisionChanges(earlier: ProcedureContent, later: ProcedureContent) {
  const changes: string[] = [];
  for (const [field, label] of [
    ['title', 'Title'],
    ['station', 'Station'],
    ['part_number', 'Part'],
    ['operation', 'Operation'],
    ['occurrence', 'Occurrence'],
    ['language', 'Source language'],
    ['translations', 'Translations'],
    ['folder', 'Folder'],
    ['tags', 'Tags'],
    ['paper', 'Print settings'],
    ['review_on', 'Review date'],
    ['signoffs', 'Signatures required'],
    ['requires_reverification', 'Re-verification rule'],
  ] as const) {
    if (JSON.stringify(earlier[field]) !== JSON.stringify(later[field])) changes.push(label);
  }
  for (let index = 0; index < Math.max(earlier.steps.length, later.steps.length); index++) {
    const step = earlier.steps[index],
      next = later.steps[index];
    const prefix = 'Step ' + (index + 1) + ' · ';
    if (!step || !next) {
      changes.push(prefix + (step ? 'Removed' : 'Added'));
      continue;
    }
    for (const [field, label] of [
      ['title', 'Title'],
      ['instruction', 'Instruction'],
      ['instruction_marks', 'Instruction formatting'],
      ['warning', 'Warning'],
      ['expected', 'Expected result'],
      ['expected_marks', 'Expected result formatting'],
      ['photo', 'Photo'],
      ['check', 'Check'],
      ['fields', 'Key points and details'],
      ['critical', 'Critical step'],
      ['media', 'Media'],
      ['photo_role', 'Example type'],
      ['planned_seconds', 'Planned time'],
      ['seconds_per_part', 'Time per part'],
      ['require_photo', 'Photo required'],
      ['link', 'Linked procedure'],
      ['document_source', 'Controlled document source'],
    ] as const) {
      if (JSON.stringify(step[field]) !== JSON.stringify(next[field])) changes.push(prefix + label);
    }
  }
  return changes;
}

export function verifyInstruction(preview: ProcedureResponse, fresh: ProcedureResponse) {
  if (
    preview.selected.status !== 'approved' ||
    fresh.selected.status !== 'approved' ||
    preview.content.procedure_id !== fresh.content.procedure_id ||
    preview.selected.revision !== fresh.selected.revision ||
    preview.current?.revision !== fresh.current?.revision ||
    preview.held !== fresh.held ||
    JSON.stringify(preview.links_changed ?? []) !== JSON.stringify(fresh.links_changed ?? []) ||
    JSON.stringify(preview.content) !== JSON.stringify(fresh.content)
  )
    throw new UiFailure('The procedure changed. Refresh and preview the approved revision again.');
}
