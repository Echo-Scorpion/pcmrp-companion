import { UiFailure } from '../service/interfaceLanguage/issue';
import { recordingModel } from '../service/procedureAi/browser';
import type { PhoneVoice } from '../service/procedureMediaStudio/phoneVoice';
import { fitVoiceDraft } from '../service/procedureMediaStudio/voicePhrases';
import {
  narrationCues,
  type NarrationSegment,
} from '../service/procedureMediaStudio/automaticSteps';

const rate = 16000;
const unavailable = () =>
  new UiFailure(
    'This recording could not be transcribed on this device. Use captions or choose frames.',
  );

function primary(code: string) {
  return code.split('-')[0];
}

export function canReadAudio(
  file: Pick<File, 'size' | 'type'>,
  language: string,
  durationMs: number,
) {
  if (
    typeof OfflineAudioContext === 'undefined' ||
    !Number.isSafeInteger(durationMs) ||
    durationMs < 250 ||
    durationMs > 60_000 ||
    !file.size ||
    file.size > 64 * 1024 * 1024 ||
    !['video/mp4', 'video/webm'].includes(file.type) ||
    !/^(en|es|de|fr|ja)(?:-[A-Za-z0-9]{2,8})*$/.test(language)
  )
    return false;
  return true;
}

export async function recordingCanSuggest(
  file: Pick<File, 'size' | 'type'>,
  language: string,
  durationMs: number,
) {
  if (!canReadAudio(file, language, durationMs)) return false;
  try {
    return (await recordingModel(primary(language)).availability()) === 'available';
  } catch {
    return false;
  }
}

function audible(audio: AudioBuffer, durationMs: number) {
  if (
    audio.sampleRate !== rate ||
    audio.numberOfChannels < 1 ||
    audio.numberOfChannels > 2 ||
    !Number.isFinite(audio.duration) ||
    Math.abs(audio.duration * 1000 - durationMs) > 500 ||
    audio.length > 61 * rate
  )
    return false;
  let count = 0;
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const channel = audio.getChannelData(c);
    for (const sample of channel) {
      if (!Number.isFinite(sample)) return false;
      if (Math.abs(sample) > 0.001) count++;
    }
  }
  return count >= 160;
}

// Importing a recording alone never reads its soundtrack. The separate button
// supplies consent. Let the same review and validation rules handle every source.
export async function spokenRecording(
  file: File,
  language: string,
  durationMs: number,
  available: number,
  signal: AbortSignal,
  voice?: Pick<PhoneVoice, 'valid' | 'steps'>,
): Promise<NarrationSegment[]> {
  signal.throwIfAborted();
  try {
    if (voice) {
      if (!voice.valid() || primary(language) !== 'en' || !canReadAudio(file, language, durationMs))
        throw unavailable();
      const parts = await voice.steps(file, { language, durationMs, signal });
      signal.throwIfAborted();
      if (!voice.valid()) throw unavailable();
      return fitVoiceDraft(parts, durationMs, available);
    }
    if (!(await recordingCanSuggest(file, language, durationMs))) throw unavailable();
    signal.throwIfAborted();
    const raw = await file.arrayBuffer();
    signal.throwIfAborted();
    const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(raw);
    signal.throwIfAborted();
    if (!audible(audio, durationMs)) throw unavailable();
    const result = await recordingModel(primary(language)).transcribe(audio, durationMs, signal);
    signal.throwIfAborted();
    if (!Array.isArray(result)) throw unavailable();
    narrationCues(result, durationMs, available);
    return result;
  } catch {
    signal.throwIfAborted();
    throw unavailable();
  }
}
