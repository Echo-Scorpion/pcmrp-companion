import type { UiText } from '../interfaceLanguage';
import { photoData } from '../leanPhoto';
import { photoAttachment, readAttachments } from './attachments';
import { clipFile } from './clip';
import { imageFile } from './render';
import { checkCue, type Cue, type Shot } from './sequence';
import { seek, type Video } from './video';
import type { Mask } from './areaMask';

export type PreviewShot = Shot & { preview: string; masks?: Mask[] };

// Only flattened pixels leave this module. Never put the original file, its
// name, or editor timestamps in the procedure, planned times, or recovery data.
export async function captureStep(
  video: Video,
  cue: Cue,
  signal: AbortSignal,
  progress: (message: string) => void,
  masks: Mask[] = [],
  t?: UiText,
): Promise<PreviewShot> {
  checkCue(cue, Math.floor(video.duration * 1000));
  await seek(video.frame, cue.frame / 1000, signal);
  signal.throwIfAborted();
  const still = await imageFile(video, masks, signal);
  const title = cue.title.trim();
  const pixels = await photoData(still, true);
  const image = await photoAttachment({ ...pixels, alt: title });
  const shot = {
    ...cue,
    title,
    image,
    ...(masks.length ? { masks } : {}),
    preview: 'data:' + pixels.mime + ';base64,' + pixels.data,
  };
  signal.throwIfAborted();
  if (!cue.range) return shot;
  const { from, to } = cue.range;
  const copy = await clipFile(video, masks, from / 1000, to / 1000, signal, progress, t);
  const [clip] = await readAttachments([copy], signal, 1);
  signal.throwIfAborted();
  return { ...shot, clip };
}
