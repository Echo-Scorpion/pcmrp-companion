import type { UiText } from '../interfaceLanguage';
import { formatUi, UiFailure } from '../interfaceLanguage/issue';
import { changedArea, type Scene } from './automaticSteps';
import { canSuggest, findStillTimes } from './suggestions';
import { seek, type Video } from './video';

export type Suggestion = Scene & { preview: string };

function loadReader(reader: HTMLVideoElement, url: string, signal: AbortSignal) {
  reader.muted = true;
  reader.playsInline = true;
  reader.disableRemotePlayback = true;
  return new Promise<void>((resolve, reject) => {
    function clear() {
      reader.removeEventListener('loadeddata', ready);
      reader.removeEventListener('error', fail);
      signal.removeEventListener('abort', fail);
    }
    function ready() {
      clear();
      resolve();
    }
    function fail() {
      clear();
      reject(new UiFailure('Cannot read the local demonstration.'));
    }
    reader.addEventListener('loadeddata', ready);
    reader.addEventListener('error', fail);
    signal.addEventListener('abort', fail);
    reader.src = url;
  });
}

export function suggestionLimit(video: Video) {
  if (!canSuggest(Math.floor(video.duration * 1000)))
    return 'Find stills works on videos from 1.2 seconds to 20 minutes. Choose frames by hand here.' as const;
  const { videoWidth: w, videoHeight: h } = video.frame;
  if (!w || !h || w > 4096 || h > 4096 || w * h > 4096 * 2160)
    return 'This picture is too large for Find stills. Choose frames by hand here.' as const;
}

export async function scanStills(
  video: Video,
  owner: AbortSignal,
  progress: (text: string) => void,
  t: UiText = (key) => key,
) {
  owner.throwIfAborted();
  const limit = suggestionLimit(video);
  if (limit) throw new UiFailure(limit);
  const url = video.frame.getAttribute('src');
  if (!url?.startsWith('blob:')) throw new UiFailure('Choose a local video.');
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 18;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new UiFailure('This device could not read the pictures.');

  const reader = document.createElement('video');
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  const deadline = setTimeout(stop, 20_000);
  owner.addEventListener('abort', stop, { once: true });

  const draw = async (ms: number) => {
    const timeout = setTimeout(stop, 2000);
    try {
      const seconds = ms / 1000;
      await seek(reader, seconds, signal);
      signal.throwIfAborted();
      if (reader.readyState < 2 || Math.abs(reader.currentTime - seconds) > 0.1)
        throw new UiFailure('This frame could not be read.');
      ctx.drawImage(reader, 0, 0, canvas.width, canvas.height);
    } finally {
      clearTimeout(timeout);
    }
  };

  try {
    await loadReader(reader, url, signal);
    const areas = new Map<number, number | undefined>();
    const times = await findStillTimes(
      Math.floor(video.duration * 1000),
      async (at, i, count) => {
        if (i % 10 === 0)
          progress(formatUi(t('Checking picture {index} of {count}…'), { index: i + 1, count }));
        await draw(at);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      },
      signal,
      (at, before, after) => areas.set(at, changedArea(before, after)),
    );

    const scale = Math.min(1, 160 / Math.max(video.width, video.height));
    canvas.width = Math.max(1, Math.round(video.width * scale));
    canvas.height = Math.max(1, Math.round(video.height * scale));
    const results: Suggestion[] = [];
    for (const at of times) {
      await draw(at);
      results.push({ at, area: areas.get(at), preview: canvas.toDataURL('image/jpeg', 0.75) });
    }
    return results;
  } finally {
    clearTimeout(deadline);
    owner.removeEventListener('abort', stop);
    // The original player owns the blob URL. Detach this reader without revoking it.
    reader.pause();
    reader.removeAttribute('src');
    reader.load();
    canvas.width = canvas.height = 0;
  }
}
