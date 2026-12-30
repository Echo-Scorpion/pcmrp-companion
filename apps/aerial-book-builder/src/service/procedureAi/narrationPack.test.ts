import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { localNarrator, voiceAvailable, pcmWindows } from './narrationPack';
vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const owner = { context, supervise: true, valid: () => true };
const file = new File(['synthetic'], 'private.webm', { type: 'video/webm' });
const recording = { signal: new AbortController().signal, language: 'en', durationMs: 16000 };
const segment = { startMs: 0, endMs: 3000, text: 'Open the blue folder.' };
const audio = async () => new Float32Array(16 * recording.durationMs).fill(0.2);
const method = 'service.procedure.translate';

beforeEach(() => {
  call.mockReset();
});
it('checks the installed voice model before decoding media or sending any samples', async () => {
  const decode = vi.fn(audio);
  for (const user of [
    { ...owner, supervise: false },
    { ...owner, valid: () => false },
  ]) {
    expect(await voiceAvailable(user, 'en')).toBe(false);
    await expect(localNarrator(user, decode)(file, recording)).rejects.toThrow();
  }
  expect(call).not.toHaveBeenCalled();
  call.mockResolvedValue({ available: false });
  await expect(localNarrator(owner, decode)(file, recording)).rejects.toThrow();
  expect(decode).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledExactlyOnceWith(method, {
    expected_context: context,
    command: { action: 'speech_status', language: 'en' },
  });
});
it('sends only checked mono PCM to the author command and returns editable times', async () => {
  call.mockResolvedValueOnce({ available: true }).mockResolvedValueOnce({ segments: [segment] });
  expect(await localNarrator(owner, audio)(file, recording)).toEqual([segment]);
  const params = call.mock.calls[1][1] as { command: { pcm: string; id: string } };
  expect(params).toEqual({
    expected_context: context,
    command: {
      id: expect.any(String),
      action: 'transcribe',
      language: 'en',
      pcm: expect.any(String),
    },
  });
  expect(atob(params.command.pcm)).toHaveLength(recording.durationMs * 32);
  expect(params.command.pcm).not.toContain('private.webm');
});
it('splits at a quiet point without losing samples or returning a partial transcript', async () => {
  const samples = new Float32Array(53000 * 16).fill(0.4);
  samples.fill(0, 25900 * 16, 26100 * 16);
  const ranges = pcmWindows(samples);
  expect(ranges).toHaveLength(2);
  expect(ranges[0].length / 16).toBeGreaterThanOrEqual(25900);
  expect(ranges[0].length / 16).toBeLessThanOrEqual(26100);
  expect(ranges[0].length + ranges[1].length).toBe(samples.length);
  call.mockResolvedValueOnce({ available: true }).mockResolvedValue({ segments: [segment] });
  const long = { ...recording, durationMs: 53000 };
  const result = await localNarrator(owner, async () => samples.slice())(file, long);
  expect(result[1].startMs).toBe(ranges[0].length / 16);
  call
    .mockResolvedValueOnce({ available: true })
    .mockResolvedValueOnce({ segments: [segment] })
    .mockRejectedValueOnce(Error());
  await expect(localNarrator(owner, async () => samples)(file, long)).rejects.toThrow();
});
it('skips a silent window, keeps its clock and uses only the remaining draft rows', async () => {
  const clock = { ...recording, durationMs: 53000, available: 1 };
  const samples = new Float32Array(16 * clock.durationMs);
  samples.fill(0.2, 29_000 * 16);
  const second = { startMs: 3400, endMs: 5200, text: 'Check the drawing.' };
  call
    .mockResolvedValueOnce({ available: true })
    .mockResolvedValue({ segments: [segment, second] });
  const result = await localNarrator(owner, async () => samples)(file, clock);
  expect(call).toHaveBeenCalledTimes(2);
  expect(result).toEqual([
    {
      startMs: 28_000,
      endMs: 33_200,
      text: segment.text + '\n' + second.text,
    },
  ]);
});
it('preserves all 20 minutes in bounded local calls and leaves every word editable', async () => {
  const clock = { ...recording, durationMs: 1_200_000 };
  const samples = new Float32Array(16 * clock.durationMs).fill(0.2);
  const pieces: string[] = [];
  let total = 0;
  call.mockResolvedValueOnce({ available: true }).mockImplementation(async (_method, p) => {
    const { pcm } = (p as { command: { pcm: string } }).command;
    call.mockClear();
    const ms = atob(pcm).length / 32;
    expect(ms).toBeLessThanOrEqual(30000);
    total += ms;
    const text = 'Inspect bolt ' + pieces.length + '.';
    pieces.push(text);
    return { segments: [{ startMs: 0, endMs: ms, text }] };
  });
  const result = await localNarrator(owner, async () => samples)(file, clock);
  expect(total).toBe(clock.durationMs);
  expect(samples[0]).toBe(0);
  expect(samples.at(-1)).toBe(0);
  expect(pieces.length).toBeGreaterThan(40);
  expect(result).toHaveLength(40);
  expect(result.at(-1)?.endMs).toBe(clock.durationMs);
  expect(result.map((s) => s.text).join('\n')).toBe(pieces.join('\n'));
}, 30000);

it.each(
  [
    [],
    [segment, segment],
    [{ ...segment, endMs: 16001 }],
    [{ ...segment, text: '\u202e' }],
    [{ ...segment, employee: 'Sample' }],
  ].map((segments) => ({ segments })),
)('rejects a missing or invalid answer (%#)', async ({ segments }) => {
  call.mockResolvedValueOnce({ available: true }).mockResolvedValueOnce({ segments });
  await expect(localNarrator(owner, audio)(file, recording)).rejects.toThrow();
});
it('rejects changed grants, malformed recordings and overlong files before IPC', async () => {
  const decode = vi.fn(audio);
  for (const input of [
    { ...recording, durationMs: 1_200_001 },
    { ...recording, language: '../../en' },
  ]) {
    await expect(localNarrator(owner, decode)(file, input)).rejects.toThrow();
  }
  expect(call).not.toHaveBeenCalled();
  expect(decode).not.toHaveBeenCalled();
  let valid = true;
  const scoped = { ...owner, valid: () => valid };
  call.mockResolvedValueOnce({ available: true }).mockImplementationOnce(async () => {
    valid = false;
    return { segments: [segment] };
  });
  await expect(localNarrator(scoped, audio)(file, recording)).rejects.toThrow();
});
it('cancels only the active job and ignores the late answer', async () => {
  const abort = new AbortController();
  call.mockRejectedValue(Error('cancel already completed'));
  call.mockResolvedValueOnce({ available: true }).mockImplementationOnce(async () => {
    abort.abort();
    return { segments: [segment] };
  });
  await expect(
    localNarrator(owner, audio)(file, { ...recording, signal: abort.signal }),
  ).rejects.toThrow();
  const data = call.mock.calls[1][1] as { command: { id: string } };
  expect(call).toHaveBeenLastCalledWith(method, {
    expected_context: context,
    command: { action: 'cancel', id: data.command.id },
  });
});
