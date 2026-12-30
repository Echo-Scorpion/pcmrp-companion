import { expect, it, vi } from 'vitest';
import { finalizeNarration, finalizeSilentCamera } from './narration';

// This is only an EBML structure fixture. Its marker bytes contain no codec samples.
function fixture(voice = true, audioBlock = true) {
  const text = new TextEncoder();
  const bytes = (s: string) => [...text.encode(s)];
  const part = (id: number[], contents: number[]) => [...id, 0x80 | contents.length, ...contents];
  const track = (id: number, codec: string) =>
    part([0xae], [...part([0xd7], [id]), ...part([0x83], [id]), ...part([0x86], bytes(codec))]);
  const cluster = [0x1f, 0x43, 0xb6, 0x75, 0xff];
  return new File(
    [
      new Uint8Array([
        ...part([0x1a, 0x45, 0xdf, 0xa3], part([0x42, 0x82], bytes('webm'))),
        0x18,
        0x53,
        0x80,
        0x67,
        0x01,
        0xff,
        0xff,
        0xff,
        0xff,
        0xff,
        0xff,
        0xff,
        ...part([0x15, 0x49, 0xa9, 0x66], part([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40])),
        ...part(
          [0x16, 0x54, 0xae, 0x6b],
          [...track(1, 'V_VP8'), ...(voice ? track(2, 'A_OPUS') : [])],
        ),
        ...cluster,
        ...part([0xe7], [0]),
        ...part([0xa3], [0x81, 0, 0, 0x80, ...bytes('picture marker')]),
        ...cluster,
        ...part([0xe7], [10]),
        ...(audioBlock ? part([0xa3], [0x82, 0, 0, 0x80, ...bytes('sound marker')]) : []),
      ]),
    ],
    'fixture.webm',
    { type: 'video/webm' },
  );
}

it('finalizes streaming lengths and duration without replacing either recorded track', async () => {
  const signal = new AbortController().signal;
  const result = await finalizeNarration(fixture(), 1420, signal);
  const bytes = new Uint8Array(await result.arrayBuffer());
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const body = new TextDecoder().decode(bytes);
  expect(body).toContain('V_VP8');
  expect(body).toContain('A_OPUS');
  expect(body).toContain('picture marker');
  expect(body).toContain('sound marker');
  expect(hex).not.toContain('1f43b675ff');
  const segment = hex.indexOf('18538067') / 2;
  const view = new DataView(bytes.buffer);
  expect(view.getUint32(segment + 4) & 0x0fffffff).toBe(bytes.length - segment - 8);
  const duration = hex.indexOf('448910000008') / 2;
  expect(view.getFloat64(duration + 6)).toBe(1420);
  expect(result.type).toBe('video/webm');
});

it('finalizes a silent camera as exactly one VP8 track and refuses any audio block', async () => {
  const signal = new AbortController().signal;
  const file = await finalizeSilentCamera(fixture(false, false), 59000, signal);
  const body = new TextDecoder().decode(await file.arrayBuffer());
  expect(body).toContain('picture marker');
  expect(body).not.toContain('sound marker');
  for (const bad of [fixture(), fixture(false, true), fixture(true, false)]) {
    await expect(finalizeSilentCamera(bad, 100, signal)).rejects.toThrow();
  }
});

it('never labels a missing, empty or incomplete microphone track as a narrated recording', async () => {
  const signal = new AbortController().signal;
  const truncated = new File([fixture().slice(0, -1)], 'bad.webm');
  for (const file of [fixture(false), fixture(true, false), truncated]) {
    await expect(finalizeNarration(file, 800, signal)).rejects.toThrow(/microphone audio/);
  }
});

it('rejects a recording with an undeclared additional track', async () => {
  const bytes = new Uint8Array(await fixture().arrayBuffer());
  const extra = new File(
    [bytes, new Uint8Array([0xa3, 0x85, 0x83, 0, 0, 0x80, 0xff])],
    'unexpected.webm',
  );
  await expect(finalizeNarration(extra, 800, new AbortController().signal)).rejects.toThrow(
    /microphone audio/,
  );
});

it('declines canceled takes and enforces the service limits before reading the file', async () => {
  const controller = new AbortController();
  const file = fixture();
  const read = vi.spyOn(file, 'arrayBuffer');
  for (const duration of [0, 60_000, Infinity, NaN])
    await expect(finalizeNarration(file, duration, controller.signal)).rejects.toThrow(
      /under 60 seconds/,
    );
  Object.defineProperty(file, 'size', { value: 8_388_609 });
  await expect(finalizeNarration(file, 1000, controller.signal)).rejects.toThrow(/8 MiB/);
  controller.abort();
  await expect(finalizeNarration(file, 1000, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(read).not.toHaveBeenCalled();
});
