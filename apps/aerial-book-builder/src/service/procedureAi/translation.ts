import type { ModelBlock } from './model';
import { UiFailure } from '../interfaceLanguage/issue';
import type { ProcedureContent, ProcedureTranslation, SopTextMark } from '../generated/types.gen';
import { validMarks } from '../procedureFormatting/format';
import {
  insertReviewedText,
  literals,
  changedValues,
  reviewPhrases,
  type Suggestion,
} from '../procedureLanguage/translationReview';
import { languageCode } from '../procedureWork';
import { cells } from '../sopTranslation';
import { invalidDraft, plainText, type LocalModel } from './model';

function blanks(draft: ProcedureContent, local: ProcedureTranslation) {
  return cells(draft, local).rows.filter(({ original, value }) => original.trim() && !value.trim());
}

function lines(text: string) {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      const prefix = /^\s*(?:(?:[-•*]|\d+[.)])\s+)?/.exec(line)?.[0] ?? '';
      return { prefix, text: line.slice(prefix.length).trimEnd() };
    });
}

// Translate a full line for meaning. A marked phrase is only an alignment hint.
// Never assemble an instruction by splicing predicted word fragments together.
function mapEmphasis(
  source: string,
  marks: SopTextMark[],
  target: string,
  hints: Map<string, string>,
) {
  if (!validMarks(source, marks)) return [];
  const found: SopTextMark[] = [];
  for (const mark of marks) {
    const original = mark.text.trim();
    if (source.indexOf(original) !== source.lastIndexOf(original)) continue;
    const phrase = source.trim() === original ? target.trim() : (hints.get(original) ?? original);
    const offset = target.indexOf(phrase);
    if (offset < 0 || target.lastIndexOf(phrase) !== offset || changedValues(original, phrase))
      continue;
    if (
      (/[\p{L}\p{N}]$/u.test(target.slice(0, offset)) && /^[\p{L}\p{N}]/u.test(phrase)) ||
      (/[\p{L}\p{N}]$/u.test(phrase) && /^[\p{L}\p{N}]/u.test(target.slice(offset + phrase.length)))
    )
      continue;
    found.push({
      style: mark.style,
      text: phrase,
      start: Array.from(target.slice(0, offset)).length,
    });
  }
  found.sort((a, b) => a.start - b.start);
  return validMarks(target, found) ? found : [];
}

type TranslationSource = {
  draft: ProcedureContent;
  local: ProcedureTranslation;
  phrases: Map<string, string>;
  hints: Map<string, string>;
};
export type Edits = ReadonlyMap<number, { text: string; marks?: SopTextMark[] }>;

// These are narrow checks for ambiguous terminology observed during model QA.
// Never replace wording or change a quantity automatically.
function meaningCheck(source: string, target: string, original: string, text: string) {
  if (!/^en(?:-|$)/i.test(source) || !/^es(?:-|$)/i.test(target)) return '';
  const en = original.normalize('NFC').toLowerCase(),
    es = text.normalize('NFC').toLowerCase();
  if (
    (/\bsheets?\b/.test(en) && /\bsábanas?\b/u.test(es)) ||
    (/\bwashers?\b/.test(en) && /\blavadoras?\b/u.test(es)) ||
    (/\bnuts?\b/.test(en) && /\bnue(?:z|ces)\b/u.test(es))
  )
    return 'term';
  if (
    /\b(?:do not|must not|never|don['’]t|cannot|can['’]t|should not)\b/u.test(en) &&
    !/\b(?:no|nunca|jamás|prohibid[oa]s?|evit(?:e|a|en|ar))\b/u.test(es)
  )
    return 'negative';
  // A direct PPE instruction must not become a prohibition. Exclude conditional
  // sources and allow valid Spanish like “Nunca trabaje sin guantes”.
  if (
    /^(?:always )?(?:wear|use|put on) (?:your |a )?(?:(?:protective|safety) )?(?:gloves|glasses|goggles|hard hat|face shield|hearing protection|eye protection)[.!]?$/u.test(
      en.trim(),
    ) &&
    /^¡?(?:no|nunca|jamás)\s+(?:se\s+|te\s+)?(?:us(?:e|es|en|ar)|utili(?:ce|ces|cen|zar)|pong(?:a|as|an)|poner(?:se)?|llev(?:e|es|en|ar))\b/u.test(
      es.trim(),
    )
  )
    return 'negative';
  return '';
}

export function revisedRows(review: TranslationSource, edits: Edits = new Map()) {
  const { draft, local, phrases, hints } = review;
  const { rows } = cells(draft, local);
  return reviewPhrases(draft, local, phrases, edits).map((suggestion) => {
    const { index, original, reason } = suggestion;
    const { formatting, limit } = rows[index];
    const edit = edits.get(index);
    const text = edit?.text ?? phrases.get(original) ?? '';
    const meaning = meaningCheck(draft.language, local.language, original, text);
    const numbers = reason === 'values' ? changedValues(original, text) : undefined;
    const sourceMarks = formatting?.source ?? [];
    const marks = edit ? (edit.marks ?? []) : mapEmphasis(original, sourceMarks, text, hints);
    const issue: import('../interfaceLanguage').UiKey | '' = !text.trim()
      ? 'Enter a translation.'
      : !validMarks(text, marks) || (!formatting && marks.length)
        ? 'Check the emphasis.'
        : !plainText(text.replaceAll('\n', ' '), 4800) || (limit === 96 && text.includes('\n'))
          ? 'Use plain text.'
          : reason === 'values'
            ? 'Keep the original numbers, units and codes.'
            : reason === 'duplicate'
              ? 'Use distinct choice labels.'
              : reason === 'length'
                ? 'Character limit exceeded.'
                : '';
    return {
      ...suggestion,
      text,
      limit,
      marks,
      sourceMarks,
      meaning,
      numbers,
      format: !!formatting,
      issue,
      // A model can reverse an instruction even if all digits survive.
      // Only plain English headings or choices qualify for group selection.
      individual:
        !/^en(?:-|$)/.test(draft.language) ||
        !/^(?:Title|Heading [0-9]+|Choice [0-9]+)$/.test(suggestion.field) ||
        literals(original).length > 0 ||
        /\b(?:not|no|never|without|avoid|stop|danger|warning|caution|cannot|\w+n['’]t|prohibited|unsafe|must)\b/iu.test(
          original,
        ),
      checkEmphasis: marks.length < sourceMarks.length,
      proposed: issue || meaning ? null : suggestion.proposed,
    };
  });
}

export function translationBlock(draft: ProcedureContent, local: ProcedureTranslation): ModelBlock {
  if (
    !languageCode.test(draft.language) ||
    !languageCode.test(local.language) ||
    draft.language === local.language
  )
    return 'Choose two different languages first.';
  if (!blanks(draft, local).length)
    return 'There are no blank translation fields with source text.';
  return '';
}

export async function translateBlanks(
  model: LocalModel,
  signal: AbortSignal,
  draft: ProcedureContent,
  local: ProcedureTranslation,
) {
  if (translationBlock(draft, local)) throw Error(invalidDraft);
  signal.throwIfAborted();
  const fields = blanks(draft, local);
  const unique = new Set<string>();
  for (const { original, formatting } of fields) {
    for (const line of lines(original)) if (line.text) unique.add(line.text);
    for (const mark of formatting?.source ?? []) {
      if (!mark.text.includes('\n') && !changedValues('', mark.text)) unique.add(mark.text.trim());
    }
  }
  const texts = [...unique];
  if (!texts.length) throw Error(invalidDraft);
  const result = await model.generate(
    { kind: 'translate', language: draft.language, target: local.language, texts: [...texts] },
    signal,
  );
  signal.throwIfAborted();
  if (
    result.kind !== 'translate' ||
    !Array.isArray(result.translations) ||
    result.translations.length !== texts.length
  )
    throw Error(invalidDraft);
  const hints = new Map<string, string>();
  texts.forEach((text, index) => {
    const value = result.translations[index];
    if (!plainText(value, 4800)) throw Error(invalidDraft);
    hints.set(text, value.trim());
  });
  const phrases = new Map(
    fields.map(({ original }) => [
      original,
      lines(original)
        .map((line) => line.prefix + (hints.get(line.text) ?? ''))
        .join('\n')
        .trim(),
    ]),
  );
  const review = { draft, local, phrases, hints };
  return { ...review, rows: revisedRows(review) };
}

export function applyModelTranslation(
  draft: ProcedureContent,
  local: ProcedureTranslation,
  review: Awaited<ReturnType<typeof translateBlanks>>,
  selected: Suggestion[],
  edits: Edits = new Map(),
) {
  if (
    review.draft !== draft ||
    review.local !== local ||
    !selected.length ||
    translationBlock(draft, local)
  )
    throw new UiFailure('The source or translation changed. Request a fresh translation.');
  return insertReviewedText(draft, local, revisedRows(review, edits), selected);
}
