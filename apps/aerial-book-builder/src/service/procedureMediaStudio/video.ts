import { UiFailure } from '../interfaceLanguage/issue';
export type Video = { frame: HTMLVideoElement; width: number; height: number; duration: number };

function waitFor(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(failed, 12_000);
    function clear() {
      clearTimeout(timer);
      signal.removeEventListener('abort', failed);
      video.removeEventListener('error', failed);
      video.removeEventListener(event, ready);
    }
    function failed() {
      clear();
      reject(new UiFailure('Could not read this video. Choose another WebM or MP4.'));
    }
    function ready() {
      clear();
      resolve();
    }
    signal.addEventListener('abort', failed, { once: true });
    video.addEventListener('error', failed, { once: true });
    video.addEventListener(event, ready, { once: true });
  });
}

export async function seek(video: HTMLVideoElement, time: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (video.currentTime !== time) video.currentTime = time;
  if (video.seeking) await waitFor(video, 'seeked', signal);
}

export function disposeVideo(video: HTMLVideoElement) {
  const url = video.getAttribute('src');
  if (!url) return;
  video.pause();
  video.removeAttribute('src');
  video.load();
  URL.revokeObjectURL(url);
}

export async function openVideo(file: File, signal: AbortSignal): Promise<Video> {
  const header = new DataView(await file.slice(0, 12).arrayBuffer());
  if (
    header.byteLength < 12 ||
    !(
      (file.type === 'video/mp4' && header.getUint32(4) === 0x66747970) ||
      (file.type === 'video/webm' && header.getUint32(0) === 0x1a45dfa3)
    )
  )
    throw new UiFailure('Choose an MP4 or WebM video.');
  signal.throwIfAborted();
  const frame = document.createElement('video');
  frame.muted = true;
  frame.playsInline = true;
  frame.disableRemotePlayback = true;
  frame.src = URL.createObjectURL(file);
  try {
    await waitFor(frame, 'loadeddata', signal);
    // Chromium recordings may have an open duration until the decoder reaches the last frame.
    if (frame.duration === Infinity) {
      await seek(frame, 1e9, signal);
      await seek(frame, 0, signal);
    }
    const { videoWidth, videoHeight, duration } = frame;
    if (!videoWidth || !videoHeight || !Number.isFinite(duration) || duration <= 0)
      throw new UiFailure('This video needs a picture and a known playback time.');
    const ratio = Math.min(1, 1600 / Math.max(videoWidth, videoHeight));
    return {
      frame,
      width: Math.max(1, Math.round(videoWidth * ratio)),
      height: Math.max(1, Math.round(videoHeight * ratio)),
      duration,
    };
  } catch (error) {
    disposeVideo(frame);
    throw error;
  }
}
