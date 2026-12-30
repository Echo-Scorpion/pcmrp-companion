import { afterEach, expect, it, vi } from 'vitest';
import { appendDictation, dictate, dictationOptions, speechLanguage } from './dictation';

function fixture() {
  const available = vi.fn(async () => 'available');
  const start = vi.fn();
  const stop = vi.fn();
  const abort = vi.fn();
  const ready = vi.fn<(stop: () => void) => void>();
  const controller = new AbortController();
  class Recognition {
    static instance: Recognition;
    static available = available;
    lang = '';
    quality = '';
    processLocally = false;
    onstart?: () => void;
    onend?: () => void;
    onerror?: (event: { error: string }) => void;
    onresult?: (event: { results: { isFinal: boolean; 0: { transcript: string } }[] }) => void;
    constructor() {
      Recognition.instance = this;
    }
    start = () => {
      start(this.processLocally);
      this.onstart?.();
    };
    stop = stop;
    abort = abort;
  }
  vi.stubGlobal('SpeechRecognition', Recognition);
  const listen = () => dictate('en-US', controller.signal, ready);
  return {
    available,
    start,
    stop,
    abort,
    ready,
    controller,
    listen,
    current: () => Recognition.instance,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('offers the writing assistant choices without changing the original, warnings or measurements', () => {
  const words = 'Please utilize gauge G-2 at 12.50 mm and then record the reading.';
  const options = dictationOptions(words, 'en-US');
  expect(options.map((option) => option.label)).toEqual([
    'Plain wording',
    'Direct wording',
    'Separate actions',
  ]);
  expect(options.every((option) => option.text.includes('G-2 at 12.50 mm'))).toBe(true);
  expect(dictationOptions('Never utilize gauge G-2.', 'en')).toEqual([]);
  expect(dictationOptions(words, 'es')).toEqual([]);
  expect(dictationOptions(' ', 'en')).toEqual([]);
});

it('uses only a local pack, presents final words once and waits for the stop result', async () => {
  const { listen, ready, available, start, stop, abort, current } = fixture();
  expect(start).not.toHaveBeenCalled();
  const result = listen();
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
  expect(available).toHaveBeenCalledWith({
    langs: ['en-US'],
    processLocally: true,
    quality: 'dictation',
  });
  expect(start).toHaveBeenCalledWith(true);
  const engine = current();
  expect(engine.lang).toBe('en-US');
  expect(engine.quality).toBe('dictation');
  const first = { isFinal: true, 0: { transcript: 'Set the gap' } };
  engine.onresult?.({ results: [first, { isFinal: false, 0: { transcript: 'at fifty' } }] });
  ready.mock.calls[0][0]();
  expect(stop).toHaveBeenCalledOnce();
  engine.onresult?.({ results: [first, { isFinal: true, 0: { transcript: ' at fifteen.' } }] });
  engine.onend?.();
  await expect(result).resolves.toBe('Set the gap at fifteen.');
  expect(abort).not.toHaveBeenCalled();
});

it('refuses remote-only speech APIs, missing language packs and late permission responses', async () => {
  const remote = vi.fn();
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      static available = async () => 'available';
      start = remote;
    },
  );
  await expect(dictate('en-US', new AbortController().signal, vi.fn())).rejects.toThrow(
    /on-device/i,
  );
  expect(remote).not.toHaveBeenCalled();
  for (const availability of ['unavailable', 'downloadable', 'downloading']) {
    const { available, listen, start } = fixture();
    available.mockResolvedValue(availability);
    await expect(listen()).rejects.toThrow(/on-device/i);
    expect(start).not.toHaveBeenCalled();
  }
  const { listen, controller, start } = fixture();
  const late = listen();
  controller.abort();
  await expect(late).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
});

it('discards partial results on cancellation, microphone denial, silence or timeout', async () => {
  vi.useFakeTimers();
  for (const why of ['cancel', 'denied', 'silence', 'timeout']) {
    const { listen, controller, abort, stop, current } = fixture();
    const result = expect(listen()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    const engine = current();
    if (why !== 'silence')
      engine.onresult?.({ results: [{ isFinal: true, 0: { transcript: 'Not for saving' } }] });
    if (why === 'cancel') controller.abort();
    if (why === 'denied') engine.onerror?.({ error: 'not-allowed' });
    if (why === 'silence') engine.onend?.();
    if (why === 'timeout') {
      await vi.advanceTimersByTimeAsync(70_000);
      expect(stop).toHaveBeenCalledOnce();
    }
    await result;
    if (why !== 'silence') expect(abort).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  }
});

it('keeps the requested language and existing step text and never clips a quantity', () => {
  expect(speechLanguage('en', ['en-GB'])).toEqual('en-GB');
  expect(speechLanguage('es-MX', ['es-ES'])).toEqual('es-MX');
  expect(speechLanguage('fr', ['en-US'])).toEqual('fr-FR');
  expect(appendDictation('Check 12 mm.', '  Next step.  ')).toBe('Check 12 mm. Next step.');
  expect(appendDictation('Check 12 mm.\n', 'Next step.')).toBe('Check 12 mm.\nNext step.');
  expect(appendDictation('', 'Turn it.')).toBe('Turn it.');
  expect(() => appendDictation('x'.repeat(1198), '15.7 mm')).toThrow(/1,200/);
  expect(() => appendDictation('Keep', '   ')).toThrow();
});
