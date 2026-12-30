import { describe, expect, it } from 'vitest';
import { blank, complete, copyState, seen, stampFor } from './model';

describe('reviewing the approved paper', () => {
  it('only counts a page when it renders and never adds repeated zooms', () => {
    const second = seen(blank, 2, 2);
    expect(complete(blank)).toBe(false);
    expect(seen(second, 2, 2)).toBe(second);
    expect(complete(second)).toBe(false);
    expect(complete(seen(second, 1, 2))).toBe(true);
    expect(complete(seen(second, 1, 3))).toBe(false);
    expect(seen(second, 0, 2)).toBe(blank);
    expect(seen(second, 1, 65)).toBe(blank);
    expect(seen(second, 1.5, 2)).toBe(blank);
  });
  it('uses a distinct readable ID for each sheet at the same location', () => {
    const a = stampFor(' Rail 2 ');
    expect(a.location).toBe('Rail 2');
    expect(a.copyId).toMatch(/^P[A-F0-9]{24}$/);
    expect(a.copyId).not.toBe(stampFor('Rail 2').copyId);
  });
  it('never puts obsolete, held or withdrawn paper into use', () => {
    const item = {
      status: 'issued' as const,
      current: '1',
      revision: '1',
      held: false,
      replace: false,
    };
    expect(copyState(item)).toMatchObject({ place: true, withdraw: true, archived: false });
    for (const change of [{ current: '2' }, { held: true }, { replace: true }]) {
      expect(copyState({ ...item, ...change })).toMatchObject({
        place: false,
        withdraw: true,
        archived: true,
      });
    }
    expect(copyState({ ...item, status: 'placed' })).toMatchObject({
      place: false,
      withdraw: true,
      archived: false,
    });
    expect(copyState({ ...item, status: 'withdrawn' })).toMatchObject({
      place: false,
      withdraw: false,
      archived: true,
    });
  });
});
