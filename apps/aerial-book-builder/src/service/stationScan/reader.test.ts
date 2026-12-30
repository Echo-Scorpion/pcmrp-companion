import { afterEach, expect, it, vi } from 'vitest';
import { leanGuideHandler } from '../../../tests/e2e/leanGuideFixture';
import { readPhoto, readPixels } from './reader';
import { readCamera } from './camera';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function sample() {
  const { data } = leanGuideHandler()(
    '/lean/procedure',
    JSON.stringify({ expected_context: {}, procedure_id: 'INS-10' }),
  );
  const { grid } = data as { grid: string[] };
  const width = (grid.length + 8) * 6;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < width; ++y) {
    for (let x = 0; x < width; ++x) {
      if (grid[Math.floor(y / 6) - 4]?.[Math.floor(x / 6) - 4] === '1') {
        const at = 4 * (y * width + x);
        pixels.fill(0, at, at + 3);
      }
    }
  }
  return { data: pixels, width, height: width };
}

it('reads the procedure fixture printed with the ReportLab grid and four-module white margin offline', async () => {
  const pixels = sample();
  await expect(readPixels(pixels)).resolves.toBe('SOP/INS-10');
  pixels.data.fill(255);
  await expect(readPixels(pixels)).resolves.toBeNull();
});

function picture() {
  const frame = sample();
  const close = vi.fn();
  const bitmap = { width: 3840, height: 2160, close };
  const ctx = { fillRect: vi.fn(), drawImage: vi.fn(), getImageData: () => frame };
  const canvas = { getContext: () => ctx };
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement: () => canvas }));
  const create = vi.fn().mockResolvedValue(bitmap);
  vi.stubGlobal('createImageBitmap', create);
  return { create, close, ctx, bitmap };
}

const photo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])], 'label.png', {
  type: 'image/png',
});

it('scales a large photo for reading, discards the bitmap, and releases it after errors', async () => {
  const { ctx, close } = picture();
  const { signal } = new AbortController();
  await expect(readPhoto(photo, signal)).resolves.toBe('SOP/INS-10');
  expect(ctx.drawImage.mock.calls[0][3]).toBeLessThanOrEqual(1600);
  expect(close).toHaveBeenCalledOnce();
  ctx.drawImage.mockImplementation(() => {
    throw new Error('Bad pixels');
  });
  await expect(readPhoto(photo, signal)).rejects.toThrow();
  expect(close).toHaveBeenCalledTimes(2);
});

it('refuses an oversized image, SVG or a mislabeled file before it reaches the decoder', async () => {
  const { create } = picture();
  const { signal } = new AbortController();
  for (const file of [
    new File(['<svg/>'], 'label.svg', { type: 'image/svg+xml' }),
    new File(['<svg/>'], 'label.png', { type: 'image/png' }),
    new File([new Uint8Array(10_000_001)], 'too-large.jpg', { type: 'image/jpeg' }),
  ])
    await expect(readPhoto(file, signal)).rejects.toThrow(/PNG|JPEG/);
  expect(create).not.toHaveBeenCalled();
});

function camera() {
  const { ctx } = picture();
  const tracks = [0, 1].map(() => Object.assign(new EventTarget(), { stop: vi.fn() }));
  const stream = {
    getTracks: () => tracks,
    getVideoTracks: () => tracks,
    getAudioTracks: () => [],
  } as unknown as MediaStream;
  const getUserMedia = vi.fn<() => Promise<MediaStream>>().mockResolvedValue(stream);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('window', new EventTarget());
  const play = vi.fn().mockResolvedValue(undefined);
  const video = Object.assign(new EventTarget(), {
    videoWidth: 1280,
    videoHeight: 720,
    readyState: 3,
    srcObject: null,
    play,
  }) as unknown as HTMLVideoElement;
  const control = new AbortController();
  return { control, getUserMedia, stream, video, tracks, play, ctx };
}

it('uses video only, reads one synthetic station code and stops every track before returning it', async () => {
  const { control, getUserMedia, video, tracks } = camera();
  await expect(readCamera(video, control.signal)).resolves.toBe('SOP/INS-10');
  expect(getUserMedia).toHaveBeenCalledWith(
    expect.objectContaining({ audio: false, video: expect.anything() }),
  );
  expect(video.srcObject).toBeNull();
  for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
});

it('shows a local alternative on permission refusal without retrying or exposing device details', async () => {
  const { control, getUserMedia, video, play } = camera();
  getUserMedia.mockRejectedValue(new DOMException('Private camera name', 'NotAllowedError'));
  await expect(readCamera(video, control.signal)).rejects.toThrow(/access.*photo/i);
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(play).not.toHaveBeenCalled();
});

it('cancels during permission approval and stops a late stream without attaching a preview', async () => {
  const { control, getUserMedia, video, stream, tracks, play } = camera();
  let permit!: (value: MediaStream) => void;
  getUserMedia.mockReturnValue(
    new Promise<MediaStream>((resolve) => {
      permit = resolve;
    }),
  );
  const scan = readCamera(video, control.signal);
  control.abort();
  await expect(scan).rejects.toMatchObject({ name: 'AbortError' });
  permit(stream);
  await Promise.resolve();
  expect(video.srcObject).toBeNull();
  expect(play).not.toHaveBeenCalled();
  for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
});

it.each(['blur', 'pagehide'])(
  'discards permission granted after %s before starting the preview',
  async (event) => {
    const { control, video, tracks, play } = camera();
    const scan = readCamera(video, control.signal).catch((error) => error);
    window.dispatchEvent(new Event(event));
    await Promise.resolve();
    expect(play).not.toHaveBeenCalled();
    for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
    expect(await scan).toBeInstanceOf(Error);
  },
);

it('stops an unexpected audio track before showing anything', async () => {
  const { control, stream, video, tracks, play } = camera();
  stream.getAudioTracks = () => [stream.getTracks()[1]];
  await expect(readCamera(video, control.signal)).rejects.toThrow(/photo/i);
  expect(play).not.toHaveBeenCalled();
  for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
});

it('offers typing or a photo when the runtime has no media interface', async () => {
  const { control, video, getUserMedia } = camera();
  vi.stubGlobal('navigator', {});
  await expect(readCamera(video, control.signal)).rejects.toThrow(/photo or type/i);
  expect(getUserMedia).not.toHaveBeenCalled();
});

it.each(['hidden', 'pagehide', 'blur', 'ended', 'error', 'timeout', 'cancel'])(
  'stops a camera even while the preview is starting on %s',
  async (event) => {
    vi.useFakeTimers();
    const { control, video, tracks, play } = camera();
    play.mockReturnValue(new Promise(() => {}));
    const scan = readCamera(video, control.signal).catch((error) => error);
    await vi.advanceTimersByTimeAsync(1);
    expect(video.srcObject).not.toBeNull();
    switch (event) {
      case 'hidden':
        Object.assign(document, { hidden: true });
        document.dispatchEvent(new Event('visibilitychange'));
        break;
      case 'ended':
        tracks[0].dispatchEvent(new Event('ended'));
        break;
      case 'error':
        video.dispatchEvent(new Event('error'));
        break;
      case 'timeout':
        await vi.advanceTimersByTimeAsync(30_000);
        break;
      case 'cancel':
        control.abort();
        break;
      default:
        window.dispatchEvent(new Event(event));
    }
    expect(video.srcObject).toBeNull();
    for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
    expect(await scan).toBeInstanceOf(Error);
  },
);

it('waits for a readable frame without restarting the stream, then stops once', async () => {
  const { control, video, tracks, getUserMedia, ctx } = camera();
  const blank = sample();
  blank.data.fill(255);
  ctx.getImageData = vi.fn(ctx.getImageData).mockReturnValueOnce(blank);
  const result = await readCamera(video, control.signal);
  expect(result).toBe('SOP/INS-10');
  expect(getUserMedia).toHaveBeenCalledOnce();
  for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
});
