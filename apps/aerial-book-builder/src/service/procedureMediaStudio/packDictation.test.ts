import { afterEach, expect, it, vi } from 'vitest';
import { dictateWithPack } from './packDictation';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  vi.useFakeTimers();
  class Recorder extends EventTarget {
    static isTypeSupported = () => true;
    mimeType = 'audio/webm;codecs=opus';
    state = 'inactive';
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      const block = Object.assign(new Event('dataavailable'), { data: new Blob(['sample']) });
      this.dispatchEvent(block);
      this.dispatchEvent(new Event('stop'));
    }
  }
  const mic = Object.assign(new EventTarget(), {
    kind: 'audio',
    readyState: 'live',
    stop: vi.fn(),
  });
  const stream = { getTracks: () => [mic], getAudioTracks: () => [mic] };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('MediaRecorder', Recorder);
  let finish: () => void = () => {
    throw Error('Not recording');
  };
  const heard = vi.fn(async () => {
    expect(mic.stop).toHaveBeenCalled();
    return [
      { startMs: 0, endMs: 400, text: 'Count 12 washers.' },
      { startMs: 400, endMs: 900, text: 'Check TB-30.' },
    ];
  });
  const controller = new AbortController();
  const ready = vi.fn((stop: () => void) => {
    finish = stop;
  });
  const stopping = vi.fn();
  let allowed = true;
  let online = true;
  const start = () =>
    dictateWithPack({
      language: 'en',
      signal: controller.signal,
      narrate: heard,
      valid: () => {
        if (!online) throw Error('Session closed');
        return allowed;
      },
      ready,
      stopping,
    });
  return {
    start,
    Recorder,
    getUserMedia,
    stream,
    controller,
    ready,
    stopping,
    heard,
    mic,
    stop: () => finish(),
    disconnect: () => {
      online = false;
    },
    revoke: () => {
      allowed = false;
    },
  };
}

it('can take a local MP4 recording when an audio recorder cannot produce WebM', async () => {
  const s = setup();
  s.Recorder.isTypeSupported = vi.fn((type?: string) => type === 'audio/mp4');
  const words = s.start();
  const result = expect(words).resolves.toBe('Count 12 washers. Check TB-30.');
  await vi.advanceTimersByTimeAsync(1400);
  expect(s.ready).toHaveBeenCalledTimes(1);
  s.stop();
  await result;
  expect(s.heard).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'audio/mp4', name: 'dictation.m4a' }),
    expect.objectContaining({ durationMs: 1400 }),
  );
});

it('stays usable and never requests audio if the format check throws', async () => {
  const s = setup();
  s.Recorder.isTypeSupported = () => {
    throw new Error('unsupported');
  };
  await expect(s.start()).rejects.toThrow();
  expect(s.getUserMedia).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('releases the microphone if the permission check stops working', async () => {
  const s = setup();
  const rejected = expect(s.start()).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(1000);
  s.disconnect();
  await vi.advanceTimersByTimeAsync(500);
  await rejected;
  expect(s.mic.stop).toHaveBeenCalledTimes(1);
  expect(s.heard).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('uses audio only, stops immediately and returns words only for review', async () => {
  const s = setup();
  const words = s.start();
  await vi.advanceTimersByTimeAsync(1280);
  expect(s.getUserMedia).toHaveBeenCalledWith({ video: false, audio: true });
  expect(s.ready).toHaveBeenCalledTimes(1);
  expect(s.heard).not.toHaveBeenCalled();
  s.stop();
  expect(await words).toBe('Count 12 washers. Check TB-30.');
  expect(s.stopping).toHaveBeenCalledTimes(1);
  expect(s.heard).toHaveBeenCalledWith(
    expect.any(File),
    expect.objectContaining({ durationMs: 1280, language: 'en' }),
  );
  expect(vi.getTimerCount()).toBe(0);
});
it('stops automatically at 59 seconds and sends only one take', async () => {
  const s = setup();
  const words = s.start();
  await vi.advanceTimersByTimeAsync(59000);
  await words;
  s.stop();
  expect(s.heard).toHaveBeenCalledTimes(1);
  expect(s.stopping).toHaveBeenCalledTimes(1);
  expect(s.heard).toHaveBeenCalledWith(
    expect.any(File),
    expect.objectContaining({ durationMs: 59000 }),
  );
});
it.each(['cancel', 'device loss', 'revoke', 'mute'])('discards the take on %s', async (cause) => {
  const s = setup();
  const rejected = expect(s.start()).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(1000);
  if (cause === 'cancel') s.controller.abort();
  else if (cause === 'revoke') s.revoke();
  else s.mic.dispatchEvent(new Event(cause === 'mute' ? 'mute' : 'ended'));
  await vi.advanceTimersByTimeAsync(1000);
  await rejected;
  expect(s.mic.stop).toHaveBeenCalled();
  expect(s.heard).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it('releases a late permission response and does not start recognition', async () => {
  const s = setup();
  let permit!: (stream: typeof s.stream) => void;
  s.getUserMedia.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        permit = resolve;
      }),
  );
  const rejected = expect(s.start()).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(1);
  s.controller.abort();
  await rejected;
  permit(s.stream);
  await vi.advanceTimersByTimeAsync(1);
  expect(s.ready).not.toHaveBeenCalled();
  expect(s.mic.stop).toHaveBeenCalled();
  expect(s.heard).not.toHaveBeenCalled();
});
it('does not request audio after revocation, and a refusal allows another attempt', async () => {
  const s = setup();
  s.getUserMedia.mockRejectedValueOnce(new Error('No hardware'));
  await expect(s.start()).rejects.toThrow();
  const words = s.start();
  await vi.advanceTimersByTimeAsync(2000);
  s.stop();
  await words;
  s.revoke();
  await expect(s.start()).rejects.toThrow();
  expect(s.getUserMedia).toHaveBeenCalledTimes(2);
  expect(s.heard).toHaveBeenCalledTimes(1);
});
