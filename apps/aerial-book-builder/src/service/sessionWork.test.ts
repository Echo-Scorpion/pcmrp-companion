import { describe, expect, it, vi } from 'vitest';
import { SessionWork, summarizeWork, ReceiptCounts } from './sessionWork';

describe('work in the current window', () => {
  it('tracks active owners separately and removes a marker on cancellation or unmount', () => {
    const work = new SessionWork();
    const subscriber = vi.fn();
    const unsubscribe = work.subscribe(subscriber);
    const removeFirst = work.track('types', 'draft');
    const removeSecond = work.track('types', 'draft');
    const removeRequest = work.track('books', 'pending', 2);
    expect(summarizeWork(work.snapshot(), 'draft')).toEqual([{ area: 'types', count: 2 }]);
    removeFirst();
    removeFirst();
    expect(summarizeWork(work.snapshot(), 'draft')).toEqual([{ area: 'types', count: 1 }]);
    expect(summarizeWork(work.snapshot(), 'pending')).toEqual([{ area: 'books', count: 2 }]);
    removeSecond();
    removeRequest();
    expect(work.snapshot()).toEqual([]);
    unsubscribe();
    expect(subscriber).toHaveBeenCalledTimes(6);
    work.confirm('suggestion');
    expect(subscriber).toHaveBeenCalledTimes(6);
  });
  it('shares counts, de-duplicates retries and drops late receipts on access loss', () => {
    const work = new SessionWork();
    const counts = new ReceiptCounts(() => work.confirm('forms'));
    const changed = vi.fn();
    const stop = counts.subscribe(changed);
    counts.sent('first');
    counts.sent('first');
    counts.sent('second');
    expect(counts.snapshot()).toBe(2);
    counts.verified('first');
    counts.verified('first');
    expect(counts.snapshot()).toBe(1);
    counts.sent('third');
    counts.responded('third', 503);
    expect(counts.snapshot()).toBe(2);
    counts.responded('third', 409);
    expect(counts.snapshot()).toBe(1);
    counts.reset();
    counts.verified('second');
    expect(work.snapshot()).toEqual([{ area: 'forms', state: 'shared', count: 1 }]);
    expect(counts.snapshot()).toBe(0);
    expect(changed).toHaveBeenCalledTimes(6);
    stop();
    counts.sent('next');
    expect(changed).toHaveBeenCalledTimes(6);
  });
  it('keeps only categories and counts and never shares work with another sign-in', () => {
    const first = new SessionWork();
    first.track('printing', 'draft');
    first.track('suggestion', 'draft');
    first.confirm('suggestion');
    first.confirm('suggestion');
    const second = new SessionWork();
    expect(second.snapshot()).toEqual([]);
    expect(summarizeWork(first.snapshot(), 'shared')).toEqual([{ area: 'suggestion', count: 2 }]);
    expect(
      first.snapshot().every((entry) => Object.keys(entry).sort().join() === 'area,count,state'),
    ).toBe(true);
  });
});
