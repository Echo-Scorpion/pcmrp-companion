import { expect, test } from 'vitest';
import type { EngineeringBom, StructuralLine } from './generated/types.gen';
import {
  currentSelection,
  firstLineIssue,
  retainedBranches,
  revealBomLine,
  withoutDescendants,
  type BranchView,
} from './bomEditorPaths';
import { editableLines, visibleLines, type EditableLine } from './engineeringBomLines';

const root = { parent_part_number: 'AERIAL', source_revision: 'R1' };
const makeLine = (id: string, part: string) => ({
  line_id: id,
  part_number: part,
  description: part,
  item_number: '10',
  reference: 'Both marks align',
  effective_from: null,
  effective_to: null,
  quantity: 1,
  unit: 'EA',
  has_children: part === 'SUB',
});
const parentRows = (count: number) =>
  editableLines(Array.from({ length: count }, (_, n) => makeLine('root' + n, 'SUB')));
const child: EngineeringBom = {
  parent_part_number: 'SUB',
  description: 'Shared',
  source_revision: 'R2',
  source_fingerprint: 'v2',
  draft: null,
  source_lines: [makeLine('left', 'PIN'), makeLine('right', 'PIN')],
};
function view(): BranchView {
  return { expanded: new Set(), draftBranches: new Set(), branches: new Map() };
}
function row(ordinal: number, n?: number): StructuralLine {
  const selected = n === undefined ? undefined : child.source_lines[n];
  const position = n === undefined ? ordinal + 1 : n + 1;
  return {
    item_number: '10',
    reference: 'Both marks align',
    effective_from: null,
    effective_to: null,
    unit: 'EA',
    extended: 1,
    quantity: 1,
    description: 'Shared',
    category: '',
    position,
    revision: selected ? 'R2' : 'R1',
    part_number: selected ? 'PIN' : 'SUB',
    position_path: selected ? [ordinal + 1, position] : [ordinal + 1],
    occurrence_path: ['root' + ordinal, ...(selected ? [selected.line_id] : [])],
    path: ['AERIAL', 'SUB', ...(selected ? ['PIN'] : [])],
  };
}

test('Show line selects the exact child even when every visible part number is repeated', async () => {
  for (let count = 1; count <= 8; count++) {
    const rows = parentRows(count);
    const report = rows.flatMap((_, i) => [row(i), row(i, 0), row(i, 1)]);
    for (const hit of report) {
      const current = view();
      const calls: string[] = [];
      const result = await revealBomLine(
        root,
        rows,
        current,
        [],
        report,
        hit,
        async (part) => {
          calls.push(part);
          return child;
        },
        new AbortController().signal,
      );
      expect(result.entry.positions).toEqual(hit.position_path);
      expect(result.entry.key).toBe('/' + hit.occurrence_path.join('/'));
      expect(result.entry.path).toEqual(hit.path);
      expect(calls).toEqual(hit.position_path.length === 2 ? ['SUB'] : []);
      expect([...result.expanded]).toEqual(calls.length ? ['/' + hit.occurrence_path[0]] : []);
      expect(current).toEqual(view());
    }
  }
});

test('a missing, duplicated, stale or cancelled search result cannot reveal a different line', async () => {
  const rows = parentRows(2);
  const selected = row(1, 1);
  const direct = row(1);
  const stale = [
    { quantity: 2 },
    { reference: 'Replaced' },
    { unit: 'BOX' },
    { item_number: '20' },
    { position: 1 },
    { part_number: 'RING' },
    { revision: 'old' },
    { effective_to: '2028-08-01' },
    { effective_from: '2026-01-01' },
    { path: ['AERIAL', 'OTHER', 'PIN'] },
    { occurrence_path: ['root1', 'left'] },
    { position_path: [1, 2] },
  ];
  for (const [ancestors, hit] of [
    ...stale.map((changes) => [[direct], { ...selected, ...changes }] as const),
    [[], selected] as const,
    [[direct, direct], selected] as const,
    [[direct, selected], selected] as const,
  ]) {
    const current = view();
    await expect(
      revealBomLine(
        root,
        rows,
        current,
        [],
        [...ancestors, hit],
        hit,
        async () => child,
        new AbortController().signal,
      ),
    ).rejects.toThrow('path changed');
    expect(current).toEqual(view());
  }
  for (const phase of ['before', 'during']) {
    const c = new AbortController();
    const current = view();
    let reads = 0;
    if (phase === 'before') c.abort();
    await expect(
      revealBomLine(
        root,
        rows,
        current,
        [],
        [direct, selected],
        selected,
        async () => {
          reads++;
          c.abort();
          return child;
        },
        c.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(reads).toBe(phase === 'during' ? 1 : 0);
    expect(current).toEqual(view());
  }
});

test('moves keep occurrence identity while removal or replacement retires precisely its descendants', () => {
  const before = parentRows(12);
  const kids = {
    status: 'ready' as const,
    sourceRevision: 'R2',
    lines: editableLines(child.source_lines),
  };
  const keys = new Set(
    before.flatMap((line) => ['/' + line.line_id, '/' + line.line_id + '/left']),
  );
  const visible = visibleLines('AERIAL', before, keys, new Map([['SUB', kids]]));
  const moved = [...before].reverse();
  for (const [index, parent] of before.entries()) {
    const prefix = '/' + parent.line_id;
    const descendant = visible.find((r) => r.key === prefix + '/left')!;
    expect(currentSelection('AERIAL', moved, descendant)?.positions).toEqual([
      before.length - index,
      1,
    ]);
    expect(retainedBranches(before, moved, keys)).toBe(keys);
    expect(withoutDescendants(keys, prefix)).toEqual(
      new Set([...keys].filter((k) => k !== prefix + '/left')),
    );
    for (const after of [
      before.filter((l) => l !== parent),
      before.map((l) => (l === parent ? { ...l, part_number: 'OTHER' } : l)),
    ]) {
      expect(currentSelection('AERIAL', after, descendant)).toBeNull();
      expect(retainedBranches(before, after, keys)).toEqual(
        new Set([...keys].filter((k) => k !== prefix && k !== prefix + '/left')),
      );
    }
  }
});

test('invalid quantity and date navigation stops at the first user-correctable row after a reorder', () => {
  const rows = parentRows(5);
  const saved = new Map(rows.map((l) => [l.line_id, l]));
  for (const [a, first] of rows.entries())
    for (const [b, second] of rows.entries()) {
      const edits: EditableLine[] = rows.map((l) => ({
        ...l,
        ...(l === first ? { quantity: '1e-324' } : {}),
        ...(l === second ? { effective_from: '2027-01-01', effective_to: '2026-01-01' } : {}),
      }));
      for (const reversed of [false, true]) {
        const result = firstLineIssue(reversed ? [...edits].reverse() : edits, saved);
        const left = reversed ? rows.length - a : a + 1;
        const right = reversed ? rows.length - b : b + 1;
        expect(result?.ordinal).toBe(Math.min(left, right));
        expect(result?.field).toBe(left <= right ? 'quantity' : 'dates');
      }
    }
});
