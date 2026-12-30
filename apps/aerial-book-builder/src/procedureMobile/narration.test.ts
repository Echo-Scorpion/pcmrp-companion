import { expect, it, vi } from 'vitest';
import { startVoice, timedPhrases } from './narration';

it('keeps all quantities and joins simultaneous final words without duplicate cumulative speech events', () => {
  const phrases = timedPhrases();
  phrases.hear(['Turn to 5 mm.'], 500);
  phrases.hear(['Turn to 5 mm.'], 600);
  phrases.hear(['Turn to 5 mm.', 'Do not remove', 'the pin.'], 2400);
  expect(phrases.segments(2000)).toEqual([
    { text: 'Turn to 5 mm.', startMs: 0, endMs: 500 },
    { text: 'Do not remove the pin.', startMs: 500, endMs: 2000 },
  ]);
  phrases.hear(['Change to 20 mm.'], 2600);
  expect(phrases.segments(3000)).toEqual([]);
});

it('never starts a remote recognition service or silently installs language assets', async () => {
  const start = vi.fn();
  const install = vi.fn();
  class NoLocal {
    static available = vi.fn().mockResolvedValue('downloadable');
    static install = install;
    start = start;
  }
  vi.stubGlobal('SpeechRecognition', NoLocal);
  try {
    const voice = startVoice('en-US', new AbortController().signal, vi.fn());
    await Promise.resolve();
    await expect(voice.finish()).resolves.toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(NoLocal.available).toHaveBeenCalledWith(
      expect.objectContaining({ processLocally: true }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it('stops only one local listener and drops unconfirmed speech on cancellation', async () => {
  const abort = vi.fn();
  class Local {
    static available = vi.fn().mockResolvedValue('available');
    processLocally = false;
    onstart?: () => void;
    start() {
      expect(this.processLocally).toBe(true);
      this.onstart?.();
    }
    abort = abort;
  }
  vi.stubGlobal('SpeechRecognition', Local);
  try {
    const controller = new AbortController();
    const ready = vi.fn();
    const voice = startVoice('en-US', controller.signal, ready);
    await Promise.resolve();
    expect(ready).toHaveBeenCalledTimes(1);
    controller.abort();
    await expect(voice.finish()).resolves.toBeUndefined();
    expect(abort).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
