import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { Recorder, type View } from '../../../../companion-capture/session.mjs';

class Track extends EventTarget {
  readyState = 'live';
  enabled = true;
  muted = false;
  kind = 'video';
  surface = 'browser';
  getSettings = () => ({ displaySurface: this.surface });
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}

function practice() {
  vi.useFakeTimers();
  const track = new Track();
  const tracks = [track];
  const stream = Object.assign(new EventTarget(), {
    getTracks: () => tracks,
    getVideoTracks: () => [track],
  });
  const getDisplayMedia = vi.fn(async (_options: object) => stream);
  const start = vi.fn();
  const stop = vi.fn();
  const views: View[] = [];
  class Encoder {
    static active: Encoder;
    static isTypeSupported = () => true;
    state = 'inactive';
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() {
      start();
      this.state = 'recording';
      Encoder.active = this;
    }
    stop() {
      if (this.state === 'inactive') throw new DOMException('Stopped', 'InvalidStateError');
      stop();
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['video']) });
        this.onstop?.();
      });
    }
  }
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const win = new EventTarget();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
  vi.stubGlobal('MediaRecorder', Encoder);
  const session = new Recorder((view: View) => views.push(view));
  return {
    session,
    start,
    stop,
    views,
    stream,
    track,
    tracks,
    getDisplayMedia,
    doc,
    win,
    encoder: () => Encoder.active,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('guided preview uses only its bound source and cancels a late microphone request', async () => {
  const { session, views, start, getDisplayMedia, track, stream } = practice();
  const mic = new Track();
  mic.kind = 'audio';
  const voice = { getAudioTracks: () => [mic], getTracks: () => [mic] } as unknown as MediaStream;
  const request = vi.fn(async () => voice);
  await session.choose(async () => stream as unknown as MediaStream);
  expect(getDisplayMedia).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  const asking = session.narrate(request);
  expect(views.at(-1)?.phase).toBe('microphone');
  session.discard();
  await asking;
  expect(mic.stop).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
  expect(views.at(-1)?.phase).toBe('idle');
});

it('guided narration needs explicit consent and discards on audio interruption', async () => {
  const { session, views, stream, start, track } = practice();
  const mic = new Track();
  mic.kind = 'audio';
  class Combined extends EventTarget {
    tracks: Track[];
    constructor(tracks: Track[]) {
      super();
      this.tracks = tracks;
    }
    getVideoTracks = () => this.tracks.filter((item) => item.kind === 'video');
    getTracks = () => this.tracks;
  }
  vi.stubGlobal('MediaStream', Combined);
  const voice = { getAudioTracks: () => [mic], getTracks: () => [mic] } as unknown as MediaStream;
  await session.choose(async () => stream as unknown as MediaStream);
  await session.narrate(async () => voice);
  expect(start).toHaveBeenCalledOnce();
  expect(views.at(-1)?.phase).toBe('recording');
  mic.dispatchEvent(new Event('mute'));
  expect(views.at(-1)?.phase).toBe('idle');
  expect(track.stop).toHaveBeenCalledOnce();
  expect(mic.stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('has no site, content script, remote code or offscreen permissions', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../../../../companion-capture/manifest.json', import.meta.url), 'utf8'),
  );
  expect(manifest.manifest_version).toBe(3);
  for (const field of [
    'permissions',
    'host_permissions',
    'optional_permissions',
    'content_scripts',
    'externally_connectable',
  ])
    expect(manifest[field]).toBeUndefined();
  expect(manifest.content_security_policy.extension_pages).toContain("connect-src 'none'");
  const worker = readFileSync(
    new URL('../../../../companion-capture/launch.js', import.meta.url),
    'utf8',
  );
  expect(worker).toContain('chrome.action.onClicked');
  expect(worker).not.toMatch(/getDisplayMedia|MediaRecorder|captureStream|fetch\(/);
});

it('requires a chooser and a second Start action, records only the selected tab and releases on Stop', async () => {
  const { session, start, stop, views, getDisplayMedia, track } = practice();
  expect(getDisplayMedia).not.toHaveBeenCalled();
  session.start();
  expect(start).not.toHaveBeenCalled();
  await session.choose();
  expect(getDisplayMedia).toHaveBeenCalledWith(
    expect.objectContaining({
      audio: false,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'exclude',
      monitorTypeSurfaces: 'exclude',
    }),
  );
  expect(views.at(-1)?.phase).toBe('ready');
  expect(start).not.toHaveBeenCalled();
  session.start();
  session.start();
  expect(start).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2000);
  session.mark();
  await vi.advanceTimersByTimeAsync(1500);
  session.stop();
  session.stop();
  expect(track.stop).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(0);
  const result = views.at(-1)!;
  expect(result.phase).toBe('review');
  expect(result.starts).toEqual([0, 2000]);
  expect(result.video?.type).toBe('video/webm');
  expect(stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('never lets a late permission result revive a cancelled or hidden recorder', async () => {
  for (const reason of ['discard', 'hidden', 'timeout']) {
    const { session, getDisplayMedia, start, stream, track, views, doc } = practice();
    let allow!: (value: typeof stream) => void;
    getDisplayMedia.mockReturnValue(
      new Promise((resolve) => {
        allow = resolve;
      }),
    );
    const waiting = session.choose();
    if (reason === 'hidden') {
      doc.hidden = true;
      doc.dispatchEvent(new Event('visibilitychange'));
    } else if (reason === 'timeout') await vi.advanceTimersByTimeAsync(120000);
    else session.discard();
    allow(stream);
    await waiting;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    expect(views.at(-1)?.phase).toBe('idle');
  }
});

it('permits a whole screen only on a separate choice and checks the actual surface', async () => {
  const { session, track, start, views, getDisplayMedia } = practice();
  track.surface = 'monitor';
  await session.choose(undefined, 'monitor');
  expect(getDisplayMedia).toHaveBeenCalledWith(
    expect.objectContaining({
      video: expect.objectContaining({ displaySurface: 'monitor' }),
      monitorTypeSurfaces: 'include',
      systemAudio: 'exclude',
      audio: false,
      surfaceSwitching: 'exclude',
    }),
  );
  expect(views.at(-1)?.phase).toBe('ready');
  expect(start).not.toHaveBeenCalled();
  session.discard();
  expect(track.stop).toHaveBeenCalledOnce();
  for (const surface of ['window', 'browser', '']) {
    const next = practice();
    next.track.surface = surface;
    await next.session.choose(undefined, 'monitor');
    expect(next.track.readyState).toBe('ended');
    expect(next.views.at(-1)?.phase).toBe('idle');
    expect(next.start).not.toHaveBeenCalled();
  }
});

it('keeps a bound tab separate from any request for a monitor', async () => {
  const { session, track, stream, views, getDisplayMedia } = practice();
  track.surface = 'monitor';
  await session.choose(async () => stream as unknown as MediaStream, 'monitor');
  expect(getDisplayMedia).not.toHaveBeenCalled();
  expect(track.readyState).toBe('ended');
  expect(views.at(-1)?.phase).toBe('idle');
});

it('rejects unrequested whole monitors, unexpected audio and denied requests', async () => {
  for (const why of ['monitor', 'audio', 'refused']) {
    const { track, tracks, session, views, getDisplayMedia } = practice();
    if (why === 'monitor') track.surface = 'monitor';
    if (why === 'audio') tracks.push(Object.assign(new Track(), { kind: 'audio' }));
    if (why === 'refused')
      getDisplayMedia.mockRejectedValue(new DOMException('private tab name', 'NotAllowedError'));
    await session.choose();
    expect(views.at(-1)?.phase).toBe('idle');
    expect(views.at(-1)?.message).not.toContain('private tab name');
    if (why !== 'refused') expect(tracks.every((t) => t.readyState === 'ended')).toBe(true);
  }
});

it('discards all pending data on Cancel, a hidden window, lost picture or page exit', async () => {
  for (const reason of ['cancel', 'finishing', 'hidden', 'mute', 'exit']) {
    const { session, views, track, doc, win } = practice();
    await session.choose();
    session.start();
    await vi.advanceTimersByTimeAsync(1200);
    if (reason === 'finishing') session.stop();
    if (reason === 'hidden') {
      doc.hidden = true;
      doc.dispatchEvent(new Event('visibilitychange'));
    } else if (reason === 'mute') track.dispatchEvent(new Event('mute'));
    else if (reason === 'exit') win.dispatchEvent(new Event('pagehide'));
    else session.discard();
    await vi.advanceTimersByTimeAsync(10000);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(views.at(-1)?.phase).toBe('idle');
    expect(views.some((v) => v.video)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  }
});

it('ends at browser stop or the time limit, and never exceeds 40 step starts', async () => {
  for (const end of ['browser', 'deadline']) {
    const { session, track, views } = practice();
    await session.choose();
    session.start();
    for (let i = 0; i < 42; i++) {
      await vi.advanceTimersByTimeAsync(750);
      session.mark();
    }
    if (end === 'browser') track.dispatchEvent(new Event('ended'));
    await vi.advanceTimersByTimeAsync(1_200_000);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(views.at(-1)?.phase).toBe('review');
    expect(views.at(-1)?.starts).toHaveLength(40);
  }
});

it('uses the last browser data if sharing ends just after the encoder went inactive', async () => {
  const { session, encoder, track, views } = practice();
  await session.choose();
  session.start();
  encoder().stop();
  track.dispatchEvent(new Event('ended'));
  await vi.advanceTimersByTimeAsync(0);
  expect(views.at(-1)?.phase).toBe('review');
});

it('ends an unused preview and discards unexpected track changes and oversized takes', async () => {
  for (const reason of ['timeout', 'track', 'size']) {
    const { session, encoder, stream, tracks, views } = practice();
    await session.choose();
    if (reason === 'timeout') await vi.advanceTimersByTimeAsync(120000);
    else {
      session.start();
      if (reason === 'track') {
        tracks.push(Object.assign(new Track(), { kind: 'audio' }));
        stream.dispatchEvent(new Event('addtrack'));
      } else encoder().ondataavailable?.({ data: { size: 193 * 1024 * 1024 } as Blob });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(tracks.every((track) => track.readyState === 'ended')).toBe(true);
    expect(views.at(-1)?.phase).toBe('idle');
    expect(views.some((view) => view.video)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  }
});
