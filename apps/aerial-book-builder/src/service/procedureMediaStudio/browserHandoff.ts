import type { UiText } from '../interfaceLanguage';
import { formatUi, UiFailure } from '../interfaceLanguage/issue';
import { validateSteps, type BrowserCapture } from '../../../../companion-capture/format.mjs';
import type { ProcedureContent } from '../generated/types.gen';
import { captureStep, type PreviewShot } from './captureStep';
import { planSequence, room } from './sequence';
import type { Video } from './video';

export async function browserReview(
  draft: ProcedureContent,
  capture: BrowserCapture,
  video: Video,
  signal: AbortSignal,
  progress: (message: string) => void,
  t: UiText = (key) => key,
) {
  signal.throwIfAborted();
  const { steps, duration } = capture;
  validateSteps(steps, duration);
  const { videoWidth, videoHeight } = video.frame;
  if (
    Math.floor(video.duration * 1000) !== duration ||
    !Number.isSafeInteger(videoWidth) ||
    videoWidth < 1 ||
    videoWidth > 1920 ||
    !Number.isSafeInteger(videoHeight) ||
    videoHeight < 1 ||
    videoHeight > 1080
  )
    throw new UiFailure(
      'The recording does not match these steps. Save it again from Companion Capture.',
    );
  const { available } = room(draft);
  if (steps.length > available)
    throw new UiFailure(
      'Only {count} steps available. Make room or remove marks in the recorder.',
      { count: available },
    );

  const shots: PreviewShot[] = [];
  for (const { from, to, title, caption } of steps) {
    signal.throwIfAborted();
    progress(
      formatUi(t('Preparing picture {index} of {count}…'), {
        index: shots.length + 1,
        count: steps.length,
      }),
    );
    const cue = {
      title,
      instruction: caption,
      timing: { from, to },
      frame: Math.floor((from + to - 1) / 2),
    };
    shots.push(await captureStep(video, cue, signal, progress, [], t));
  }
  signal.throwIfAborted();
  const proposal = await planSequence(draft, shots, duration);
  signal.throwIfAborted();
  return { shots, proposal };
}
