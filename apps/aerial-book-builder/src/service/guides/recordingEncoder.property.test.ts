import { Buffer } from 'node:buffer';
import { Writable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { encodeGuideFrames } from '../../../tests/e2e/guideEncoder';

afterEach(() => { vi.restoreAllMocks(); });

function interrupted(syscall: 'write' | 'writev') {
  return Object.assign(new Error('interrupted'), { code: 'UNKNOWN', syscall });
}

function collect(chunks: Buffer[], failAt = -1, reason?: Error) {
  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(Buffer.from(chunk));
      done(chunks.length === failAt ? reason : undefined);
    },
  });
}

it('refuses an empty job or a missing still before starting a successful encoder', async () => {
  const a = Buffer.of(1);
  const empty = Buffer.alloc(0);
  for (const frames of [[], [empty], [a, empty], [empty, a], [a, empty, a]]) {
    let starts = 0;
    const run = encodeGuideFrames(frames, () => {
      starts++;
      return { input: collect([]), closed: Promise.resolve() };
    });
    await expect(run).rejects.toThrow(/empty/i);
    expect(starts).toBe(0);
  }
});

it('replays exact frame bytes once after each recoverable write across the 32 KiB boundary', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const limit = 32 * 1024;
  let interruptedRuns = 0;
  for (const length of [1, limit - 1, limit, limit + 1, 2 * limit, 2 * limit + 1]) {
    const still = Buffer.alloc(length, 77);
    const frames = [Buffer.of(0, 255), still, still, Buffer.of(255, 0)];
    const expected = Buffer.concat(frames);
    for (const syscall of ['write', 'writev'] as const) {
      for (let at = 1; at <= frames.length; at++) {
        const runs: Buffer[][] = [];
        let stopped = false;
        await encodeGuideFrames(frames, () => {
          const chunks: Buffer[] = [];
          runs.push(chunks);
          if (runs.length === 1) {
            return {
              input: collect(chunks, at, interrupted(syscall)),
              closed: setImmediate().then(() => { stopped = true; }),
            };
          }
          expect(stopped).toBe(true);
          return { input: collect(chunks), closed: Promise.resolve() };
        });
        expect(runs).toHaveLength(2);
        expect(Buffer.concat(runs[0]).equals(Buffer.concat(frames.slice(0, at)))).toBe(true);
        expect(Buffer.concat(runs[1]).equals(expected)).toBe(true);
        expect(runs[1].every((chunk) => chunk.length > 0 && chunk.length <= limit)).toBe(true);
        expect(Buffer.concat(frames).equals(expected)).toBe(true);
        interruptedRuns++;
      }
    }
  }
  expect(warning).toHaveBeenCalledTimes(interruptedRuns);
});

it('waits for both child closure and final input acceptance regardless of completion order', async () => {
  for (const childFirst of [false, true]) {
    for (const childFails of [false, true]) {
      for (const writeFails of [false, true]) {
        const childFailure = new Error('child failed');
        const writeFailure = new Error('flush failed');
        let releaseChild!: () => void;
        let releaseInput!: () => void;
        const closed = new Promise<void>((resolve, reject) => {
          releaseChild = () => childFails ? reject(childFailure) : resolve();
        });
        const input = new Writable({
          write(_chunk, _encoding, done) { done(); },
          final(done) { releaseInput = () => done(writeFails ? writeFailure : undefined); },
        });
        let result: unknown = 'pending';
        let attempts = 0;
        const task = encodeGuideFrames([Buffer.of(1)], () => {
          attempts++;
          return { input, closed };
        }).then(() => { result = 'complete'; }, (reason) => { result = reason; });
        await setImmediate();
        if (childFirst) releaseChild();
        else releaseInput();
        await setImmediate();
        expect(result).toBe('pending');
        if (childFirst) releaseInput();
        else releaseChild();
        await task;
        expect(result).toBe(childFails ? childFailure : writeFails ? writeFailure : 'complete');
        expect(attempts).toBe(1);
      }
    }
  }
});

it('does not publish or loop on a failed retry, unrelated stream error or rejected child', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const frames = [Buffer.alloc(65537), Buffer.of(1)];
  const stopped = new Error('child failed after a partial write');
  for (const fail of [interrupted('write'), interrupted('writev'),
    Object.assign(new Error('full'), {code:'ENOSPC', syscall:'write'}),
    Object.assign(new Error('start'), {code:'UNKNOWN', syscall:'open'}),
    new Error('write UNKNOWN')]) {
    for (const childFails of [false, true]) {
      let attempts = 0;
      const task = encodeGuideFrames(frames, () => {
        attempts++;
        return {
          input: collect([], 1, fail),
          closed: childFails ? Promise.reject(stopped) : Promise.resolve(),
        };
      });
      await expect(task).rejects.toBe(childFails ? stopped : fail);
      expect(attempts).toBe(!childFails && fail.message === 'interrupted' ? 2 : 1);
    }
  }
});
