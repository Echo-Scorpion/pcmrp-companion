import type { UiText } from '../interfaceLanguage';
import type { LeanPhoto, ProcedureStep, SopMedia } from '../generated/types.gen';
import { photoAttachment } from './attachments';

type Choice = { sha256: string; label: string; photo?: LeanPhoto; media?: SopMedia };

// Inline photos predate file transfers. Derive the same identity Save uses,
// without replacing the photo in the draft or disturbing translated captions.
const hashes = new WeakMap<LeanPhoto, Promise<string>>();
function identity(photo: LeanPhoto) {
  const known = hashes.get(photo);
  if (known) return known;
  const pending = photoAttachment(photo).then(({ media }) => media.sha256);
  hashes.set(photo, pending);
  return pending;
}

export async function thumbnailOptions(
  steps: ProcedureStep[],
  selected?: string | null,
  t: UiText = (key) => key,
) {
  const images = new Map<string, Choice>();
  for (const [i, step] of steps.entries()) {
    const label = (num: number, alt: string) =>
      t('Step') + ' ' + (i + 1) + ' · ' + t('Photo') + ' ' + num + (alt ? ' · ' + alt : '');
    if (step.photo && step.photo_role !== 'bad') {
      const sha256 = await identity(step.photo);
      if (!images.has(sha256))
        images.set(sha256, { sha256, label: label(1, step.photo.alt), photo: step.photo });
    }
    for (const [n, media] of (step.media ?? []).entries()) {
      if (
        media.role === 'bad' ||
        media.duration_ms ||
        !media.mime.startsWith('image/') ||
        images.has(media.sha256)
      )
        continue;
      images.set(media.sha256, {
        sha256: media.sha256,
        label: label(1 + n + Number(!!step.photo), media.alt),
        media,
      });
    }
  }
  const choices = Array.from(images.values());
  const chosen = selected ? images.get(selected) : undefined;
  return { choices, active: chosen ?? choices.at(0), reverted: !!selected && !chosen };
}
