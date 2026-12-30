import type { UiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { canvasAt, draw, viewport, type Mark } from './render';
import { seek, type Video } from './video';
import { webm } from './webm';

const maxBytes = 8_388_608;
const tooLarge = 'The video exceeds 8 MiB. Shorten the clip and try again.';

export async function clipFile(
  video: Video,
  marks: Mark[],
  start: number,
  end: number,
  signal: AbortSignal,
  progress: (message: string) => void,
  t: UiText = (key) => key,
) {
  const ms = Math.round(1000 * (end - start));
  if (!(start >= 0 && end <= video.duration && ms > 0 && ms < 60_000))
    throw new UiFailure('Choose a clip under one minute within the video.');
  const box = viewport(video, marks);
  const scale = Math.min(1, 960 / Math.max(box.width, box.height));
  const width = Math.max(2, Math.round((box.width * scale) / 2) * 2);
  const height = Math.max(2, Math.round((box.height * scale) / 2) * 2);
  const config: VideoEncoderConfig = {
    codec: 'vp8',
    width,
    height,
    framerate: 12,
    bitrate: Math.min(2_000_000, Math.floor(55_000_000_000 / ms)),
  };
  if (
    typeof VideoEncoder === 'undefined' ||
    !(await VideoEncoder.isConfigSupported(config)).supported
  )
    throw new UiFailure('This device cannot make a WebM clip. You can still attach a frame.');
  signal.throwIfAborted();

  const canvas = canvasAt(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new UiFailure('This device could not prepare a clip.');
  const flat = canvasAt(box.width, box.height);
  const chunks: EncodedVideoChunk[] = [];
  let bytes = 0,
    failed = false;
  const encoder = new VideoEncoder({
    output(chunk) {
      bytes += chunk.byteLength;
      if (bytes <= maxBytes) chunks.push(chunk);
    },
    error() {
      failed = true;
    },
  });
  function stop() {
    if (encoder.state !== 'closed') encoder.close();
  }
  signal.addEventListener('abort', stop, { once: true });
  const original = video.frame.currentTime;
  try {
    encoder.configure(config);
    const count = Math.ceil((ms * 12) / 1000);
    let previous = -1;
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      if (failed) throw new UiFailure('Could not prepare this clip. Try a shorter selection.');
      if (bytes > maxBytes) throw new UiFailure(tooLarge);
      const timestamp = Math.round((i * ms * 1000) / count);
      await seek(video.frame, start + timestamp / 1_000_000, signal);
      signal.throwIfAborted();
      // Only masked canvas pixels go to the encoder. No source audio or metadata is copied.
      draw(flat, video, marks);
      ctx.drawImage(flat, 0, 0, width, height);
      const frame = new VideoFrame(canvas, { timestamp });
      try {
        encoder.encode(frame, { keyFrame: i % 24 === 0 });
      } finally {
        frame.close();
      }
      if (encoder.encodeQueueSize > 8) await encoder.flush();
      const percent = Math.floor((100 * i) / count);
      if (percent !== previous) progress(t('Preparing silent clip…') + ' ' + percent + '%');
      previous = percent;
    }
    await encoder.flush();
    signal.throwIfAborted();
    if (bytes > maxBytes) throw new UiFailure(tooLarge);
    if (failed || chunks.length !== count || chunks[0].type !== 'key')
      throw new UiFailure('The clip is incomplete. Try again with a shorter selection.');
    const file = webm(chunks, width, height, ms);
    if (file.size > maxBytes) throw new UiFailure(tooLarge);
    return file;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    if (!signal.aborted) await seek(video.frame, original, signal);
  }
}
