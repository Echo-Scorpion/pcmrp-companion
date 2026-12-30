import { UiFailure } from '../interfaceLanguage/issue';
import type { ProcedureContent } from '../generated/types.gen';
import { photoAttachment, type SopAttachment, type SopFiles } from './attachments';

export function addFiles(files: SopFiles, items: SopAttachment[]) {
  return { ...files, ...Object.fromEntries(items.map(({ media, file }) => [media.sha256, file])) };
}

// The video review needs the exact same byte accounting as Save, without sending files.
export async function stageInstruction(draft: ProcedureContent, local: SopFiles) {
  let content = draft;
  let files = local;
  // Keep small original single-photo drafts interoperable. Larger instructions
  // transfer every photograph outside the metadata request.
  if (new TextEncoder().encode(JSON.stringify(draft)).length > 250_000) {
    const steps = [];
    for (const step of draft.steps) {
      if (!step.photo) {
        steps.push(step);
        continue;
      }
      if ((step.media?.length ?? 0) >= 6)
        throw new UiFailure('Use up to six files per step in a large instruction.');
      const attachment = await photoAttachment(step.photo, step.photo_role ?? 'show');
      files = addFiles(files, [attachment]);
      steps.push({
        ...step,
        photo: null,
        photo_role: null,
        media: [attachment.media, ...(step.media ?? [])],
      });
    }
    content = { ...draft, steps };
  }
  if (new TextEncoder().encode(JSON.stringify(content)).length > 260_000)
    throw new UiFailure(
      'There is too much text for one instruction. Split it into linked procedures.',
    );
  const media = content.steps.flatMap((s) => s.media ?? []);
  const bytes = media.reduce((n, m) => n + m.size, 0);
  if (bytes > 24 * 1024 * 1024) throw new UiFailure('Keep media under 24 MB per procedure.');
  return { content, media, files, bytes };
}
