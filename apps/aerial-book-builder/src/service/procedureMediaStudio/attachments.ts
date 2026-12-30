import { UiFailure } from '../interfaceLanguage/issue';
import type { LeanPhoto, SopMedia } from '../generated/types.gen';
import { photoData } from '../leanPhoto';

// Only the authorized visit keeps local previews. No client paths, external URLs,
// or media bytes in procedure metadata, recovery labels or browser storage.
export type SopFiles = Record<string, Blob>;
export type SopPictures = Record<string, string>;
export type SopAttachment = { media: SopMedia; file: Blob };
export const CHUNK = 180_000;

export function decode(data: string) {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}

export function encode(data: Uint8Array) {
  let raw = '';
  for (let start = 0; start < data.length; start += 16384)
    raw += String.fromCharCode(...data.subarray(start, start + 16384));
  return btoa(raw);
}

export async function digest(file: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function videoLength(file: Blob, signal: AbortSignal) {
  if (file.size > 8 * 1024 * 1024)
    throw new UiFailure('Choose a video up to 8 MB and under 60 seconds.');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  try {
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        clear();
        reject(new UiFailure('Choose a playable MP4 or WebM with a known duration.'));
      };
      const timer = setTimeout(stop, 15000);
      function clear() {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        video.onerror = null;
        video.onloadeddata = null;
      }
      if (signal.aborted) {
        stop();
        return;
      }
      signal.addEventListener('abort', stop, { once: true });
      video.onloadeddata = () => {
        clear();
        resolve();
      };
      video.onerror = stop;
      video.src = url;
    });
    const ms = Math.round(video.duration * 1000);
    if (!video.videoWidth || !Number.isFinite(ms) || ms < 1 || ms >= 60000)
      throw new UiFailure(
        'Choose a playable video shorter than 60 seconds. Save a finished clip before adding it.',
      );
    return ms;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export async function photoAttachment(
  photo: LeanPhoto,
  role: SopMedia['role'] = 'show',
): Promise<SopAttachment> {
  const file = new Blob([decode(photo.data)], { type: photo.mime });
  return {
    file,
    media: { sha256: await digest(file), mime: photo.mime, size: file.size, alt: photo.alt, role },
  };
}

export async function readAttachments(selected: File[], signal: AbortSignal, maxCount: number) {
  if (selected.length > maxCount)
    throw new UiFailure('Choose up to {count} more files here.', { count: maxCount });
  const items: SopAttachment[] = [];
  let bytes = 0;
  for (const file of selected) {
    signal.throwIfAborted();
    const alt = file.name
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .trim()
      .slice(0, 96);
    let item: SopAttachment;
    if (file.type === 'video/mp4' || file.type === 'video/webm') {
      const duration_ms = await videoLength(file, signal);
      item = {
        file,
        media: {
          mime: file.type,
          size: file.size,
          alt,
          sha256: await digest(file),
          role: 'show',
          duration_ms,
        },
      };
    } else {
      item = await photoAttachment({ ...(await photoData(file, false)), alt });
    }
    bytes += item.file.size;
    if (bytes > 24 * 1024 * 1024)
      throw new UiFailure(
        'Choose up to 24 MB in total. Split a longer procedure into linked parts.',
      );
    items.push(item);
  }
  return items;
}
