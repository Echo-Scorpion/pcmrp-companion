import { afterEach, expect, it, vi } from 'vitest';
import { GuideProgress } from './progress';

afterEach(() => vi.unstubAllGlobals());

it('keeps unchanged lessons and asks for review only on a revised checklist lesson', () => {
  const values = new Map([
    ['companion.guides.v1/example/operator', JSON.stringify(['book-print', 'find-part'])],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const reader = new GuideProgress('example/operator');
  expect(reader.read().complete).toEqual(new Set(['find-part']));
  expect(reader.read().review).toEqual(new Set(['book-print']));
  reader.mark('book-print', true);
  const reopened = new GuideProgress('example/operator').read();
  expect(reopened.complete).toEqual(new Set(['book-print', 'find-part']));
  expect(reopened.review.size).toBe(0);
});

it('isolates users, practice and preview and lets a reader clear a legacy completion', () => {
  const values = new Map([['companion.guides.v1/site/a', '["find-part","book-print"]']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const a = new GuideProgress('site/a');
  a.mark('book-print', true);
  a.mark('find-part', false);
  const b = new GuideProgress('site/b');
  b.mark('navigation', true);
  expect(new GuideProgress('site/a').read().complete).toEqual(new Set(['book-print']));
  expect(b.read().complete).toEqual(new Set(['navigation']));
  for (const mode of ['practice', 'preview'] as const) {
    const other = new GuideProgress('site/a', mode);
    expect(other.read().complete.size).toBe(0);
    expect(other.read().review.size).toBe(0);
    other.mark('find-part', true);
  }
  expect(a.read().complete).toEqual(new Set(['book-print']));
});

it('keeps two windows in sync without replacing another lesson or reader', () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const first = new GuideProgress('site/a');
  const second = new GuideProgress('site/a');
  first.mark('learn-help', true);
  const [key] = values.keys();
  expect(second.changed(key)).toBe(true);
  expect(new GuideProgress('site/b').changed(key)).toBe(false);
  expect(new GuideProgress('site/a', 'practice').changed(key)).toBe(false);
  second.mark('book-print', true);
  expect(first.read().complete).toEqual(new Set(['learn-help', 'book-print']));
  values.clear();
  expect(first.changed(null)).toBe(true);
  expect(first.read().complete.size).toBe(0);
});

it('preserves readable marks when old data is damaged or writes are blocked', () => {
  const values = new Map([
    ['companion.guides.v1/site/a', '['],
    ['companion.guides.v2/service/site/a/find-part', '1'],
    ['companion.guides.v2/service/site/a/book-print', 'invalid'],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem() {
      throw new Error('storage full');
    },
  });
  const reader = new GuideProgress('site/a');
  expect(reader.read().complete).toEqual(new Set(['find-part']));
  reader.mark('book-print', true);
  expect(reader.read()).toMatchObject({
    temporary: true,
    complete: new Set(['find-part', 'book-print']),
  });
  expect(new GuideProgress('site/a').read().complete).toEqual(new Set(['find-part']));
});

it('works without a profile or storage and never carries temporary marks into another reader', () => {
  vi.stubGlobal('localStorage', {
    getItem() {
      throw new Error('unavailable');
    },
    setItem() {
      throw new Error('unavailable');
    },
  });
  for (const profile of [undefined, 'site/a']) {
    const session = new GuideProgress(profile);
    session.mark('find-part', true);
    expect(session.read()).toMatchObject({ temporary: true, complete: new Set(['find-part']) });
    expect(new GuideProgress(profile).read().complete.size).toBe(0);
  }
});
