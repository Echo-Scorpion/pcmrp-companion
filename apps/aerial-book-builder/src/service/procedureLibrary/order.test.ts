import { describe, expect, it } from 'vitest';
import type { ProcedureSummary } from '../generated/types.gen';
import { allFolders, catalogRows, foldersFor } from './catalog';
import { appendOrder, branch, positionChange, shownPath } from './order';

const rack = 'Mill / Storage',
  drill = rack + ' / Drill',
  jaw = drill + ' / Jaw';
const keys = ['Mill', rack, drill, jaw].map((_, index) => 'FOLDER/' + String(index).repeat(20));
const row = (id: string, folder: string) =>
  ({ procedure_id: id, folder, revision: '1', status: 'approved' }) as ProcedureSummary;
const a = row('A', rack),
  b = row('B', rack),
  fixture = row('F', jaw),
  tip = row('T', drill);
const first = {
  items: [a, fixture],
  folder_codes: Object.fromEntries(
    ['Mill', rack, drill, jaw].map((path, index) => [keys[index], path]),
  ),
  directory_order: {
    snapshot: 'e'.repeat(64),
    paths: {
      [keys[0]]: 'Mill',
      [keys[1]]: rack,
      [keys[2]]: 'Mill / Drill',
      [keys[3]]: 'Mill / Drill / Jaw',
    },
    positions: { [keys[0]]: 0, [keys[2]]: 1, [keys[3]]: 3, [keys[1]]: 5, A: 7, F: 4 },
  },
};
const second = {
  items: [b, tip],
  folder_codes: Object.fromEntries(Object.entries(first.folder_codes).slice(0, 3)),
  directory_order: {
    snapshot: first.directory_order.snapshot,
    paths: Object.fromEntries(Object.entries(first.directory_order.paths).slice(0, 3)),
    positions: { [keys[0]]: 0, [keys[2]]: 1, [keys[1]]: 5, B: 6, T: 2 },
  },
};
const rows = [a, b, fixture, tip];
function view() {
  const firstPage = appendOrder(undefined, first, 0);
  return appendOrder(firstPage, second, 2)!;
}

describe('shared directory order', () => {
  it('groups by chosen paths, filters without merging a former parent and preserves the canonical destination', () => {
    const order = view();
    expect(foldersFor(rows, order).map((f) => [f.path, f.depth, f.count])).toEqual([
      ['Mill', 0, 4],
      [drill, 1, 2],
      [jaw, 2, 1],
      [rack, 1, 2],
    ]);
    expect(shownPath(order, jaw)).toBe('Mill / Drill / Jaw');
    expect(catalogRows(rows, { ...allFolders, folder: rack }, order)).toEqual([b, a]);
    expect(catalogRows(rows, { ...allFolders, folder: drill }, order)).toEqual([tip, fixture]);
    expect(catalogRows(rows, { ...allFolders, folder: rack, order: 'number' }, order)).toEqual([
      a,
      b,
    ]);
    expect(catalogRows(rows, allFolders, order)).toEqual([tip, fixture, b, a]);
    expect(tip.folder).toBe(drill);
  });
  it('builds direct sibling controls and guards site roots, cross-list drops and read-only views', () => {
    const order = view();
    const direct = branch(rows, order, 'Mill', false);
    expect(direct.folders.map((v) => v.key)).toEqual([keys[2], keys[1]]);
    expect(direct.instructions).toEqual([]);
    const [one, two] = direct.folders;
    expect(positionChange(order, one, two)).toEqual({
      snapshot: first.directory_order.snapshot,
      item: one.key,
      action: 'after',
      anchor: two.key,
    });
    expect(positionChange(order, two, one)?.action).toBe('before');
    expect(positionChange(order, two)?.action).toBe('promote');
    expect(positionChange(order, one, one)).toBeUndefined();
    expect(positionChange(order, branch(rows, order, 'Mill', true).folders[0])).toBeUndefined();
    const [item, later] = branch(rows, order, rack, false).instructions;
    expect(item.key).toBe('B');
    expect(positionChange(order, item)).toBeUndefined();
    expect(positionChange(order, item, two)).toBeUndefined();
    expect(
      positionChange(order, item, branch(rows, order, drill, false).instructions[0]),
    ).toBeUndefined();
    expect(positionChange({ ...order, snapshot: undefined }, item, later)).toBeUndefined();
  });
  it('rejects mismatched pages before an edit or print and accepts a server without ordering', () => {
    const start = () => appendOrder(undefined, first, 0);
    for (const patch of [
      { snapshot: 'f'.repeat(64) },
      { paths: { ...second.directory_order.paths, [keys[1]]: 'New' } },
      { positions: { ...second.directory_order.positions, B: 1 } },
    ]) {
      expect(() =>
        appendOrder(
          start(),
          { ...second, directory_order: { ...second.directory_order, ...patch } },
          2,
        ),
      ).toThrow(/library changed/);
    }
    expect(() => appendOrder(start(), { ...second, directory_order: undefined }, 2)).toThrow(
      /library changed/,
    );
    expect(appendOrder(undefined, { items: [] }, 0)).toBeUndefined();
  });
});
