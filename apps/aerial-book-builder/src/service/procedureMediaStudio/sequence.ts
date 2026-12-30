import { UiFailure } from '../interfaceLanguage/issue';
import type { ProcedureContent, ProcedureStep } from '../generated/types.gen';
import { canFill } from '../procedureImport/mapping';
import { newStep } from '../procedureWork';
import { alignTranslation } from '../sopAuthor';
import { stageInstruction } from './stage';
import type { SopAttachment } from './attachments';

// Positions in the editor are integer milliseconds. Clip ends are exclusive.
type Span = { from: number; to: number };
export type Cue = {
  title: string;
  instruction?: string;
  frame: number;
  // A source mark may span more time than an optional attached clip.
  timing?: Span;
  range?: Span;
};
export type Shot = Cue & { image: SopAttachment; clip?: SopAttachment };

export function checkSource(file: Pick<File, 'size' | 'type'>) {
  if (!file.size || !['video/mp4', 'video/webm'].includes(file.type))
    throw new UiFailure('Choose a local MP4 or WebM video.');
  if (file.size > 256 * 1024 * 1024) throw new UiFailure('Choose a video up to 256 MiB.');
}

export function milliseconds(text: string) {
  return /^(?:\d+|\d*\.\d{1,3})$/.test(text) ? Math.round(Number(text) * 1000) : NaN;
}

export function checkCue({ title, instruction = '', frame, timing, range }: Cue, duration: number) {
  if (!title.trim() || title.length > 96 || /[\p{C}\p{Z}]/u.test(title.replaceAll(' ', '')))
    throw new UiFailure('Enter a step title of up to 96 printable characters.');
  if (instruction.length > 1200 || /[\p{C}\p{Z}]/u.test(instruction.replace(/[ \n]/g, '')))
    throw new UiFailure('Enter up to 1,200 printable characters for this instruction.');
  if (
    !Number.isSafeInteger(duration) ||
    !Number.isSafeInteger(frame) ||
    frame < 0 ||
    frame >= duration
  )
    throw new UiFailure('Choose a frame within the video.');
  if (timing) {
    const { from, to } = timing;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < 0 ||
      frame < from ||
      frame >= to ||
      to > duration ||
      (range && (range.from < from || range.to > to))
    )
      throw new UiFailure('Keep the picture and any clip inside the marked step.');
  }
  if (range) {
    const { from, to } = range;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < 0 ||
      to <= from ||
      to > duration ||
      to - from >= 60_000
    )
      throw new UiFailure(
        'Choose a start and a later end within the video, less than 60 seconds apart.',
      );
    if (frame < from || frame >= to)
      throw new UiFailure('Choose a frame from the clip start up to, but before, its end.');
  }
}

export function room(draft: ProcedureContent) {
  const at = draft.steps.length - Number(canFill(draft));
  return { at, available: 40 - at };
}

function validateFile({ media, file }: SopAttachment) {
  if (!file.size || media.size !== file.size || media.mime !== file.type)
    throw new UiFailure('A preview changed. Prepare the step again.');
}

export async function planSequence(draft: ProcedureContent, shots: Shot[], duration: number) {
  if (draft.translations?.some((t) => t.steps.length !== draft.steps.length))
    throw new UiFailure('Align the translations with the existing steps first.');
  const { at, available } = room(draft);
  if (!shots.length || shots.length > available)
    throw new UiFailure('A procedure holds 40 steps. Choose up to {available} new steps.', {
      available,
    });
  const items: SopAttachment[] = [];
  const steps = shots.map((shot) => {
    checkCue(shot, duration);
    const { image, clip, range } = shot;
    validateFile(image);
    if (!['image/png', 'image/jpeg'].includes(image.media.mime) || image.file.size > 120_000)
      throw new UiFailure('Choose a smaller image for this step.');
    if (!!clip !== !!range) throw new UiFailure('Prepare the selected clip again.');
    if (clip && range) {
      validateFile(clip);
      if (
        clip.media.mime !== 'video/webm' ||
        clip.media.duration_ms !== range.to - range.from ||
        clip.file.size > 8_388_608
      )
        throw new UiFailure('Prepare the selected clip again. Keep each clip at or below 8 MiB.');
    }
    const title = shot.title.trim();
    const attached = (clip ? [image, clip] : [image]).map(({ file, media }) => ({
      file,
      media: { ...media, alt: title },
    }));
    items.push(...attached);
    return {
      ...newStep(),
      title,
      instruction: shot.instruction?.trim() ?? '',
      media: attached.map(({ media }) => media),
    };
  });
  return appendMediaSteps(draft, steps, at, items);
}

export async function appendMediaSteps(
  draft: ProcedureContent,
  steps: ProcedureStep[],
  at: number,
  items: SopAttachment[],
) {
  const content: ProcedureContent = {
    ...draft,
    steps: [...draft.steps.slice(0, at), ...steps],
    translations: draft.translations?.map((t) => ({
      ...t,
      steps: [...t.steps.slice(0, at), ...steps.map((step) => alignTranslation({}, step))],
    })),
  };
  // Keep earlier inline photos intact in the editor. Save handles their conversion.
  const { bytes } = await stageInstruction(content, {});
  return { content, at, items, bytes };
}
