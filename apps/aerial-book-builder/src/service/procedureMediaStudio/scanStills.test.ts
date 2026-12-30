import { afterEach, expect, it, vi } from 'vitest';
import { uiText } from '../interfaceLanguage';
import { scanStills } from './scanStills';
import type { Video } from './video';

// Structural fakes only. No video, audio or playback devices.
function fixture(url = 'blob:local') {
  const source = { currentTime: 1.1, videoWidth: 320, videoHeight: 180, getAttribute: () => url };
  const video: Video = {
    frame: source as unknown as HTMLVideoElement,
    width: 320,
    height: 180,
    duration: 2,
  };
  const reader = Object.assign(new EventTarget(), {
    currentTime: 0,
    muted: false,
    seeking: false,
    readyState: 2,
    play: vi.fn(),
    pause: vi.fn(),
    load: vi.fn(),
    removeAttribute: vi.fn(),
  });
  const context = {
    drawImage: vi.fn(),
    getImageData: () => ({
      data: new Uint8ClampedArray([reader.currentTime < 1 ? 0 : 230, 0, 0, 255]),
    }),
  };
  const createElement = vi.fn((tag: string) => {
    if (tag === 'video') {
      queueMicrotask(() => reader.dispatchEvent(new Event('loadeddata')));
      return reader;
    }
    return { getContext: () => context, toDataURL: () => 'data:image/jpeg;base64,fixture' };
  });
  vi.stubGlobal('document', { createElement });
  vi.stubGlobal('window', globalThis);
  return { reader, source, video, createElement, controller: new AbortController(), context };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('uses a muted private reader, returns only small previews and leaves the original in place', async () => {
  const { video, source, controller, reader, context } = fixture();
  const report = vi.fn();
  const result = await scanStills(video, controller.signal, report, uiText('es'));
  expect(report).toHaveBeenCalledWith(expect.stringMatching(/^Comprobando imagen 1 de /));
  expect(result.map((s) => s.at)).toEqual([300, 1300]);
  expect(result[0].preview).toMatch(/^data:image\/jpeg/);
  expect(source.currentTime).toBe(1.1);
  expect(reader.muted).toBe(true);
  expect(reader.play).not.toHaveBeenCalled();
  expect(context.drawImage).toHaveBeenCalledTimes(12);
  expect(context.drawImage).toHaveBeenCalledWith(reader, 0, 0, 160, 90);
  expect(reader.removeAttribute).toHaveBeenCalledWith('src');
  expect(reader.load).toHaveBeenCalled();
});

it('refuses non-local sources and large pictures before starting a second decoder', async () => {
  for (const url of ['https://invalid.example/demo.mp4', 'blob:big']) {
    const { video, source, createElement, controller } = fixture(url);
    if (url === 'blob:big') source.videoWidth = source.videoHeight = 8192;
    await expect(scanStills(video, controller.signal, vi.fn())).rejects.toThrow();
    expect(createElement).not.toHaveBeenCalled();
  }
});

it('abandons a stuck seek within two seconds and frees the private reader', async () => {
  vi.useFakeTimers();
  const { reader, video, controller } = fixture();
  reader.seeking = true;
  const result = scanStills(video, controller.signal, vi.fn());
  const failed = expect(result).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(2001);
  expect(reader.removeAttribute).toHaveBeenCalledWith('src');
  await failed;
  expect(vi.getTimerCount()).toBe(0);
});

it('stops a long scan even when each individual seek succeeds', async () => {
  vi.useFakeTimers();
  const { video, reader, controller } = fixture();
  video.duration = 300;
  reader.seeking = true;
  const timer = setInterval(() => reader.dispatchEvent(new Event('seeked')), 500);
  const result = scanStills(video, controller.signal, vi.fn());
  const failed = expect(result).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(20_001);
  clearInterval(timer);
  expect(reader.removeAttribute).toHaveBeenCalledWith('src');
  await failed;
  expect(vi.getTimerCount()).toBe(0);
});

it('stops instantly on cancellation, discards late frames and releases listeners and timers', async () => {
  vi.useFakeTimers();
  const { video, reader, controller, context } = fixture();
  reader.seeking = true;
  const result = scanStills(video, controller.signal, vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  controller.abort();
  reader.dispatchEvent(new Event('seeked'));
  await expect(result).rejects.toThrow();
  expect(context.drawImage).not.toHaveBeenCalled();
  expect(reader.removeAttribute).toHaveBeenCalledWith('src');
  expect(vi.getTimerCount()).toBe(0);
});
