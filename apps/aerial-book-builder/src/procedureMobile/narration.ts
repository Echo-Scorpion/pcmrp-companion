import { dictate } from '../service/procedureMediaStudio/localSpeech';
import type { NarrationSegment } from '../service/procedureMediaStudio/automaticSteps';

// Browser dictation has no word clock. Keep only final phrases and mark
// their arrival times as editable estimates. Never infer words between events.
export function timedPhrases() {
  const marks: { text: string; at: number }[] = [];
  let previous: string[] = [];
  let valid = true;
  return {
    hear(values: string[], elapsed: number) {
      if (!valid) return;
      if (previous.some((text, i) => values[i] !== text)) valid = false;
      if (!valid || values.length === previous.length) return;
      const text = values.slice(previous.length).join(' ').trim();
      if (!text || marks.length >= 40 || text.length > 1200) {
        valid = false;
        return;
      }
      marks.push({ text, at: Math.round(elapsed) });
      previous = values.slice();
    },
    segments(duration: number): NarrationSegment[] {
      if (!valid || !Number.isSafeInteger(duration) || duration < marks.length) return [];
      let cursor = 0;
      return marks.map(({ text, at }, i) => {
        const startMs = cursor;
        const endMs =
          i === marks.length - 1
            ? duration
            : Math.max(cursor + 1, Math.min(at, duration - (marks.length - i - 1)));
        cursor = endMs;
        return { startMs, endMs, text };
      });
    },
  };
}

export function startVoice(locale: string, signal: AbortSignal, listen: () => void) {
  const began = performance.now();
  const phrases = timedPhrases();
  const pending = new AbortController();
  const watch = AbortSignal.any([signal, pending.signal]);
  let stop: (() => void) | undefined;
  const ready = dictate(
    locale,
    watch,
    (end) => {
      stop = end;
      listen();
    },
    (values) => phrases.hear(values, performance.now() - began),
  ).then(
    () => phrases,
    () => undefined,
  );
  return {
    finish() {
      if (stop) stop();
      else pending.abort();
      return ready;
    },
  };
}
