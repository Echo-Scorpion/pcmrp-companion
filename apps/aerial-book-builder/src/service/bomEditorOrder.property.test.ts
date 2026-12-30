import { expect, test } from 'vitest';
import {
  insertOccurrences,
  moveOccurrence,
  moveOccurrenceTo,
  renumberItems,
  type EditableLine,
} from './engineeringBomLines';

function row(id: string, item: string): EditableLine {
  return Object.freeze({
    line_id: id,
    part_number: 'BRACKET',
    description: 'Repeated',
    item_number: item,
    unit: 'EA',
    quantity: id.endsWith('0') ? '-.5' : '1.25',
    reference: 'Keep ' + id,
    has_children: false,
    effective_from: '2026-01-01',
    effective_to: null,
  });
}

function* sequences(values: string[], max: number, current: string[] = []): Generator<string[]> {
  yield current;
  if (current.length < max)
    for (const item of values) yield* sequences(values, max, [...current, item]);
}

function ordered(numbers: string[]) {
  return numbers.every(
    (n, i) =>
      n !== '' && Number.isInteger(+n) && +n >= 0 && +n <= 9999 && (!i || +numbers[i - 1] <= +n),
  );
}

// Brute force every pair of untouched ends. This oracle has no cursor, spacing rule or
// knowledge of the editor's selection algorithm. The old numbers can stay tied outside the gap.
function minimumWindows(numbers: string[], at: number, count: number) {
  const windows = [];
  for (let start = 0; start <= at; start++) {
    for (let end = at; end <= numbers.length; end++) {
      const before = numbers.slice(0, start);
      const after = numbers.slice(end);
      if (!ordered(before) || !ordered(after)) continue;
      const available = Number(after[0] ?? 10000) - Number(before.at(-1) ?? -1) - 1;
      if (available >= end - start + count) windows.push({ start, end, size: end - start });
    }
  }
  const shortest = Math.min(...windows.map((w) => w.size));
  return windows.filter((w) => w.size === shortest);
}

const ids = (rows: EditableLine[]) => rows.map((r) => r.line_id);
const numbers = (rows: EditableLine[]) => rows.map((r) => r.item_number);

function assertContents(rows: EditableLine[], expected: EditableLine[], seed: unknown) {
  if (
    rows.length !== expected.length ||
    rows.some((r, i) =>
      Object.keys(expected[i]).some(
        (key) =>
          key !== 'item_number' &&
          r[key as keyof EditableLine] !== expected[i][key as keyof EditableLine],
      ),
    )
  )
    throw new Error('Changed occurrence or order ' + JSON.stringify({ seed, rows, expected }));
}

test('insertions keep a shortest feasible numbering window at every tested gap', () => {
  let cases = 0;
  for (const original of sequences(['0', '01', '2', '9998', '9999', ''], 4)) {
    const rows = original.map((item, i) => row('r' + i, item));
    Object.freeze(rows);
    for (let at = 0; at <= rows.length; at++) {
      for (const add of [1, 3]) {
        const incoming = Array.from({ length: add }, (_, i) => row('new' + i, ''));
        const result = insertOccurrences(rows, at, incoming);
        const output = numbers(result);
        const seed = { original, at, add };
        assertContents(result, [...rows.slice(0, at), ...incoming, ...rows.slice(at)], seed);
        const valid = minimumWindows(original, at, add).some(({ start, end }) =>
          output.every((value, index) => {
            if (index < start) return value === original[index];
            if (index >= end + add) return value === original[index - add];
            return (
              (index === 0 || +value > +output[index - 1]) &&
              (index === output.length - 1 || +value < +output[index + 1])
            );
          }),
        );
        if (!ordered(output) || !valid) throw new Error(JSON.stringify({ ...seed, output }));
        cases++;
      }
    }
  }
  expect(cases).toBe(14930);
});

test('each intermediate drag and keyboard move survives sorting by native item then physical row', () => {
  let cases = 0;
  for (const items of sequences(['0', '01', '2', '9998', '9999'], 5)) {
    if (!ordered(items)) continue;
    const rows = items.map((item, i) => row('r' + i, item));
    const rank = new Map(rows.map((r, i) => [r.line_id, i]));
    Object.freeze(rows);
    for (let from = 0; from < rows.length; from++) {
      for (let to = 0; to < rows.length; to++) {
        const moved = moveOccurrenceTo(rows, from, to);
        const orderedIds = ids(rows);
        orderedIds.splice(to, 0, ...orderedIds.splice(from, 1));
        for (const delta of [-1, 1] as const) {
          const nudged = moveOccurrence(moved, to, delta);
          const nudgedIds = [...orderedIds];
          if (to + delta >= 0 && to + delta < moved.length)
            [nudgedIds[to], nudgedIds[to + delta]] = [nudgedIds[to + delta], nudgedIds[to]];
          for (const [result, wanted] of [
            [moved, orderedIds],
            [nudged, nudgedIds],
          ] as const) {
            const physical = [...result].sort(
              (a, b) =>
                Number(a.item_number) - Number(b.item_number) ||
                rank.get(a.line_id)! - rank.get(b.line_id)!,
            );
            const seed = { items, from, to, delta };
            assertContents(
              result,
              wanted.map((id) => rows[rank.get(id)!]),
              seed,
            );
            if (!ordered(numbers(result)) || ids(physical).join() !== wanted.join())
              throw new Error(
                JSON.stringify({
                  ...seed,
                  output: numbers(result),
                  wanted,
                  physical: ids(physical),
                }),
              );
            cases++;
          }
        }
      }
    }
  }
  expect(cases).toBe(18600);
});

test('group numbering preserves order within equivalent items and gives each blank its own slot', () => {
  for (const items of sequences(['', '0', '00', '007', '7', 'A'], 4)) {
    const rows = items.map((item, i) => row('r' + i, item));
    const group = (n: string, i: number) =>
      n === '' ? 'unassigned' + i : n === 'A' ? n : String(Number(n));
    const labels = items.map(group);
    const order = [...new Set(labels)];
    const grouped = renumberItems(rows, true)!;
    const separate = renumberItems(rows, false)!;
    expect(ids(grouped)).toEqual(
      order.flatMap((label) => ids(rows.filter((_, i) => labels[i] === label))),
    );
    expect(ids(separate)).toEqual(ids(rows));
    expect(new Set(numbers(grouped)).size).toBe(order.length);
    expect(new Set(numbers(separate)).size).toBe(rows.length);
    expect(renumberItems(grouped, true)).toEqual(grouped);
  }
});

test('number capacity includes both endpoints and keeps a consecutive append sequence', () => {
  const all = Array.from({ length: 10000 }, (_, i) => row('r' + i, String(i)));
  for (const n of [2, 3, 13, 998, 999, 1000, 9998, 9999]) {
    const append = insertOccurrences(all.slice(0, n), n, [row('new', '')]);
    expect(append.at(-1)?.item_number).toBe(String(n));
    const numbered = renumberItems(all.slice(0, n), false)!;
    expect(+numbered.at(-1)!.item_number).toBe(n <= 999 ? n * 10 : n);
  }
  for (const missing of [0, 1, 5000, 9998, 9999]) {
    const gap = all.filter((_, index) => index !== missing);
    const filled = insertOccurrences(gap, missing, [row('new', '')]);
    expect(numbers(filled)).toEqual(numbers(all));
    expect(() => insertOccurrences(all, missing, [row('new', '')])).toThrow(/0–9999/);
  }
  expect(numbers(renumberItems(all, false)!)).toEqual(numbers(all));
  expect(renumberItems([...all, row('excess', '')], false)).toBeNull();
});
