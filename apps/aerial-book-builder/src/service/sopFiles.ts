import type { UiText } from './interfaceLanguage';
import { UiFailure, formatUi } from './interfaceLanguage/issue';
import type { ProcedureContent, SopLink, SopMedia } from './generated/types.gen';
import { lean, type LeanOwner } from './leanClient';
import { addFiles, stageInstruction } from './procedureMediaStudio/stage';
export { addFiles, stageInstruction } from './procedureMediaStudio/stage';
import {
  CHUNK,
  decode,
  encode,
  digest,
  photoAttachment,
  videoLength,
  type SopAttachment,
  type SopFiles,
} from './procedureMediaStudio/attachments';
export {
  digest,
  photoAttachment,
  readAttachments,
  type SopAttachment,
  type SopFiles,
  type SopPictures,
} from './procedureMediaStudio/attachments';
import type { ProcedureAnswer, ProcedureStep } from './generated/types.gen';
import type { StepEntries } from './procedureRun';

export async function observations(
  owner: LeanOwner,
  steps: ProcedureStep[],
  run: StepEntries,
  signal: AbortSignal,
) {
  const answers: ProcedureAnswer[] = [];
  const items: SopAttachment[] = [];
  for (const [n, step] of steps.entries()) {
    if (!step.check || !run.answers[n]?.trim()) continue;
    const photo = run.proof[n];
    const attachment = photo ? await photoAttachment({ ...photo, alt: photo.alt.trim() }) : null;
    if (attachment) items.push(attachment);
    answers.push({
      step: n + 1,
      value: run.answers[n].trim(),
      comment: run.comments[n]?.trim() || null,
      evidence: attachment?.media,
    });
  }
  await uploadFiles(
    owner,
    items.map((item) => item.media),
    addFiles({}, items),
    'evidence',
    signal,
  );
  return answers;
}

export async function uploadFiles(
  owner: LeanOwner,
  items: Pick<SopMedia, 'sha256'>[],
  files: SopFiles,
  purpose: 'instruction' | 'evidence',
  signal: AbortSignal,
  progress?: (label: string) => void,
  t: UiText = (key) => key,
) {
  const selected = Array.from(new Map(items.map((m) => [m.sha256, m])).values()).filter(
    (item) => files[item.sha256],
  );
  for (const [i, item] of selected.entries()) {
    const file = files[item.sha256];
    const parts = Math.ceil(file.size / CHUNK);
    for (let part = 0; part < parts; part++) {
      signal.throwIfAborted();
      progress?.(
        formatUi(t('Sending file {file} of {files} · {part} of {parts} pieces'), {
          file: i + 1,
          files: selected.length,
          part: part + 1,
          parts,
        }),
      );
      const bytes = new Uint8Array(
        await file.slice(part * CHUNK, (part + 1) * CHUNK).arrayBuffer(),
      );
      const receipt = await lean.sopUpload(
        owner,
        { purpose, sha256: item.sha256, size: file.size, part, data: encode(bytes) },
        signal,
      );
      if (receipt.reference !== item.sha256 || receipt.revision !== String(part + 1))
        throw new UiFailure('Could not verify this file. Save again before leaving.');
    }
  }
  progress?.('');
}

export async function prepareInstruction(
  owner: LeanOwner,
  draft: ProcedureContent,
  local: SopFiles,
  signal: AbortSignal,
  progress: (message: string) => void,
  t?: UiText,
) {
  const { content, media, files } = await stageInstruction(draft, local);
  await uploadFiles(owner, media, files, 'instruction', signal, progress, t);
  return content;
}

export async function loadAttachment(
  owner: LeanOwner,
  query: SopLink & { media: SopMedia; record_id?: string },
  signal: AbortSignal,
) {
  const { media, ...link } = query;
  const data = await lean.sopMedia(owner, { ...link, sha256: media.sha256 }, signal);
  const file = new Blob([decode(data.data)], { type: data.mime });
  if (
    data.sha256 !== media.sha256 ||
    data.mime !== media.mime ||
    file.size !== media.size ||
    (await digest(file)) !== media.sha256
  )
    throw new UiFailure('The file does not match this revision. Refresh before continuing.');
  signal.throwIfAborted();
  return {
    file,
    encoded: data.data,
    url: media.mime.startsWith('image/') ? 'data:' + data.mime + ';base64,' + data.data : '',
  };
}

export async function checkReviewFiles(
  owner: LeanOwner,
  content: ProcedureContent,
  revision: string,
  signal: AbortSignal,
) {
  const checked = new Set<string>();
  async function image(file: Blob) {
    const bitmap = await createImageBitmap(file);
    bitmap.close();
  }
  for (const [n, step] of content.steps.entries()) {
    signal.throwIfAborted();
    try {
      if (step.photo) await image(new Blob([decode(step.photo.data)], { type: step.photo.mime }));
      for (const media of step.media ?? []) {
        if (checked.has(media.sha256)) continue;
        const item = await loadAttachment(
          owner,
          { procedure_id: content.procedure_id, revision, media },
          signal,
        );
        if (media.duration_ms) await videoLength(item.file, signal);
        else await image(item.file);
        checked.add(media.sha256);
      }
    } catch {
      signal.throwIfAborted();
      throw new UiFailure(
        'Check the files in step {step}. Open each photo or video before you sign. Return the draft if a file will not open.',
        { step: n + 1 },
      );
    }
  }
}
