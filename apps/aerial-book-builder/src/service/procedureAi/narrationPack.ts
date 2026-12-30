import { maxDuration, maxSteps } from '../../../../companion-capture/limits.mjs';
import { sidecarCall } from '../../hooks/useSidecar';
import type { LeanOwner } from '../leanClient';
import { UiFailure } from '../interfaceLanguage/issue';
import { languageCode } from '../procedureWork';
import { decodeTrack, pcmWindows } from '../procedureMediaStudio/voicePcm';
import { fitVoiceDraft } from '../procedureMediaStudio/voicePhrases';
export { pcmWindows } from '../procedureMediaStudio/voicePcm';
import {
  narrationCues,
  type LocalNarrator,
  type NarrationSegment,
} from '../procedureMediaStudio/automaticSteps';

type Owner = Pick<LeanOwner, 'context' | 'valid' | 'supervise'>;
const method = 'service.procedure.translate';
const sampleRate = 16000;
const permitted = (owner: Owner) => owner.supervise && owner.valid();
const expired = () => new UiFailure('Your access changed. Reopen this page.');

function send<T>(owner: Owner, command: Record<string, unknown>) {
  return sidecarCall<T>(method, { expected_context: owner.context, command });
}

export async function voiceAvailable(owner: Owner, language: string) {
  if (!permitted(owner) || !languageCode.test(language)) return false;
  try {
    const answer = await send<{ available: boolean }>(owner, { action: 'speech_status', language });
    return permitted(owner) && answer?.available === true;
  } catch {
    return false;
  }
}

function pcm64(samples: Float32Array) {
  const raw = new Uint8Array(samples.length * 2);
  const view = new DataView(raw.buffer);
  for (let i = 0; i < samples.length; i++)
    view.setInt16(i * 2, Math.min(32767, Math.max(-32768, Math.round(samples[i] * 32768))), true);
  const bytes: string[] = [];
  for (let i = 0; i < raw.length; i += 16384)
    bytes.push(String.fromCharCode(...raw.subarray(i, i + 16384)));
  const result = btoa(bytes.join(''));
  raw.fill(0);
  return result;
}

export function localNarrator(owner: Owner, decode = decodeTrack): LocalNarrator {
  return async (file, { language, signal, durationMs, available }) => {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(durationMs) || durationMs < 250 || durationMs > maxDuration)
      throw new UiFailure('Choose a recording with up to 20 minutes of narration.');
    if (!(await voiceAvailable(owner, language)))
      throw new UiFailure('Local speech recognition is unavailable for this language.');
    signal.throwIfAborted();
    const samples = await decode(file, signal);
    try {
      signal.throwIfAborted();
      if (!permitted(owner)) throw expired();
      if (Math.abs(samples.length - durationMs * 16) > sampleRate * 1.5)
        throw new UiFailure(
          'Audio and video lengths differ. Check the recording or use screen changes.',
        );
      const segments: NarrationSegment[] = [];
      let offset = 0;
      for (const window of pcmWindows(samples.subarray(0, durationMs * 16))) {
        signal.throwIfAborted();
        if (!permitted(owner)) throw expired();
        // A quiet span still advances the clock. Only skip samples that
        // would all encode to exact PCM16 silence in the local worker.
        if (!window.some((value) => Math.round(value * 32768) !== 0)) {
          offset += Math.floor(window.length / 16);
          continue;
        }
        const id = crypto.randomUUID();
        const abort = () => void send(owner, { action: 'cancel', id }).catch(() => {});
        signal.addEventListener('abort', abort, { once: true });
        try {
          const reply = await send<{ segments: NarrationSegment[] }>(owner, {
            action: 'transcribe',
            id,
            language,
            pcm: pcm64(window),
          });
          signal.throwIfAborted();
          if (!permitted(owner)) throw expired();
          if (!Array.isArray(reply?.segments))
            throw new UiFailure('Check the recording and try again. No steps were added.');
          if (reply.segments.length) {
            narrationCues(reply.segments, Math.floor(window.length / 16), maxSteps);
            for (const segment of reply.segments)
              segments.push({
                ...segment,
                startMs: offset + segment.startMs,
                endMs: offset + segment.endMs,
              });
          }
        } finally {
          signal.removeEventListener('abort', abort);
        }
        offset += Math.floor(window.length / 16);
      }
      if (!segments.length)
        throw new UiFailure('No clear speech found. Check the recording or use screen changes.');
      return fitVoiceDraft(segments, durationMs, available);
    } finally {
      samples.fill(0);
    }
  };
}
