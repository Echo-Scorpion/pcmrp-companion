import { record, type Shutter } from '../service/procedureMediaStudio/capture';
import { disposeVideo, openVideo } from '../service/procedureMediaStudio/video';
import { finalizeSilentCamera } from '../service/procedureMediaStudio/narration';
import { countdownTone } from './countdownTone';
import type { Label } from './labels';

export type Mode = 'camera' | 'video' | 'speech' | 'files';
export type Active = {
  mode: Mode;
  status: Label;
  camera?: MediaStream;
  shoot?: Shutter['shoot'];
  prepared?: () => void;
  remaining?: number;
  stop?: () => void;
};

export async function recordFile(
  signal: AbortSignal,
  update: (value: Active) => void,
  beeps: boolean,
  started?: () => void,
  stopped?: () => void,
) {
  const sound = beeps ? countdownTone() : undefined;
  const raw = await record(
    'camera',
    signal,
    ({ camera, stop }) => {
      sound?.close();
      update({ mode: 'video', status: 'recording', camera, stop });
      started?.();
    },
    undefined,
    true,
    {
      preview: (camera, prepared) => update({ mode: 'video', status: 'working', camera, prepared }),
      tick: (camera, remaining) => {
        sound?.play();
        update({ mode: 'video', status: 'countdown', camera, remaining });
      },
    },
  )
    .catch((error) => {
      sound?.close();
      throw error;
    })
    .finally(stopped);
  signal.throwIfAborted();
  update({ mode: 'video', status: 'working' });
  const view = await openVideo(raw, signal);
  try {
    // Retain only an explicitly silent, finalized recording with a known playback duration.
    return await finalizeSilentCamera(raw, Math.round(view.duration * 1000), signal);
  } finally {
    disposeVideo(view.frame);
  }
}
