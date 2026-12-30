import { maxDuration } from '../../../../companion-capture/limits.mjs';
import { UiFailure } from '../interfaceLanguage/issue';

const sampleRate = 16000;
const maxSeconds = maxDuration / 1000;

// Keep one continuous clock. Prefer a pause between 21 s and 28 s instead of
// cutting a spoken instruction at exactly 30 s. Never discard samples.
export function pcmWindows(samples: Float32Array) {
  if (
    samples.length < 4000 ||
    samples.length > sampleRate * maxSeconds ||
    !samples.every(Number.isFinite)
  )
    throw new UiFailure('Choose a recording with up to 20 minutes of narration.');
  const windows: Float32Array[] = [];
  let offset = 0;
  while (samples.length - offset > 30 * sampleRate) {
    let cut = offset + 28 * sampleRate;
    let quiet = Infinity;
    for (let i = cut; i >= offset + 21 * sampleRate; i -= 320) {
      let power = 0;
      for (let j = i - 1440; j < i + 1440; j++) power += samples[j] * samples[j];
      if (power < quiet) {
        cut = i;
        quiet = power;
      }
      if (power === 0) break;
    }
    windows.push(samples.subarray(offset, cut));
    offset = cut;
  }
  windows.push(samples.subarray(offset));
  return windows;
}

export async function decodeTrack(file: File, signal: AbortSignal) {
  if (file.size > 256 * 1024 * 1024)
    throw new UiFailure('Use a shorter local video to read narration.');
  const raw = await file.arrayBuffer();
  signal.throwIfAborted();
  let track: AudioBuffer;
  try {
    const context = new OfflineAudioContext(1, 1, sampleRate);
    track = await context.decodeAudioData(raw);
  } catch {
    throw new UiFailure(
      'No readable audio track. Choose a narrated recording or use screen changes.',
    );
  }
  signal.throwIfAborted();
  if (
    track.numberOfChannels < 1 ||
    track.numberOfChannels > 8 ||
    track.sampleRate !== sampleRate ||
    track.length > sampleRate * (maxSeconds + 1)
  )
    throw new UiFailure('Use a shorter local video to read narration.');
  const mono = new Float32Array(track.length);
  for (let c = 0; c < track.numberOfChannels; c++) {
    const channel = track.getChannelData(c);
    for (let i = 0; i < channel.length; i++) mono[i] += channel[i] / track.numberOfChannels;
  }
  return mono;
}
