import { expect, it } from 'vitest';
import { findStillTimes } from './suggestions';

function pixels(red: number, green = 32) {
  return Uint8ClampedArray.from(Array.from({ length: 8 }, () => [red, green, 32, 255]).flat());
}

it('offers a steady picture from the opening and each visually distinct scene in order', async () => {
  const times = await findStillTimes(
    3000,
    async (ms) => (ms < 1000 ? pixels(160) : ms < 2000 ? pixels(32, 160) : pixels(32)),
    new AbortController().signal,
  );
  expect(times).toHaveLength(3);
  expect(times.map((ms) => Math.floor(ms / 1000))).toEqual([0, 1, 2]);
  for (const ms of times) {
    expect(Number.isSafeInteger(ms)).toBe(true);
    expect(ms % 1000).toBeGreaterThan(0);
    expect(ms % 1000).toBeLessThan(999);
  }
});

it.each([
  ['still', () => pixels(100)],
  ['noisy', (i: number) => pixels(50 + (i % 9))],
  ['flashing', (i: number) => pixels(i % 2 ? 220 : 0)],
  ['two-frame flash', (i: number) => pixels(i === 5 || i === 6 ? 220 : 0)],
  ['shaky', (i: number) => pixels((i * 85) % 256)],
  [
    'small cursor',
    (i: number) => {
      const p = pixels(32);
      p[0] = i > 4 ? 195 : 32;
      return p;
    },
  ],
] as const)('leaves %s footage for manual selection', async (_name, draw) => {
  const times = await findStillTimes(3000, async (_ms, i) => draw(i), new AbortController().signal);
  expect(times).toEqual([]);
});

it('skips transitions and repeated views, returning only the middle of three steady samples', async () => {
  const views = [32, 32, 32, 112, 255, 255, 255, 32, 32, 32];
  const times = await findStillTimes(
    2000,
    async (_ms, i) => pixels(views[i]),
    new AbortController().signal,
  );
  expect(times).toEqual([300, 1100]);
});

it('checks the full demonstration within a fixed sample budget and offers up to eight stills', async () => {
  const reads: number[] = [];
  const times = await findStillTimes(
    300_000,
    async (ms, i) => {
      reads.push(ms);
      return pixels((Math.floor(i / 15) % 4) * 80, Math.floor(i / 60) * 100);
    },
    new AbortController().signal,
  );
  expect(reads).toHaveLength(180);
  expect(reads[0]).toBeGreaterThanOrEqual(0);
  expect(reads.at(-1)).toBeLessThan(300_000);
  expect(times).toHaveLength(8);
  expect(times).toEqual([...new Set(times)].sort((a, b) => a - b));
  expect(times[0]).toBeLessThan(25_000);
  expect(times.at(-1)).toBeGreaterThan(275_000);
});

it('inspects both ends of a twenty-minute demonstration with the same seek budget', async () => {
  const reads: number[] = [];
  const results = await findStillTimes(
    1_200_000,
    async (at) => {
      reads.push(at);
      return at < 600_000 ? pixels(20) : pixels(200);
    },
    new AbortController().signal,
  );
  expect(reads).toHaveLength(180);
  expect(reads[0]).toBeLessThan(10000);
  expect(reads.at(-1)).toBeGreaterThan(1190000);
  expect(results).toHaveLength(2);
  expect(results[1]).toBeGreaterThan(600000);
});
it.each([0, -1, Number.NaN, Infinity, 1199, 1_200_001])(
  'does not seek outside the supported duration (%s ms)',
  async (duration) => {
    const sample = () => Promise.reject(Error('unexpected seek'));
    await expect(findStillTimes(duration, sample, new AbortController().signal)).resolves.toEqual(
      [],
    );
  },
);

it('ignores late reads after cancellation including the final sample', async () => {
  const controller = new AbortController();
  let reads = 0;
  const sample = async (_ms: number, i: number, count: number) => {
    reads++;
    if (i + 1 === count) controller.abort();
    return pixels(i < 3 ? 0 : 255);
  };
  await expect(findStillTimes(1200, sample, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  await expect(findStillTimes(1200, sample, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(reads).toBe(6);
});
