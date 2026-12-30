import { afterEach, expect, it, vi } from 'vitest';
import { startVoiceTake } from './voiceTake';
import { recordVoiceTrack } from '../service/procedureMediaStudio/packDictation';

vi.mock('../service/procedureMediaStudio/packDictation', () => ({ recordVoiceTrack: vi.fn() }));
afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});
const file = new File(['voice'], 'take.webm', { type: 'audio/webm' });
it('keeps camera and microphone separate and offsets the speech clock after permission', async () => {
  vi.useFakeTimers();
  const mic = vi.mocked(recordVoiceTrack);
  const ready = vi.fn();
  const stop = vi.fn();
  const steps = vi
    .fn()
    .mockResolvedValue([{ startMs: 120, endMs: 2300, text: 'Inspect the bracket.' }]);
  mic.mockImplementation(
    ({ ready }) =>
      new Promise((resolve) => {
        setTimeout(
          () =>
            ready(() => {
              stop();
              resolve({ file, durationMs: 2400 });
            }),
          550,
        );
      }),
  );
  const signal = new AbortController().signal;
  const take = startVoiceTake('en', signal, { valid: () => true, steps }, ready);
  await vi.advanceTimersByTimeAsync(2950);
  expect(ready).toHaveBeenCalledOnce();
  expect(steps).not.toHaveBeenCalled();
  const staged = take.finish();
  expect(stop).toHaveBeenCalledOnce();
  expect(await staged.then((v) => v?.segments(2950))).toEqual([
    { startMs: 670, endMs: 2850, text: 'Inspect the bracket.' },
  ]);
  expect(steps).toHaveBeenCalledWith(file, { signal, language: 'en', durationMs: 2400 });
});
it('discards a late permission reply and avoids recognition after cancellation', async () => {
  const mic = vi.mocked(recordVoiceTrack);
  const steps = vi.fn();
  mic.mockImplementation(
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(Error('cancelled')));
      }),
  );
  const take = startVoiceTake(
    'en',
    new AbortController().signal,
    { valid: () => true, steps },
    vi.fn(),
  );
  await expect(take.finish()).resolves.toBeUndefined();
  expect(steps).not.toHaveBeenCalled();
});
it('retains no new cues if the timing does not fit the camera take', async () => {
  const mic = vi.mocked(recordVoiceTrack);
  const steps = vi
    .fn()
    .mockResolvedValue([{ startMs: 100, endMs: 2000, text: 'Inspect bracket.' }]);
  mic.mockImplementation(async ({ ready }) => {
    ready(() => {});
    return { file, durationMs: 2500 };
  });
  const take = startVoiceTake(
    'en',
    new AbortController().signal,
    { valid: () => true, steps },
    vi.fn(),
  );
  const result = await take.finish();
  expect(result?.segments(500)).toEqual([]);
});
