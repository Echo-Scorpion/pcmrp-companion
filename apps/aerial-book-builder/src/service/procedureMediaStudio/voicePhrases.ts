import { maxSteps } from '../../../../companion-capture/limits.mjs';
import { UiFailure } from '../interfaceLanguage/issue';
import { narrationCues, type NarrationSegment } from './automaticSteps';
import { pcmWindows } from './voicePcm';

const exceeds = () =>
  new UiFailure('Use one to 40 ordered narration segments that fit this draft and recording.');
const rate = 16; // samples per millisecond
const frame = 20 * rate;
type Window = { startMs: number; endMs: number; samples: Float32Array };

// Keep a 160 ms lead and tail around each phrase. A long gap is a suggested
// edit point. Short gaps within an instruction never create their own step.
export function speechWindows(audio: Float32Array) {
  if (audio.length > 60_000 * rate || !audio.every(Number.isFinite)) throw exceeds();
  const spans: Window[] = [];
  let first = -1;
  let last = 0;
  let speech = 0;
  function flush() {
    if (first >= 0 && speech >= 4) {
      const from = Math.max(first - 160 * rate, 0);
      const to = Math.min(last + 160 * rate, audio.length);
      if (to - from >= 250 * rate) {
        let offset = from;
        for (const samples of pcmWindows(audio.subarray(from, to))) {
          const startMs = Math.floor(offset / rate);
          offset += samples.length;
          spans.push({ startMs, endMs: Math.floor(offset / rate), samples });
        }
      }
    }
    first = -1;
    speech = 0;
  }
  for (let i = 0; i < audio.length; i += frame) {
    let power = 0;
    const end = Math.min(i + frame, audio.length);
    for (let j = i; j < end; j++) power += audio[j] * audio[j];
    if (power > 0.002 ** 2 * (end - i)) {
      if (first < 0) first = i;
      speech++;
      last = end;
    } else if (first >= 0 && end - last >= 640 * rate) flush();
  }
  flush();
  return spans;
}

// Long recordings can produce more fragments than the editor has rows.
// Combine adjacent phrases, preserving every word, without crossing the
// available row count or 1,200-character limit. Invalid or unfit answers fail
// as a whole. Grouping never repairs an invalid reply or rewrites its content.
export function fitVoiceDraft(
  parts: readonly NarrationSegment[],
  duration: number,
  available = maxSteps,
): NarrationSegment[] {
  if (
    !Number.isSafeInteger(available) ||
    available < 1 ||
    available > maxSteps ||
    !parts.length ||
    parts.length > maxSteps * 60
  )
    throw exceeds();
  for (let i = 0; i < parts.length; i += maxSteps) {
    narrationCues(parts.slice(i, i + maxSteps), duration, maxSteps);
    if (i && parts[i].startMs < parts[i - 1].endMs) throw exceeds();
  }
  if (parts.length <= available) return [...parts];
  // A suffix needs at least this many rows, even with the longest legal
  // groups. Keep space for a later long phrase when choosing an earlier cut.
  const n = parts.length;
  const required = new Uint16Array(n + 1);
  const ends = new Uint16Array(n);
  let stop = n,
    length = 0;
  for (let i = n - 1; i >= 0; i--) {
    length += parts[i].text.length + 1;
    while (length > 1201) length -= parts[--stop].text.length + 1;
    ends[i] = stop;
    required[i] = 1 + required[stop];
  }
  if (required[0] > available) throw exceeds();
  const result: NarrationSegment[] = [];
  for (let from = 0; from < n; ) {
    const left = available - result.length;
    const target = (parts[n - 1].endMs - parts[from].startMs) / left;
    let score = Infinity;
    let best = 0;
    for (let i = from + 1; i <= Math.min(ends[from], n - left + 1); i++) {
      if (required[i] > left - 1) continue;
      const span = parts[i - 1].endMs - parts[from].startMs;
      const error = Math.abs(span - target);
      if (error < score) {
        score = error;
        best = i;
      }
    }
    if (!best) throw exceeds();
    result.push({
      startMs: parts[from].startMs,
      endMs: parts[best - 1].endMs,
      text: parts
        .slice(from, best)
        .map((p) => p.text)
        .join('\n'),
    });
    from = best;
  }
  narrationCues(result, duration, available);
  return result;
}
