import { UiFailure } from '../interfaceLanguage/issue';
import type { ProcedureContent } from '../generated/types.gen';
import { newStep } from '../procedureWork';
import { editSourceStep } from '../sopAuthor';
import { addFiles, stageInstruction } from './stage';
import type { SopAttachment, SopFiles } from './attachments';
import { appendMediaSteps, room } from './sequence';
import { thumbnailOptions } from './thumbnail';

// An edit is a derivative of this exact slot. Keep every caption in place,
// including the leading caption of an inline photo and repeated uses of a file.
export async function replaceStaged(
  draft: ProcedureContent,
  local: SopFiles,
  { step, index, sha256 }: { step: number; index: number; sha256: string },
  replacement: SopAttachment,
) {
  const target = draft.steps[step];
  const prior = target?.media?.[index];
  const file = local[sha256];
  if (
    !prior ||
    prior.sha256 !== sha256 ||
    !file ||
    file.type !== prior.mime ||
    file.size !== prior.size ||
    replacement.file.type !== replacement.media.mime ||
    replacement.file.size !== replacement.media.size ||
    (!prior.duration_ms && !!replacement.media.duration_ms)
  )
    throw new UiFailure('Attach this file again before saving.');
  if (draft.translations?.some((t) => t.steps.length !== draft.steps.length))
    throw new UiFailure('Align the translations with the existing steps first.');
  const copy = { ...replacement.media, alt: prior.alt, role: prior.role };
  const media = target.media!.map((m, n) => (n === index ? copy : m));
  const content: ProcedureContent = {
    ...draft,
    steps: draft.steps.map((s, n) => (n === step ? { ...s, media } : s)),
  };
  // A cover belongs to an image, not a position. Reuse the gallery's own
  // eligibility rules, including inline photos and negative examples.
  if (draft.thumbnail_sha256 === sha256 && prior.role !== 'bad') {
    const { reverted } = await thumbnailOptions(content.steps, sha256);
    if (reverted) content.thumbnail_sha256 = copy.sha256;
  }
  await stageInstruction(content, {});
  const files = addFiles(local, [replacement]);
  if (!content.steps.some((s) => s.media?.some((item) => item.sha256 === sha256)))
    delete files[sha256];
  return { content, files };
}

// A gallery selection either fits the whole draft or makes no change. Include
// existing media in the same transfer budget that Save will check.
export async function planGallery(draft: ProcedureContent, items: SopAttachment[], step?: number) {
  if (draft.translations?.some((t) => t.steps.length !== draft.steps.length))
    throw new UiFailure('Align the translations with the existing steps first.');
  if (!items.length) throw new UiFailure('Choose at least one photo or video.');
  if (step == null) {
    const { at, available } = room(draft);
    if (items.length > available)
      throw new UiFailure('A procedure holds 40 steps. Choose up to {available} new steps.', {
        available,
      });
    const steps = items.map(({ media }) => ({ ...newStep(), title: media.alt, media: [media] }));
    return appendMediaSteps(draft, steps, at, items);
  }
  const current = draft.steps[step];
  if (!current) throw new UiFailure('Choose an existing step.');
  const media = [...(current.media ?? []), ...items.map((item) => item.media)];
  if (media.length + Number(!!current.photo) > 6)
    throw new UiFailure('Use up to six files per step.');
  const content = editSourceStep(draft, step, { media });
  const { bytes } = await stageInstruction(content, {});
  return { content, at: step, items, bytes };
}
