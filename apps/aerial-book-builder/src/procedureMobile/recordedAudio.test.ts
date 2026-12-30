import { afterEach, expect, it, vi } from 'vitest';
import { recordingCanSuggest, spokenRecording } from './recordedAudio';

const file = () => new File(['private recording'], 'example.webm', { type: 'video/webm' });
const first = { startMs: 120, endMs: 1234, text: 'Keep TB-30 in place.' };
const second = { startMs: 1240, endMs: 2500, text: 'Measure 0.095 inches.' };
const result = JSON.stringify({ segments: [first, second] });
function fakeAudio(reply: string = result) {
  const mic = vi.fn();
  vi.stubGlobal('SpeechRecognition', mic);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: mic } });
  const api = { availability: vi.fn().mockResolvedValue('available'), create: vi.fn() };
  const audio = {
    numberOfChannels: 1,
    sampleRate: 16000,
    length: 40000,
    duration: 2.5,
    getChannelData: vi.fn().mockReturnValue(new Float32Array(40000).fill(0.05)),
  };
  const decode = vi.fn().mockResolvedValue(audio);
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      decodeAudioData = decode;
    },
  );
  const session = { destroy: vi.fn(), prompt: vi.fn().mockResolvedValue(reply) };
  api.create.mockResolvedValue(session);
  vi.stubGlobal('LanguageModel', api);
  return { api, audio, session, mic, decode };
}
afterEach(() => vi.unstubAllGlobals());

it('accepts a verified local English worker while a browser writing model is unavailable', async () => {
  const { api, mic } = fakeAudio();
  api.availability.mockResolvedValue('unavailable');
  const source = file();
  const signal = new AbortController().signal;
  const steps = vi.fn().mockResolvedValue([first, second]);
  const voice = { valid: () => true, steps };
  await expect(spokenRecording(source, 'en-US', 2500, 2, signal, voice)).resolves.toEqual([
    first,
    second,
  ]);
  expect(steps).toHaveBeenCalledWith(source, { language: 'en-US', durationMs: 2500, signal });
  expect(api.availability).not.toHaveBeenCalled();
  expect(mic).not.toHaveBeenCalled();
  for (const invalid of ['es', 'fr', 'en/other'])
    await expect(spokenRecording(source, invalid, 2500, 2, signal, voice)).rejects.toThrow();
  await expect(spokenRecording(source, 'en', 60001, 2, signal, voice)).rejects.toThrow();
  await expect(
    spokenRecording(source, 'en', 2500, 2, signal, { ...voice, valid: () => false }),
  ).rejects.toThrow();
  expect(steps).toHaveBeenCalledOnce();
});

it('does not show partial words or switch providers if the worker closes while reading a recording', async () => {
  const { api, mic } = fakeAudio();
  let live = true;
  const voice = {
    valid: () => live,
    steps: async () => {
      live = false;
      return [first, second];
    },
  };
  await expect(
    spokenRecording(file(), 'en', 2500, 2, new AbortController().signal, voice),
  ).rejects.toThrow();
  expect(api.availability).not.toHaveBeenCalled();
  expect(mic).not.toHaveBeenCalled();
});

it('probes local audio support without reading a recording or starting a microphone', async () => {
  const { api, mic, decode } = fakeAudio();
  const source = file();
  const read = vi.spyOn(source, 'arrayBuffer');
  for (const state of ['downloading', 'downloadable', 'unavailable']) {
    api.availability.mockResolvedValue(state);
    expect(await recordingCanSuggest(source, 'es-MX', 2500)).toBe(false);
    await expect(
      spokenRecording(source, 'es-MX', 2500, 2, new AbortController().signal),
    ).rejects.toThrow();
  }
  expect(read).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
  expect(decode).not.toHaveBeenCalled();
  expect(mic).not.toHaveBeenCalled();
});

it('rechecks a ready device after decoding and before creating a session', async () => {
  const { api, mic, decode } = fakeAudio();
  api.availability.mockResolvedValueOnce('available').mockResolvedValue('downloadable');
  await expect(
    spokenRecording(file(), 'en-US', 2500, 2, new AbortController().signal),
  ).rejects.toThrow();
  expect(decode).toHaveBeenCalledOnce();
  expect(api.create).not.toHaveBeenCalled();
  expect(mic).not.toHaveBeenCalled();
});

it('works from decoded local audio alone and preserves the suggested times, warnings and numbers for review', async () => {
  const { api, audio, session, mic } = fakeAudio();
  const signal = new AbortController().signal;
  await expect(spokenRecording(file(), 'en-US', 2500, 2, signal)).resolves.toEqual([first, second]);
  const settings = {
    expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'audio' }],
    expectedOutputs: [{ type: 'text', languages: ['en'] }],
  };
  expect(api.availability).toHaveBeenCalledWith(settings);
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ ...settings, signal }));
  expect(session.prompt).toHaveBeenCalledWith(
    [
      {
        role: 'user',
        content: [
          { type: 'text', value: expect.stringMatching(/2500/) },
          { type: 'audio', value: audio },
        ],
      },
    ],
    expect.objectContaining({ signal, responseConstraint: expect.any(Object) }),
  );
  expect(mic).not.toHaveBeenCalled();
  expect(session.destroy).toHaveBeenCalledOnce();
});

it('never presents malformed, overlapping, extra or out-of-range results as a partial draft', async () => {
  for (const response of [
    'private words',
    JSON.stringify({ segments: [first], extra: 1 }),
    JSON.stringify({ segments: [first, { ...second, startMs: 1000 }] }),
    JSON.stringify({ segments: [first, { ...second, endMs: 2501 }] }),
    JSON.stringify({ segments: [{ ...first, text: '' }] }),
    JSON.stringify({ segments: [first, { ...second, unreviewed: 'extra' }] }),
    JSON.stringify({ segments: [] }),
  ]) {
    const { session, mic } = fakeAudio(response);
    await expect(
      spokenRecording(file(), 'en', 2500, 2, new AbortController().signal),
    ).rejects.toThrow(/recording/i);
    expect(session.destroy).toHaveBeenCalledOnce();
    expect(mic).not.toHaveBeenCalled();
  }
});

it('skips silence, oversized clips, unsupported languages and unfinished reads', async () => {
  const { api, session, mic, audio, decode } = fakeAudio();
  const controller = new AbortController();
  expect(await recordingCanSuggest(file(), 'en', 65_000)).toBe(false);
  expect(await recordingCanSuggest(file(), 'unknown', 2500)).toBe(false);
  expect(
    await recordingCanSuggest({ size: 64 * 1024 * 1024 + 1, type: 'video/mp4' }, 'en', 2500),
  ).toBe(false);
  expect(api.availability).not.toHaveBeenCalled();
  audio.getChannelData.mockReturnValueOnce(new Float32Array(40000));
  await expect(spokenRecording(file(), 'en', 2500, 2, controller.signal)).rejects.toThrow();
  expect(api.create).not.toHaveBeenCalled();
  decode.mockImplementationOnce(async () => {
    controller.abort();
    return audio;
  });
  await expect(spokenRecording(file(), 'en', 2500, 2, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(session.prompt).not.toHaveBeenCalled();
  expect(mic).not.toHaveBeenCalled();
});
it('drops a late model reply when the private page closes', async () => {
  const { session } = fakeAudio();
  const controller = new AbortController();
  session.prompt.mockImplementationOnce(async () => {
    controller.abort();
    return result;
  });
  await expect(spokenRecording(file(), 'es', 2500, 2, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(session.destroy).toHaveBeenCalledOnce();
});
