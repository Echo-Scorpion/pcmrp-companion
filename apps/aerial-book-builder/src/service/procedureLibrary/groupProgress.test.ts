import { expect, it } from 'vitest';
import type { ProcedureSummary } from '../generated/types.gen';
import { LeanDraftCounts, type DraftBook } from '../leanDrafts';
import { emptyChange, selectionKey } from './catalog';
import { beginGroup, finishGroup, resumeGroup } from './groupProgress';

const rows = Array.from({ length: 500 }, (_, index) => ({
  procedure_id: 'P-' + (index + 1),
  revision: '1',
  status: 'approved',
})) as ProcedureSummary[];
const book = (): DraftBook => ({
  scope: 'review',
  values: new Map(),
  edits: new LeanDraftCounts(),
});
const keys = rows.map(selectionKey);
const group = { keys, eligible: keys.filter((_, i) => i !== 4), destination: 'West' };

it('resumes site copies only with both grants, in the original order and outside revision choices', () => {
  const store = book();
  const copy = { ...group, mode: 'copy' as const };
  const record = beginGroup(store, copy, { input: { prefix: 'W-' }, note: 'New area' });
  expect(store.edits?.snapshot()).toBe(1);
  record({ id: 'P-1', target: 'W-P-1', submitted: true, revision: '1', message: 'Saved' });
  const visible = resumeGroup(store, rows, ['West', 'East'])!;
  expect(visible.confirmed[0].target).toBe('W-P-1');
  expect(visible.remaining[0]).toBe(rows[1]);
  const restricted = resumeGroup(store, rows, ['East'])!;
  expect(restricted.unavailable).toBe(true);
  expect(restricted.remaining).toEqual([]);
  expect(restricted.confirmed).toEqual([]);
  expect(resumeGroup(store, rows.slice(1), ['West', 'East'])!.confirmed).toEqual([]);
  finishGroup(store, copy);
  expect(store.edits?.snapshot()).toBe(0);
  expect(store.values.size).toBe(0);
});

it('remembers confirmations and definitive skips across remounts and delayed replay', () => {
  const store = book();
  const record = beginGroup(store, group, { input: emptyChange, note: 'Move to West' });
  expect(resumeGroup(store, rows)?.remaining).toHaveLength(499);
  for (let index = 0; index < 50; index++) {
    if (index === 4) continue;
    record({ id: rows[index].procedure_id, submitted: true, revision: '2', message: 'Saved' });
  }
  record({ id: 'P-51', submitted: false, message: 'Conflict' });
  const after = resumeGroup(store, [...rows].reverse())!;
  expect(after.remaining).toEqual(rows.slice(51));
  expect(after.confirmed).toHaveLength(49);
  expect(store.edits?.snapshot()).toBe(1);
  const delayed = { id: 'P-52', submitted: true, revision: '2', message: 'Saved' };
  record(delayed);
  record(delayed);
  const restored = resumeGroup(store, rows)!;
  expect(restored.confirmed).toHaveLength(50);
  expect(restored.remaining).toEqual(rows.slice(52));
  expect(resumeGroup({ ...store, scope: 'another' }, rows)).toBeUndefined();
  finishGroup(store, group);
  expect(store.edits?.snapshot()).toBe(0);
  expect(resumeGroup(store, rows)).toBeUndefined();
  record(delayed);
  expect(resumeGroup(store, rows)).toBeUndefined();
});

it('never substitutes a newer revision, a restricted entry or a newly eligible row', () => {
  const store = book();
  const record = beginGroup(store, group, { input: emptyChange, note: 'Move to West' });
  record({ id: 'P-1', submitted: true, revision: '2', message: 'Saved' });
  const next = resumeGroup(store, [{ ...rows[1], revision: '4' }, rows[2], rows[4]])!;
  expect(next.remaining).toEqual([rows[2]]);
  expect(next.confirmed).toEqual([]);
  expect(next.unavailable).toBe(true);
  const later = beginGroup(store, group, {
    input: emptyChange,
    note: 'Move to West',
    outcomes: next.choices.outcomes,
  });
  record({ id: 'P-3', submitted: true, revision: '2', message: 'Obsolete callback' });
  expect(resumeGroup(store, rows)?.remaining).toContain(rows[2]);
  later({ id: 'P-3', submitted: true, revision: '2', message: 'Verified replay' });
  expect(resumeGroup(store, rows)?.remaining).not.toContain(rows[2]);
});
