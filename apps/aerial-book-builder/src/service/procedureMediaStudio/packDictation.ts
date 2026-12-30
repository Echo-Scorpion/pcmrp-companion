import { createContext, useContext, useEffect, useState } from 'react';
import { UiFailure } from '../interfaceLanguage/issue';
import type { LocalNarrator } from './automaticSteps';
import { appendDictation } from './localSpeech';

type VoiceSource = {
  id: string;
  available: (language: string) => Promise<boolean>;
  valid: () => boolean;
  narrate: LocalNarrator;
};

// Only the desktop editor can supply this context. The phone build keeps
// its own local browser or keyboard input without importing the IPC bridge.
export const LocalVoice = createContext<VoiceSource | undefined>(undefined);
function permitted(check: () => boolean) {
  try {
    return check();
  } catch {
    // A disposed session can no longer confirm access to this recording.
    return false;
  }
}

export function usePackVoice(language: string) {
  const source = useContext(LocalVoice);
  const [ready, setReady] = useState('');
  const key = source ? JSON.stringify([source.id, language]) : '';
  useEffect(() => {
    if (
      !source ||
      !permitted(source.valid) ||
      !canRecordWords() ||
      typeof OfflineAudioContext === 'undefined'
    )
      return;
    let live = true;
    void source.available(language).then(
      (ok) => {
        if (live) setReady(ok ? key : '');
      },
      () => {
        if (live) setReady('');
      },
    );
    return () => {
      live = false;
    };
  }, [source, language, key]);
  return key && key === ready && source && permitted(source.valid) ? source : undefined;
}

type Request = {
  language: string;
  signal: AbortSignal;
  narrate: LocalNarrator;
  valid: () => boolean;
  ready: (stop: () => void) => void;
  stopping: () => void;
};

const failure = () => new UiFailure('Dictation stopped. Check microphone access and try again.');
function recordingFormat() {
  try {
    if (
      typeof navigator.mediaDevices?.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined' ||
      typeof MediaRecorder.isTypeSupported !== 'function'
    )
      return;
    if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus'))
      return { mimeType: 'audio/webm;codecs=opus', name: 'dictation.webm' };
    if (MediaRecorder.isTypeSupported('audio/mp4'))
      return { mimeType: 'audio/mp4', name: 'dictation.m4a' };
  } catch {
    // A blocked media API must leave manual entry usable.
    return;
  }
}
export function canRecordWords() {
  return !!recordingFormat();
}

// Do not record into the procedure's media library. Only a short-lived,
// audio-only take can reach the pinned narrator. End the device session before
// decoding or starting a potentially slow local model.
export function recordVoiceTrack({
  valid,
  signal,
  ready,
  stopping,
}: Pick<Request, 'valid' | 'signal' | 'ready' | 'stopping'>) {
  return new Promise<{ file: File; durationMs: number }>((resolve, reject) => {
    let recorder: MediaRecorder | undefined;
    let stream: MediaStream | undefined;
    let closed = false;
    let durationMs = 0;
    let start = 0;
    const chunks: Blob[] = [];
    const allowed = () => !signal.aborted && permitted(valid);
    const guard = setInterval(() => {
      if (!allowed()) discard();
    }, 250);
    let timer = setTimeout(discard, 20_000);

    function release() {
      for (const track of stream?.getTracks() ?? []) {
        track.removeEventListener('ended', discard);
        track.removeEventListener('mute', discard);
        track.stop();
      }
      stream = undefined;
    }

    function finish() {
      closed = true;
      clearTimeout(timer);
      clearInterval(guard);
      signal.removeEventListener('abort', discard);
      release();
      chunks.length = 0;
    }

    function discard() {
      if (closed) return;
      finish();
      if (recorder?.state === 'recording') {
        // Device loss can finish the recorder between its state read and stop.
        try {
          recorder.stop();
        } catch {
          /* Tracks have already been stopped. */
        }
      }
      reject(failure());
    }

    function stop() {
      if (closed || durationMs || !recorder) return;
      if (!allowed() || recorder.state !== 'recording') return discard();
      durationMs = Math.round(performance.now() - start);
      if (durationMs < 250 || durationMs >= 60_000) return discard();
      clearTimeout(timer);
      timer = setTimeout(discard, 5_000);
      try {
        stopping();
        recorder.stop();
      } catch {
        discard();
      } finally {
        release();
      }
    }

    const format = recordingFormat();
    if (!allowed() || !format) return discard();
    signal.addEventListener('abort', discard, { once: true });
    let obtaining: Promise<MediaStream>;
    try {
      obtaining = navigator.mediaDevices.getUserMedia({ video: false, audio: true });
    } catch {
      return discard();
    }
    void obtaining
      .then((input) => {
        stream = input;
        if (closed) return release();
        if (!allowed() || input.getTracks().length !== 1) return discard();
        const mic = input.getAudioTracks()[0];
        if (!mic || mic.muted || mic.readyState !== 'live') return discard();
        mic.addEventListener('ended', discard);
        mic.addEventListener('mute', discard);
        recorder = new MediaRecorder(input, {
          mimeType: format.mimeType,
          audioBitsPerSecond: 64_000,
        });
        recorder.addEventListener('dataavailable', ({ data }) => {
          if (!closed && data.size) chunks.push(data);
        });
        recorder.addEventListener('error', discard);
        recorder.addEventListener('stop', () => {
          if (closed || !allowed() || !durationMs || !chunks.length) return discard();
          const file = new File(chunks, format.name, { type: format.mimeType });
          if (file.size > 2 * 1024 * 1024) return discard();
          finish();
          resolve({ file, durationMs });
        });
        recorder.start();
        start = performance.now();
        clearTimeout(timer);
        timer = setTimeout(stop, 59_000);
        ready(stop);
      })
      .catch(discard);
  });
}

export async function dictateWithPack(request: Request) {
  const { file, durationMs } = await recordVoiceTrack(request);
  const { signal, language, valid, narrate } = request;
  if (signal.aborted || !permitted(valid)) throw failure();
  const segments = await narrate(file, { language, durationMs, signal });
  if (signal.aborted || !permitted(valid) || !segments.length) throw failure();
  return segments.reduce((words, segment) => appendDictation(words, segment.text), '');
}
