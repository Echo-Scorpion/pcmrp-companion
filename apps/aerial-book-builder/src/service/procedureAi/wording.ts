import type { ModelBlock } from './model';
import type { ProcedureContent, ProcedureStep } from '../generated/types.gen';
import { changedValues } from '../procedureLanguage/translationReview';
import { constrained } from '../procedureWriting/writing';
import { digest, photoAttachment, type SopFiles } from '../sopFiles';
import { englishBlock, invalidDraft, plainText, type LocalModel } from './model';

const restricted =
  /\b(?:ppe|shall|always|forbidden|mandatory|lockout|tagout|under|above|below|over|minimum|maximum|least|most|less|greater|more|fewer|lower|higher|first|last|next|then|except|otherwise|either|neither|nor|or|disable|bypass|disconnect|energize|deenergize)\b/i;

function states(text: string) {
  return (
    text
      .toLowerCase()
      .match(
        /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|half|quarter|once|twice|double|single|both|each|every|left|right|up|down|clockwise|counterclockwise|anticlockwise|front|back|reverse|forward|open|closed|on|off|inside|outside|hot|cold|tighten|loosen|lock|unlock|start|stop)\b/g,
      )
      ?.join(' ') ?? ''
  );
}

export function polishBlock(language: string, text: string, step?: ProcedureStep): ModelBlock {
  if (englishBlock(language)) return englishBlock(language);
  if (!plainText(text, 1200)) return 'Enter one instruction of up to 1,200 characters.';
  if (
    step?.critical ||
    step?.warning?.trim() ||
    step?.document_source ||
    constrained.test(text) ||
    restricted.test(text)
  )
    return 'Review critical steps, warnings and conditions by hand.';
  return '';
}

export async function polishWords(
  model: LocalModel,
  signal: AbortSignal,
  language: string,
  text: string,
  unit?: string | null,
) {
  if (polishBlock(language, text)) throw Error(invalidDraft);
  const result = await model.generate({ kind: 'polish', language, text }, signal);
  if (result.kind !== 'polish' || !Array.isArray(result.options) || result.options.length !== 3)
    throw Error(invalidDraft);
  const seen = new Set([text.trim().toLowerCase()]);
  return Array.from(result.options, (option, index) => {
    if (
      !plainText(option, 1200) ||
      polishBlock(language, option) ||
      states(option) !== states(text) ||
      changedValues(text, option, unit)
    )
      throw Error(invalidDraft);
    const key = option.trim().toLowerCase();
    if (seen.has(key)) throw Error(invalidDraft);
    seen.add(key);
    return { label: 'On-device AI · ' + (index + 1), text: option.trim() };
  });
}

function localPhoto(step: ProcedureStep, files: SopFiles) {
  const { photo } = step;
  if (photo && step.photo_role !== 'bad' && photo.data.length <= 160_000) {
    return { caption: photo.alt, load: async () => (await photoAttachment(photo)).file };
  }
  const item = step.media?.find(
    (m) => m.role !== 'bad' && m.mime.startsWith('image/') && files[m.sha256],
  );
  if (!item) return;
  const image = files[item.sha256];
  return {
    caption: item.alt,
    async load() {
      if (
        image.type !== item.mime ||
        image.size !== item.size ||
        image.size > 2 * 1024 * 1024 ||
        (await digest(image)) !== item.sha256
      )
        throw Error(invalidDraft);
      return image;
    },
  };
}

export function reasonSource(draft: ProcedureContent, at: number, files: SopFiles) {
  const { language, steps, translations } = draft;
  const step = steps[at];
  const fields = step.fields ?? [];
  const keyPoints =
    fields.find((field) => /^key\s*points?$/i.test(field.label.trim()))?.text.trim() ?? '';
  const photo = localPhoto(step, files);
  function problem(): ModelBlock {
    if (englishBlock(language)) return englishBlock(language);
    if (step.document_source || step.critical || step.warning?.trim())
      return 'Write reasons for document pages, warnings and critical steps by hand.';
    if (!plainText(keyPoints, 1200)) return 'Add a Key points field with one line of text.';
    if (fields.length >= 4 || fields.some((field) => /\b(why|reasons?)\b/i.test(field.label)))
      return 'A new reason needs a free field and no existing reason.';
    if (
      translations?.some(
        (t) =>
          t.steps.length !== steps.length || (t.steps[at].fields?.length ?? 0) !== fields.length,
      )
    )
      return 'Align the translations with this step first.';
    if (!photo) return 'Add a local process photo marked Show or Good.';
    return '';
  }
  return { language, keyPoints, photo, blocked: problem() };
}

export async function explainPhoto(
  model: LocalModel,
  signal: AbortSignal,
  source: ReturnType<typeof reasonSource>,
) {
  const { blocked, language, keyPoints, photo } = source;
  if (blocked || !photo) throw Error(invalidDraft);
  const image = await photo.load();
  signal.throwIfAborted();
  if (!image.size || !['image/jpeg', 'image/png'].includes(image.type)) throw Error(invalidDraft);
  const bitmap = await createImageBitmap(image);
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 8_000_000)
      throw Error(invalidDraft);
  } finally {
    bitmap.close();
  }
  signal.throwIfAborted();
  const result = await model.generate({ kind: 'reason', language, keyPoints, image }, signal);
  if (
    result.kind !== 'reason' ||
    !plainText(result.reason, 400) ||
    constrained.test(result.reason) ||
    restricted.test(result.reason) ||
    changedValues('', result.reason) ||
    result.reason.trim() === keyPoints
  )
    throw Error(invalidDraft);
  return result.reason.trim();
}
