import { UiFailure } from '../interfaceLanguage/issue';
// WebView support for on-device recognition varies. Never substitute the
// default recognition service, install a language pack, or save microphone data.
type Result = { isFinal: boolean; 0?: { transcript: string } };
type Recognition = {
  processLocally: boolean;
  quality?: string;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<Result> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type Engine = {
  new (): Recognition;
  available?: (options: {
    langs: string[];
    processLocally: true;
    quality: 'dictation';
  }) => Promise<string>;
};

const unavailable =
  'On-device dictation is unavailable for this language. Type the instruction or use an approved voice input method.';
const failed = 'Dictation stopped. Check microphone access and try again.';

function engine() {
  const api = globalThis as typeof globalThis & {
    SpeechRecognition?: Engine;
    webkitSpeechRecognition?: Engine;
  };
  return api.SpeechRecognition ?? api.webkitSpeechRecognition;
}

export function hasLocalSpeech() {
  return typeof engine()?.available === 'function';
}

export function speechLanguage(language: string, preferred: readonly string[]) {
  // Keep the author's explicit locale. For a language-only code prefer a
  // matching device dialect, otherwise ask for its likely region.
  if (!/^[a-z]{2,3}$/.test(language)) return language;
  const match = preferred.find((code) => code.toLowerCase().startsWith(language + '-'));
  if (match) return match;
  const region = new Intl.Locale(language).maximize().region;
  return region ? language + '-' + region : language;
}

function joinWords(before: string, after: string) {
  const gap =
    before &&
    !/\s$/u.test(before) &&
    !/^[.,!?。！？、]/u.test(after) &&
    !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(before);
  return before + (gap ? ' ' : '') + after;
}

export function appendDictation(value: string, words: string) {
  if (!words.trim()) throw new UiFailure('Say or type an instruction before adding it.');
  const next = joinWords(value, words.trim());
  if (next.length > 1200)
    throw new UiFailure(
      'Shorten the dictation. The complete instruction can have up to 1,200 characters.',
    );
  return next;
}

export function dictate(
  language: string,
  signal: AbortSignal,
  ready: (stop: () => void) => void,
  phrases?: (finals: string[]) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let speech: Recognition | undefined;
    let active = false;
    let closed = false;
    let stopping = false;
    let words = '';
    let timer = setTimeout(cancel, 20_000);
    function finish(error?: typeof unavailable | typeof failed) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (speech) {
        speech.onstart = speech.onresult = speech.onend = speech.onerror = null;
        if (active) {
          try {
            speech.abort();
          } catch {
            /* Already closed by the device. */
          }
        }
      }
      if (error) reject(new UiFailure(error));
      else if (!words)
        reject(new UiFailure('No words were recognized. Try again in a quieter place.'));
      else resolve(words);
      words = '';
    }
    function cancel() {
      finish(failed);
    }
    function stop() {
      if (closed || stopping || !speech) return;
      stopping = true;
      clearTimeout(timer);
      timer = setTimeout(cancel, 5000);
      try {
        speech.stop();
      } catch {
        cancel();
      }
    }
    async function start() {
      const Local = engine();
      if (!Local?.available || !language) return finish(unavailable);
      const state = await Local.available({
        langs: [language],
        processLocally: true,
        quality: 'dictation',
      });
      if (closed) return;
      if (state !== 'available') return finish(unavailable);
      speech = new Local();
      if (!('processLocally' in speech)) return finish(unavailable);
      speech.processLocally = true;
      if (speech.processLocally !== true) return finish(unavailable);
      speech.lang = language;
      if ('quality' in speech) speech.quality = 'dictation';
      speech.interimResults = false;
      speech.continuous = true;
      speech.onstart = () => {
        clearTimeout(timer);
        timer = setTimeout(stop, 59_000);
        ready(stop);
      };
      speech.onresult = ({ results }) => {
        // Each event contains the entire recognition result list, including
        // earlier phrases. Rebuild once so quantities cannot be duplicated.
        const confirmed = Array.from(results)
          .filter((r) => r.isFinal)
          .map((result) => result[0]?.transcript.trim() ?? '')
          .filter(Boolean);
        words = confirmed.reduce(joinWords, '').trim();
        phrases?.(confirmed);
      };
      speech.onerror = ({ error }) =>
        finish(error === 'language-not-supported' ? unavailable : failed);
      speech.onend = () => {
        active = false;
        finish();
      };
      active = true;
      speech.start();
    }
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    void start().catch(() => finish(active ? failed : unavailable));
  });
}
