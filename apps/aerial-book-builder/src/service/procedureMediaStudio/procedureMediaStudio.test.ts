import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { clipFile } from './clip';
import ProcedureMediaStudio from './index';
import SourcePicker from './SourcePicker';
import NarrationReview from './NarrationReview';

afterEach(() => vi.unstubAllGlobals());

it('offers the local Companion file handoff only for a demonstration and keeps ordinary video separate', () => {
  const open = vi.fn();
  const openCapture = vi.fn();
  const show = (videoOnly: boolean) =>
    renderToStaticMarkup(createElement(SourcePicker, { open, openCapture, videoOnly }));
  expect(show(false)).not.toContain('.pcmrpcap');
  expect(show(true)).toContain('Save for Companion');
  expect(show(true)).toContain('accept=".pcmrpcap"');
  expect(show(true)).toContain('accept="video/webm,video/mp4"');
  expect(openCapture).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it('provides manual playback, discard and clearly separate full-voice and silent edits', () => {
  const attach = vi.fn();
  const html = renderToStaticMarkup(
    createElement(NarrationReview, {
      file: new File([], 'fixture.webm'),
      attach,
      edit: vi.fn(),
      discard: vi.fn(),
    }),
  );
  expect(html).toContain('controls=""');
  expect(html).not.toMatch(/autoplay|muted/i);
  expect(html).toContain('Attach with narration');
  expect(html).toContain('Edit a silent copy');
  expect(html).toContain('Discard recording');
  expect(html).toContain('Trimming or marking the video removes the narration');
  expect(attach).not.toHaveBeenCalled();
});

it('offers one-take narration separately from silent capture without requesting any device', () => {
  const getDisplayMedia = vi.fn();
  const getUserMedia = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia, getUserMedia } });
  vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
  const view = () => renderToStaticMarkup(createElement(SourcePicker, { open: vi.fn() }));
  const html = view();
  expect(html).toContain('Record screen');
  expect(html).toContain('Record camera');
  expect(html).toContain('Narrate my screen');
  expect(html).toContain('microphone for this recording only');
  vi.stubGlobal('MediaRecorder', { isTypeSupported: (type: string) => !type.includes('opus') });
  expect(view()).not.toContain('Narrate my screen');
  expect(view()).toContain('cannot record narration');
  expect(getDisplayMedia).not.toHaveBeenCalled();
  expect(getUserMedia).not.toHaveBeenCalled();
});

it('opens from a non-submit button and stays unavailable without editing access', () => {
  for (const disabled of [false, true]) {
    const html = renderToStaticMarkup(
      createElement(ProcedureMediaStudio, { onAttach: () => {}, disabled }),
    );
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html.includes('disabled=""')).toBe(disabled);
    expect(html).not.toContain('<dialog');
  }
});

it('offers still capture without an encoder and only video capture for a demonstration', () => {
  const getUserMedia = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, getDisplayMedia: vi.fn() } });
  vi.stubGlobal('MediaRecorder', undefined);
  const still = renderToStaticMarkup(
    createElement(SourcePicker, { open: vi.fn(), onPhoto: vi.fn() }),
  );
  expect(still).toContain('Take a photo');
  expect(still).not.toContain('Record camera');
  vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
  const sequence = renderToStaticMarkup(
    createElement(SourcePicker, { open: vi.fn(), videoOnly: true }),
  );
  expect(sequence).toContain('Local demonstration');
  expect(sequence).toContain('Record camera');
  expect(sequence).not.toMatch(/Narrate my screen|Take a photo|Record screen/);
  expect(getUserMedia).not.toHaveBeenCalled();
});

it('localizes silent clip progress once per changed percent and restores the selected frame', async () => {
  const frame = { currentTime: 63, seeking: false } as HTMLVideoElement;
  const video = { width: 640, height: 480, duration: 64, frame };
  const closed = vi.fn();
  const release = vi.fn();
  const ctx = {
    fillRect: vi.fn(),
    translate: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: vi.fn(),
  };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  vi.stubGlobal(
    'VideoFrame',
    class {
      timestamp: number;
      constructor(_canvas: HTMLCanvasElement, init: VideoFrameInit) {
        this.timestamp = init.timestamp ?? 0;
      }
      close = release;
    },
  );
  vi.stubGlobal(
    'VideoEncoder',
    class {
      static async isConfigSupported() {
        return { supported: true };
      }
      emit: EncodedVideoChunkOutputCallback;
      constructor(init: VideoEncoderInit) {
        this.emit = init.output;
      }
      close = closed;
      configure = vi.fn();
      flush = vi.fn();
      encode(source: VideoFrame, options: VideoEncoderEncodeOptions) {
        this.emit({
          timestamp: source.timestamp,
          type: options.keyFrame ? 'key' : 'delta',
          byteLength: 1,
          duration: null,
          copyTo(bytes) {
            if (!(bytes instanceof Uint8Array)) throw new Error('Expected a byte view');
            bytes.fill(42);
          },
        });
      }
    },
  );

  for (const ms of [1, 250, 1000, 9000, 59999]) {
    const updates: string[] = [];
    const translate = vi.fn((_key: string) => 'Preparando clip…');
    const result = await clipFile(
      video,
      [],
      1,
      1 + ms / 1000,
      new AbortController().signal,
      (message) => updates.push(message),
      translate,
    );
    const count = Math.ceil((12 * ms) / 1000);
    const expected =
      ms === 1
        ? [0]
        : ms === 250
          ? [0, 33, 66]
          : ms === 1000
            ? [0, 8, 16, 25, 33, 41, 50, 58, 66, 75, 83, 91]
            : Array.from({ length: 100 }, (_, percent) => percent);
    expect(updates).toEqual(expected.map((percent) => 'Preparando clip… ' + percent + '%'));
    expect(translate.mock.calls).toEqual(updates.map(() => ['Preparing silent clip…']));
    expect(result.type).toBe('video/webm');
    expect(frame.currentTime).toBe(63);
    expect(release).toHaveBeenCalledTimes(count);
    expect(closed).toHaveBeenCalledTimes(1);
    release.mockClear();
    closed.mockClear();
  }
});
