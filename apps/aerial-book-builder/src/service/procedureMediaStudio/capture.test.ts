import { afterEach, expect, it, vi } from 'vitest';
import { photograph, record, type Capture, type Shutter } from './capture';

// No real browser devices, media samples, playback or codecs are used.
class Track extends EventTarget {
  readyState = 'live';
  muted = false;
  enabled = true;
  kind: 'audio' | 'video';
  constructor(kind: 'audio' | 'video') {
    super();
    this.kind = kind;
  }
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}

class Stream {
  tracks: Track[];
  constructor(tracks: Track[]) {
    this.tracks = tracks;
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

function fixture() {
  const screen = new Track('video');
  const voice = new Track('audio');
  const getDisplayMedia = vi.fn(
    async (_options: DisplayMediaStreamOptions) => new Stream([screen]),
  );
  const getUserMedia = vi.fn(async (_options: MediaStreamConstraints) => new Stream([voice]));
  const inputs: Stream[] = [];
  class Recorder {
    static isTypeSupported = () => true;
    state = 'inactive';
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    constructor(stream: Stream) {
      inputs.push(stream);
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['opaque fixture']) });
        this.onstop?.();
      });
    }
  }
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia, getUserMedia } });
  vi.stubGlobal('MediaStream', Stream);
  vi.stubGlobal('MediaRecorder', Recorder);
  const controller = new AbortController();
  const started = vi.fn<(capture: Capture) => void>();
  return { screen, voice, getDisplayMedia, getUserMedia, inputs, started, controller };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('uses a preview without microphone or recording, flattens just the chosen frame and releases immediately', async () => {
  const { screen, getUserMedia, getDisplayMedia, inputs, controller } = fixture();
  const stream = new Stream([screen]);
  getUserMedia.mockResolvedValue(stream);
  const drawImage = vi.fn();
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage }) };
  const ready = vi.fn<(shutter: Shutter) => void>();
  vi.stubGlobal('document', { createElement: () => canvas });
  const photo = photograph(controller.signal, ready);
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
  expect(getUserMedia).toHaveBeenCalledWith(
    expect.objectContaining({
      audio: false,
      video: expect.objectContaining({ facingMode: { ideal: 'environment' } }),
    }),
  );
  expect(getDisplayMedia).not.toHaveBeenCalled();
  expect(screen.stop).not.toHaveBeenCalled();
  const preview = {
    srcObject: stream,
    readyState: 2,
    videoWidth: 2160,
    videoHeight: 3840,
  } as unknown as HTMLVideoElement;
  const { shoot } = ready.mock.calls[0][0];
  shoot(preview);
  shoot(preview);
  await expect(photo).resolves.toEqual({ frame: canvas, width: 900, height: 1600 });
  expect(drawImage).toHaveBeenCalledExactlyOnceWith(preview, 0, 0, 900, 1600);
  expect(screen.stop).toHaveBeenCalledOnce();
  expect(inputs).toHaveLength(0);
});

it('closes the camera on timeout, invalid frame, disconnect, or exit while waiting for permission', async () => {
  vi.useFakeTimers();
  for (const why of ['late', 'timeout', 'ended', 'invalid', 'denied', 'audio']) {
    const { screen, voice, controller, getUserMedia } = fixture();
    const stream = new Stream(why === 'audio' ? [screen, voice] : [screen]);
    getUserMedia.mockResolvedValue(stream);
    if (why === 'denied')
      getUserMedia.mockRejectedValue(new DOMException('private device', 'NotAllowedError'));
    const ready = vi.fn<(shutter: Shutter) => void>();
    const result = expect(photograph(controller.signal, ready)).rejects.toThrow(/camera/i);
    if (why === 'late') controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    if (why === 'timeout') await vi.advanceTimersByTimeAsync(120_000);
    if (why === 'ended') screen.dispatchEvent(new Event('ended'));
    if (why === 'invalid') ready.mock.calls[0][0].shoot({ readyState: 0 } as HTMLVideoElement);
    if (why === 'audio' || why === 'late' || why === 'denied') expect(ready).not.toHaveBeenCalled();
    if (why === 'audio') expect(voice.stop).toHaveBeenCalledOnce();
    await result;
    if (why !== 'denied') expect(screen.stop).toHaveBeenCalledOnce();
  }
});

it('records a silent rear-facing camera take for a step or a new sequence and stops at 59 seconds', async () => {
  vi.useFakeTimers();
  const { screen, getUserMedia, getDisplayMedia, started, controller } = fixture();
  getUserMedia.mockResolvedValue(new Stream([screen]));
  const result = record('camera', controller.signal, started);
  await vi.advanceTimersByTimeAsync(0);
  expect(getUserMedia).toHaveBeenCalledWith(
    expect.objectContaining({
      audio: false,
      video: expect.objectContaining({ facingMode: { ideal: 'environment' } }),
    }),
  );
  expect(getDisplayMedia).not.toHaveBeenCalled();
  expect(started.mock.calls[0][0].camera?.getTracks()).toEqual([screen]);
  await vi.advanceTimersByTimeAsync(59_000);
  await expect(result).resolves.toMatchObject({ type: 'video/webm' });
  expect(screen.stop).toHaveBeenCalledOnce();
});

function phone() {
  const state = fixture();
  const stream = new Stream([state.screen]);
  state.getUserMedia.mockResolvedValue(stream);
  const tick = vi.fn();
  const preview = vi.fn<(camera: MediaStream, ready: () => void) => void>();
  const result = record('camera', state.controller.signal, state.started, undefined, true, {
    preview,
    tick,
  });
  return { ...state, tick, preview, stream, result };
}

it('waits for a live preview, counts once, then allows 59 seconds of silent recording', async () => {
  vi.useFakeTimers();
  const { stream, screen, tick, preview, inputs, result, started, getUserMedia } = phone();
  await vi.advanceTimersByTimeAsync(1000);
  expect(inputs).toHaveLength(0);
  expect(tick).not.toHaveBeenCalled();
  expect(getUserMedia).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ audio: false }));
  const [camera, ready] = preview.mock.calls[0];
  expect(camera).toBe(stream);
  ready();
  ready();
  await vi.advanceTimersByTimeAsync(2999);
  expect(tick.mock.calls).toEqual([
    [stream, 3],
    [stream, 2],
    [stream, 1],
  ]);
  expect(inputs).toHaveLength(0);
  expect(started).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(inputs).toEqual([stream]);
  expect(started).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(58999);
  expect(screen.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toMatchObject({ type: 'video/webm' });
  expect(screen.stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels the phone preview, each countdown stage and a live take without keeping a clip', async () => {
  vi.useFakeTimers();
  for (const phase of [
    'preview',
    'three',
    'two',
    'one',
    'timeout',
    'muted',
    'ended',
    'recording',
  ]) {
    const { preview, tick, result, inputs, started, controller, screen } = phone();
    const rejected = expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    const ready = preview.mock.calls[0][1];
    if (phase !== 'preview' && phase !== 'timeout') ready();
    if (phase === 'timeout') await vi.advanceTimersByTimeAsync(120000);
    if (phase === 'two') await vi.advanceTimersByTimeAsync(1000);
    if (phase === 'one') await vi.advanceTimersByTimeAsync(2999);
    if (phase === 'recording') await vi.advanceTimersByTimeAsync(3000);
    if (phase === 'muted' || phase === 'ended')
      screen.dispatchEvent(new Event(phase === 'ended' ? 'ended' : 'mute'));
    else controller.abort();
    await rejected;
    ready();
    const ticks = tick.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(tick).toHaveBeenCalledTimes(ticks);
    expect(inputs.length).toBe(phase === 'recording' ? 1 : 0);
    expect(started).toHaveBeenCalledTimes(inputs.length);
    expect(screen.stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  }
});

it('discards a camera take after losing the picture or after a stale device prompt', async () => {
  vi.useFakeTimers();
  for (const reason of ['muted', 'timeout']) {
    const { screen, getUserMedia, started, controller } = fixture();
    let permit!: (stream: Stream) => void;
    getUserMedia.mockReturnValue(
      new Promise((resolve) => {
        permit = resolve;
      }),
    );
    const result = expect(record('camera', controller.signal, started)).rejects.toThrow();
    if (reason === 'timeout') await vi.advanceTimersByTimeAsync(120_000);
    permit(new Stream([screen]));
    await vi.advanceTimersByTimeAsync(0);
    if (reason === 'muted') {
      screen.muted = true;
      screen.dispatchEvent(new Event('mute'));
    } else expect(started).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    await result;
    expect(screen.stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  }
});

it('requests just the screen by default and adds only the microphone on a separate narrated take', async () => {
  const first = fixture();
  expect(first.getDisplayMedia).not.toHaveBeenCalled();
  expect(first.getUserMedia).not.toHaveBeenCalled();
  const silent = record('screen', first.controller.signal, first.started);
  await vi.waitFor(() => expect(first.started).toHaveBeenCalledOnce());
  expect(first.getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
  expect(first.getUserMedia).not.toHaveBeenCalled();
  expect(first.inputs[0].tracks).toEqual([first.screen]);
  first.started.mock.calls[0][0].stop();
  await silent;
  expect(first.screen.stop).toHaveBeenCalledOnce();

  const second = fixture();
  const result = record('narrated', second.controller.signal, second.started);
  await vi.waitFor(() => expect(second.started).toHaveBeenCalledOnce());
  expect(second.getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
  expect(second.getUserMedia).toHaveBeenCalledWith({ video: false, audio: true });
  expect(second.inputs[0].tracks).toEqual([second.screen, second.voice]);
  second.started.mock.calls[0][0].stop();
  expect(second.screen.stop).toHaveBeenCalledOnce();
  expect(second.voice.stop).toHaveBeenCalledOnce();
  await expect(result).resolves.toMatchObject({ type: 'video/webm' });
});

it('rejects system audio and never asks for a microphone if the display is invalid', async () => {
  const { screen, voice, getDisplayMedia, getUserMedia, started, controller } = fixture();
  getDisplayMedia.mockResolvedValue(new Stream([screen, voice]));
  await expect(record('narrated', controller.signal, started)).rejects.toThrow();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
  expect(screen.stop).toHaveBeenCalledOnce();
  expect(voice.stop).toHaveBeenCalledOnce();
});

it('discards display capture on microphone refusal, missing audio or an extra device', async () => {
  for (const why of ['refused', 'missing', 'extra', 'muted']) {
    const { screen, voice, getUserMedia, inputs, started, controller } = fixture();
    if (why === 'refused')
      getUserMedia.mockRejectedValue(new DOMException('secret', 'NotAllowedError'));
    if (why === 'missing') getUserMedia.mockResolvedValue(new Stream([]));
    if (why === 'extra') getUserMedia.mockResolvedValue(new Stream([voice, new Track('video')]));
    if (why === 'muted') voice.muted = true;
    await expect(record('narrated', controller.signal, started)).rejects.toThrow(
      /Microphone unavailable.*Nothing was kept/,
    );
    expect(screen.stop).toHaveBeenCalledOnce();
    expect(started).not.toHaveBeenCalled();
    expect(inputs).toHaveLength(0);
  }
});

it('releases the display immediately on cancel and releases a late microphone without recording', async () => {
  const { screen, voice, getUserMedia, inputs, started, controller } = fixture();
  let allow!: (stream: Stream) => void;
  getUserMedia.mockReturnValue(
    new Promise((resolve) => {
      allow = resolve;
    }),
  );
  const result = record('narrated', controller.signal, started);
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  controller.abort();
  expect(screen.stop).toHaveBeenCalledOnce();
  await expect(result).rejects.toThrow();
  allow(new Stream([voice]));
  await vi.waitFor(() => expect(voice.stop).toHaveBeenCalledOnce());
  expect(started).not.toHaveBeenCalled();
  expect(inputs).toHaveLength(0);
});

it('does not keep a partly silent take after microphone loss or revoked editing access', async () => {
  for (const why of ['mute', 'ended', 'revoked']) {
    const { screen, voice, started, controller } = fixture();
    const result = record('narrated', controller.signal, started);
    await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
    if (why === 'revoked') controller.abort();
    else voice.dispatchEvent(new Event(why));
    await expect(result).rejects.toThrow(
      why === 'revoked' ? /did not finish/ : /Microphone unavailable/,
    );
    expect(screen.stop).toHaveBeenCalledOnce();
    expect(voice.stop).toHaveBeenCalledOnce();
  }
});

it('ends both tracks when screen sharing stops or the 59-second limit is reached', async () => {
  vi.useFakeTimers();
  for (const externalStop of [true, false]) {
    const { screen, voice, started, controller } = fixture();
    const result = record('narrated', controller.signal, started);
    await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
    if (externalStop) screen.dispatchEvent(new Event('ended'));
    else await vi.advanceTimersByTimeAsync(59_000);
    await expect(result).resolves.toMatchObject({ type: 'video/webm' });
    expect(screen.stop).toHaveBeenCalledOnce();
    expect(voice.stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  }
});
