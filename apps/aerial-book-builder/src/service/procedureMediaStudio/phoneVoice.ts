import { UiFailure } from '../interfaceLanguage/issue';
import type { LocalNarrator, NarrationSegment } from './automaticSteps';
import { canRecordWords } from './packDictation';
import { decodeTrack, pcmWindows } from './voicePcm';
import { speechWindows } from './voicePhrases';

// The optional pack is separate from the desktop installer and the page bundle.
// Only passive model bytes cross this boundary. The worker cannot contact a server.
const assets = {
  engine: [
    15051560,
    'bcdb4f39353785f1848cd8cf4a5cd6ada6cb017ed6a142b442f34d16fe0b32ad',
    6 * 1024 * 1024,
  ],
  english: [
    104271045,
    'ce010517b662fd226ed3842e1efc899fdd20e930926f38e926883cc1fc52f16b',
    66 * 1024 * 1024,
  ],
} as const;
const englishLanguage = (language: string) => /^en(?:-[a-z0-9]{2,8})*$/i.test(language);

export type VoiceUse = 'dictation' | 'video';
export function supportsPhoneVoice(language: string, use: VoiceUse = 'dictation') {
  return (
    englishLanguage(language) &&
    globalThis.isSecureContext &&
    globalThis.location?.pathname === '/capture/' &&
    !!globalThis.crypto?.subtle &&
    typeof Worker !== 'undefined' &&
    typeof DecompressionStream !== 'undefined' &&
    typeof WebAssembly !== 'undefined' &&
    typeof OfflineAudioContext !== 'undefined' &&
    (use === 'video' || canRecordWords())
  );
}

export async function verifiedBytes(
  reply: Response,
  size: number,
  digest: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (reply.status !== 200 || reply.redirected || !reply.body) throw Error();
  const reader = reply.body.pipeThrough(new DecompressionStream('gzip'), { signal }).getReader();
  const bytes = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) break;
      if (next.value.length > size - offset) throw Error();
      bytes.set(next.value, offset);
      offset += next.value.length;
    }
    if (offset !== size) throw Error();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    signal.throwIfAborted();
    if (Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('') !== digest) throw Error();
    return bytes.buffer;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function loadAsset(name: keyof typeof assets, signal: AbortSignal) {
  const path = new URL('/capture/voice/' + name + '.bin', location.origin);
  const reply = await fetch(path, {
    cache: 'no-store',
    mode: 'same-origin',
    credentials: 'same-origin',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
  });
  const [size, digest, limit] = assets[name];
  const length = Number(reply.headers.get('content-length'));
  if (reply.url !== path.href || !Number.isSafeInteger(length) || length < 1 || length > limit)
    throw Error();
  return verifiedBytes(reply, size, digest, signal);
}

export type PhoneVoice = {
  id: string;
  valid: () => boolean;
  narrate: LocalNarrator;
  steps: LocalNarrator;
  release: () => void;
};

export function phoneVoiceChannel(worker: Worker, signal: AbortSignal) {
  let live = true;
  let fail: (() => void) | undefined;
  const valid = () => live && !signal.aborted && !document.hidden;
  function close() {
    if (!live) return;
    live = false;
    signal.removeEventListener('abort', close);
    worker.terminate();
    fail?.();
  }
  signal.addEventListener('abort', close, { once: true });
  return {
    valid,
    close,
    send(
      message: object,
      transfer: ArrayBuffer[],
      expected: 'ready' | 'words',
      cancel: AbortSignal,
    ) {
      return new Promise<string>((resolve, reject) => {
        if (!valid() || fail || cancel.aborted) return reject(Error());
        const timer = setTimeout(close, 90000);
        // Preparation shares the dialog's signal. Removing the completed request
        // listener must leave the worker lifetime listener attached.
        const cancelRequest = () => close();
        function reset() {
          clearTimeout(timer);
          cancel.removeEventListener('abort', cancelRequest);
          worker.onmessage = worker.onmessageerror = worker.onerror = null;
          fail = undefined;
        }
        fail = () => {
          reset();
          reject(Error());
        };
        worker.onerror = worker.onmessageerror = close;
        worker.onmessage = ({ data }) => {
          if (!valid() || data?.state !== expected) return close();
          if (
            expected === 'words' &&
            (typeof data.text !== 'string' || data.text.length > 1200 || /\p{Cc}/u.test(data.text))
          )
            return close();
          reset();
          resolve(expected === 'ready' ? '' : data.text.trim());
        };
        cancel.addEventListener('abort', cancelRequest, { once: true });
        try {
          worker.postMessage(message, transfer);
        } catch {
          close();
        }
      });
    },
  };
}

export function phoneNarrator(
  link: Pick<ReturnType<typeof phoneVoiceChannel>, 'valid' | 'send'>,
  use: VoiceUse,
): LocalNarrator {
  return async (file, { signal, language, durationMs }) => {
    signal.throwIfAborted();
    const imported = use === 'video' && ['video/mp4', 'video/webm'].includes(file.type);
    if (
      !link.valid() ||
      !englishLanguage(language) ||
      !file.size ||
      (!imported && !['audio/webm;codecs=opus', 'audio/mp4'].includes(file.type)) ||
      file.size > (imported ? 64 : 2) * 1024 * 1024 ||
      !Number.isSafeInteger(durationMs) ||
      durationMs < 250 ||
      durationMs > (imported ? 60000 : 59999)
    )
      throw Error();
    const mono = await decodeTrack(file, signal);
    try {
      signal.throwIfAborted();
      if (Math.abs(mono.length - durationMs * 16) > (imported ? 8000 : 24000)) throw Error();
      const spoken: NarrationSegment[] = [];
      const track = mono.subarray(0, durationMs * 16);
      let offset = 0;
      const spans =
        use === 'video'
          ? speechWindows(track)
          : pcmWindows(track).map((samples) => {
              const startMs = Math.floor(offset / 16);
              offset += samples.length;
              return { startMs, endMs: Math.round(offset / 16), samples };
            });
      for (const { startMs, endMs, samples: part } of spans) {
        signal.throwIfAborted();
        if (!link.valid()) throw Error();
        // Do not turn an empty or nearly silent recording into guessed words.
        let audible = 0;
        for (const x of part) if (Math.abs(x) > 0.002) audible++;
        if (audible < 800) continue;
        const samples = part.slice();
        const text = await link.send(
          { action: 'transcribe', samples },
          [samples.buffer],
          'words',
          signal,
        );
        signal.throwIfAborted();
        if (!link.valid() || !text) throw Error();
        spoken.push({ text, startMs, endMs });
      }
      if (!spoken.length)
        throw new UiFailure('No words were recognized. Try again in a quieter place.');
      return spoken;
    } finally {
      mono.fill(0);
    }
  };
}

export async function openPhoneVoice(
  language: string,
  signal: AbortSignal,
  use: VoiceUse = 'dictation',
): Promise<PhoneVoice> {
  signal.throwIfAborted();
  if (!supportsPhoneVoice(language, use) || document.hidden) throw Error();
  const engine = await loadAsset('engine', signal);
  const english = await loadAsset('english', signal);
  signal.throwIfAborted();
  const link = phoneVoiceChannel(new Worker('/capture/voice/recognizer.js'), signal);
  try {
    await link.send({ action: 'prepare', engine, english }, [engine, english], 'ready', signal);
    if (!link.valid()) throw Error();
    return {
      id: crypto.randomUUID(),
      valid: link.valid,
      narrate: phoneNarrator(link, 'dictation'),
      steps: phoneNarrator(link, 'video'),
      release: link.close,
    };
  } catch {
    link.close();
    throw Error();
  }
}
