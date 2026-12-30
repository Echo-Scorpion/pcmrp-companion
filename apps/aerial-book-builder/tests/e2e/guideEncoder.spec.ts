import { expect, test } from '@playwright/test';
import { Writable } from 'node:stream';
import { encodeGuideFrames } from './guideEncoder';

const still = Buffer.alloc(130_001, 0x17);
const frames = [still, still, Buffer.alloc(300_001, 0xfc)];
const interrupted = () =>
  Object.assign(new Error('write UNKNOWN'), { syscall: 'write', code: 'UNKNOWN' });

// A stopped child may report success after consuming only a prefix. The write
// and the child closing are independent evidence. Both have to succeed.
function target(chunks: Buffer[], failure?: Error, closed: Promise<void> = Promise.resolve()) {
  const input = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(Buffer.from(chunk));
      done(chunks.length === 2 ? failure : undefined);
    },
  });
  return { input, closed };
}

test('guide encoder keeps the original frame order, repeats and bytes on a clean run', async () => {
  const chunks: Buffer[] = [];
  let starts = 0;
  await encodeGuideFrames(frames, () => {
    starts++;
    return target(chunks);
  });
  expect(starts).toBe(1);
  expect(Buffer.concat(chunks).equals(Buffer.concat(frames))).toBe(true);
});

test('guide encoder waits for close and sends the whole movie once more after a Windows pipe interruption', async () => {
  const first: Buffer[] = [];
  const second: Buffer[] = [];
  let starts = 0;
  let closed = false;
  await encodeGuideFrames(frames, () => {
    if (++starts === 1)
      return target(
        first,
        interrupted(),
        new Promise<void>((done) => {
          setImmediate(() => {
            closed = true;
            done();
          });
        }),
      );
    expect(closed).toBe(true);
    return target(second);
  });
  expect(starts).toBe(2);
  expect(Buffer.concat(first).length).toBeLessThan(Buffer.concat(frames).length);
  expect(Buffer.concat(second).equals(Buffer.concat(frames))).toBe(true);
  expect(Math.max(...second.map((chunk) => chunk.length))).toBeLessThanOrEqual(32 * 1024);
});

test('guide encoder fails closed on a repeated interruption', async () => {
  let starts = 0;
  await expect(
    encodeGuideFrames(frames, () => {
      starts++;
      return target([], interrupted());
    }),
  ).rejects.toThrow('write UNKNOWN');
  expect(starts).toBe(2);
});

test('guide encoder keeps output and start errors visible without retrying them', async () => {
  for (const cause of [
    Object.assign(new Error('output full'), { syscall: 'write', code: 'ENOSPC' }),
    Object.assign(new Error('unavailable'), { syscall: 'open', code: 'UNKNOWN' }),
    new Error('write UNKNOWN'),
  ]) {
    let starts = 0;
    await expect(
      encodeGuideFrames(frames, () => {
        starts++;
        return target([], cause);
      }),
    ).rejects.toBe(cause);
    expect(starts).toBe(1);
  }
});

test('guide encoder reports a failing child even when its input closed first', async () => {
  let starts = 0;
  const failure = new Error('Guide encoder returned 1. Could not encode frame.');
  await expect(
    encodeGuideFrames(frames, () => {
      starts++;
      return target(
        [],
        interrupted(),
        new Promise<void>((_, fail) => {
          setImmediate(() => fail(failure));
        }),
      );
    }),
  ).rejects.toBe(failure);
  expect(starts).toBe(1);
});
