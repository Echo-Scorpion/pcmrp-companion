import { expect, test } from 'vitest';
import type { InventoryQuery } from './generated/types.gen';
import { inventorySearches } from './inventorySearches';

const context = { instance_id: 'companion-1', actor_sid: 'employee-1' };

test('my search keeps filters and sorting across sessions without rows, paging or purchasing flags', () => {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
  };
  const criteria = {
    search: 'washer',
    type_filter: 'Hardware',
    quick_filter: 'out_of_stock',
    column_filters: {
      locate: { type: 'set' as const, values: ['BENCH'] },
      onorder: { type: 'numeric' as const, max: 2 },
    },
    sort_field: 'onorder',
    sort_dir: 'desc',
  } satisfies InventoryQuery;
  const transient = {
    ...criteria,
    offset: 200,
    limit: 500,
    require_purchasing: true,
    include_session_info: true,
    items: [{ partno: 'PRIVATE' }],
  };
  const first = inventorySearches(storage, context);
  first.save('  Zero stock at bench  ', transient);
  expect(inventorySearches(storage, context).list()).toEqual([
    { name: 'Zero stock at bench', criteria },
  ]);
  expect(inventorySearches(storage, { ...context, actor_sid: 'employee-2' }).list()).toEqual([]);
  expect(inventorySearches(storage, { ...context, instance_id: 'companion-2' }).list()).toEqual([]);
  expect([...entries.values()].join()).not.toMatch(
    /PRIVATE|require_purchasing|include_session_info|offset|limit/,
  );
  first.remove('Zero stock at bench');
  expect(first.list()).toEqual([]);
});

test('malformed criteria cannot widen a search, inject access flags or replace another saved search', () => {
  let raw: string | null = null;
  const saved = inventorySearches(
    {
      getItem: () => raw,
      setItem: (_key, value) => {
        raw = value;
      },
    },
    context,
  );
  saved.save('Bins', { search: 'A' });
  expect(() => saved.save('bins', {})).toThrow(/already/);
  expect(() => saved.save(' ', {})).toThrow(/name/);
  expect(() =>
    saved.save('Invalid', { column_filters: { onhand: { type: 'numeric', min: 3, max: 1 } } }),
  ).toThrow();
  expect(saved.list()).toEqual([{ name: 'Bins', criteria: { search: 'A' } }]);
  for (const criteria of [
    { require_purchasing: true },
    { column_filters: { unknown: { type: 'numeric' } } },
    { column_filters: { parttype: { type: 'set', values: [5] } } },
    { column_filters: { locate: { type: 'set', values: ['A'], secret: 'leak' } } },
    { sort_field: 'missing' },
  ]) {
    raw = JSON.stringify([{ name: 'Bad', criteria }]);
    expect(() => saved.list()).toThrow();
  }
});

test('only finite ordered numeric bounds can survive saving and reopening a search', () => {
  let raw: string | null = null;
  const saved = inventorySearches(
    {
      getItem: () => raw,
      setItem: (_key, value) => {
        raw = value;
      },
    },
    context,
  );
  const valid = [undefined, null, -2.5, 0, 2.5];
  const bounds = [...valid, '-2', '', false, [], {}, NaN, Infinity, -Infinity];
  for (const min of bounds) {
    for (const max of bounds) {
      raw = null;
      const criteria = { column_filters: { onhand: { type: 'numeric', min, max } } };
      const save = () => saved.save('Need', criteria as InventoryQuery);
      const allowed = (value: unknown): value is number | null | undefined =>
        valid.some((n) => n === value);
      if (allowed(min) && allowed(max) && (min == null || max == null || min <= max)) {
        save();
        expect(saved.list()).toEqual([{ name: 'Need', criteria }]);
      } else {
        expect(save).toThrow(/filters/);
        expect(raw).toBeNull();
        // Nonfinite numbers become null in JSON, so exercise them at write time above.
        if ([min, max].some((v) => typeof v === 'number' && !Number.isFinite(v))) continue;
        raw = JSON.stringify([{ name: 'Need', criteria }]);
        expect(() => saved.list()).toThrow(/safely/);
      }
    }
  }
});
