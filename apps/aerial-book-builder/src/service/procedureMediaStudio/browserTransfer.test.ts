import { expect, it, vi } from 'vitest';
import {
  readCapture,
  writeCapture,
  validateSteps,
  timedSteps,
  splitAt,
  type MarkedStep,
} from '../../../../companion-capture/format.mjs';

// The codec still has to decode the local video before the editor uses it.
// This short header only exercises the transfer container.
const header = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, 119, 101, 98, 109);
const source = () => new Blob([header, new Uint8Array(240)], { type: 'video/webm' });
const first = { from: 0, to: 2300, title: 'Find the reference', caption: 'Select job 0041.' };
const second = {
  from: 2400,
  to: 5200,
  title: 'Vérifier',
  caption: 'Check 12.50 mm.\nRecord the result.',
};
const marks: MarkedStep[] = [first, second];
const signal = new AbortController().signal;

it('turns marks into editable ranges and splits an existing step without overwriting its words', () => {
  const steps = timedSteps([0, 2200, 4600], 5100);
  expect(steps.map((s) => [s.from, s.to])).toEqual([
    [0, 2200],
    [2200, 4600],
    [4600, 5100],
  ]);
  steps[0].caption = 'Set the clearance.';
  const changed = splitAt(steps, 1111, 5100);
  expect(changed.map((s) => [s.from, s.to])).toEqual([
    [0, 1111],
    [1111, 2200],
    [2200, 4600],
    [4600, 5100],
  ]);
  expect(changed[0].caption).toBe('Set the clearance.');
  expect(changed[1].caption).toBe('');
  expect(steps[0].to).toBe(2200);
  expect(() => splitAt(steps, 2200, 5100)).toThrow();
  expect(() => splitAt(steps, 5100, 5100)).toThrow();
  expect(splitAt(marks, 2350, 5200)[1].to).toBe(2400);
});

it('round-trips the extension video bytes, exact times and Unicode captions without looking up any paths', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  try {
    const original = source();
    const packageFile = await writeCapture(original, 5200, marks, signal);
    const { video, duration, steps } = await readCapture(packageFile, signal);
    expect(duration).toBe(5200);
    expect(steps).toEqual(marks);
    expect(video.type).toBe('video/webm');
    expect(await video.arrayBuffer()).toEqual(await original.arrayBuffer());
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('requires non-overlapping integer millisecond ranges and bounded, printable step text', () => {
  for (const change of [
    { from: -1 },
    { from: 1.5 },
    { from: 2200 },
    { from: 5200 },
    { to: 5300 },
    { to: 2450.1 },
    { title: '' },
    { title: '\nunsafe' },
    { title: 'x'.repeat(97) },
    { caption: 'x'.repeat(1201) },
    { caption: 'a\u0000' },
    { caption: '\u202e' },
    { title: 66 },
    { caption: null },
    { url: 'https://invalid.example/' },
    { path: '../video.webm' },
  ])
    expect(() => validateSteps([first, { ...second, ...change } as MarkedStep], 5200)).toThrow();
  for (const duration of [0, 1_200_001, 1.5, NaN, Infinity])
    expect(() => validateSteps(marks, duration)).toThrow();
  expect(() => validateSteps([], 100)).toThrow();
  expect(() => validateSteps(Array(41).fill(first), 100)).toThrow();
  expect(() => validateSteps([first, { ...second, from: first.to }], 5200)).not.toThrow();
});

it('rejects truncated, oversized, forged, trailing and wrong-media input before use', async () => {
  const made = await writeCapture(source(), 5200, marks, signal);
  const bytes = new Uint8Array(await made.arrayBuffer());
  for (const i of [0, 8, 15, 55, bytes.length - 1]) {
    const damaged = bytes.slice();
    damaged[i] ^= 1;
    await expect(readCapture(new Blob([damaged]), signal)).rejects.toThrow();
  }
  for (const corrupt of [
    new Blob(['{}']),
    made.slice(0, -2),
    new Blob([made, 'extra']),
    new Blob(['https://invalid.example/']),
  ])
    await expect(readCapture(corrupt, signal)).rejects.toThrow();
  const large = { size: 256 * 1024 * 1024, slice: vi.fn() } as unknown as Blob;
  await expect(readCapture(large, signal)).rejects.toThrow();
  expect(large.slice).not.toHaveBeenCalled();
  await expect(
    writeCapture(new Blob(['<!doctype html>'], { type: 'video/webm' }), 5200, marks, signal),
  ).rejects.toThrow();
});

it('drops cancellation before reading and between bounded video blocks', async () => {
  const abort = new AbortController();
  abort.abort();
  const input = source();
  const slice = vi.spyOn(input, 'slice');
  await expect(writeCapture(input, 5200, marks, abort.signal)).rejects.toThrow();
  await expect(readCapture(input, abort.signal)).rejects.toThrow();
  expect(slice).not.toHaveBeenCalled();
  const made = await writeCapture(
    new Blob([header, new Uint8Array(5 * 1024 * 1024)], { type: 'video/webm' }),
    5200,
    marks,
    signal,
  );
  const cancellation = new AbortController();
  const original = made.slice.bind(made);
  let blocks = 0;
  vi.spyOn(made, 'slice').mockImplementation((from, to, type) => {
    if ((to ?? 0) - (from ?? 0) > 1_000_000) {
      blocks++;
      cancellation.abort();
    }
    return original(from, to, type);
  });
  await expect(readCapture(made, cancellation.signal)).rejects.toThrow();
  expect(blocks).toBe(1);
});
