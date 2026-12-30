import { recordVoiceTrack } from '../service/procedureMediaStudio/packDictation';
import type { PhoneVoice } from '../service/procedureMediaStudio/phoneVoice';
import { fitVoiceDraft } from '../service/procedureMediaStudio/voicePhrases';

// Start only after the silent camera recorder has started. The microphone may
// come online later. Its samples never become part of the resulting camera file.
export function startVoiceTake(
  language: string,
  signal: AbortSignal,
  voice: Pick<PhoneVoice, 'valid' | 'steps'>,
  listening: () => void,
) {
  const cameraStart = performance.now();
  const permission = new AbortController();
  let stop: (() => void) | undefined;
  let offset = 0;
  const raw = recordVoiceTrack({
    valid: voice.valid,
    signal: AbortSignal.any([signal, permission.signal]),
    ready: (finish) => {
      offset = Math.round(performance.now() - cameraStart);
      stop = finish;
      listening();
    },
    stopping: () => {},
  }).catch(() => undefined);
  return {
    async finish() {
      if (stop) stop();
      else permission.abort();
      const audio = await raw;
      if (!audio || signal.aborted || !voice.valid()) return;
      try {
        const parts = await voice.steps(audio.file, {
          signal,
          language,
          durationMs: audio.durationMs,
        });
        if (signal.aborted || !voice.valid() || !parts.length) return;
        const shifted = parts.map((p) => ({
          ...p,
          startMs: p.startMs + offset,
          endMs: p.endMs + offset,
        }));
        return {
          segments(durationMs: number) {
            if (
              signal.aborted ||
              !voice.valid() ||
              Math.abs(offset + audio.durationMs - durationMs) > 500
            )
              return [];
            try {
              return fitVoiceDraft(
                shifted.map((p) => ({ ...p, endMs: Math.min(durationMs, p.endMs) })),
                durationMs,
              );
            } catch {
              return [];
            }
          },
        };
      } catch {
        return;
      }
    },
  };
}
