import { afterEach, expect, it, vi } from 'vitest';
import type { BookUnit, BookUnits } from './generated/types.gen';
import { addDraft, assigned, draftIssue, readDrafts, targetFor } from './bookDraftRevision';
import { notesKey, reviewUnit } from './bookPreferences';

const checklist = {
  name: 'Common checklist',
  sha256: 'a'.repeat(64),
  audit_sha256: 'b'.repeat(64),
};
const unit: BookUnit = {
  packet: 1,
  part_number: 'UTLN-TEST',
  sales_order: 'SO1',
  unit_type: 'aerial',
  family: 'UTLN',
  sections: ['cover', 'checklist'],
  defaults: ['cover', 'checklist', 'shipout'],
  checklist,
};
const evidence: BookUnits = {
  kind: 'units',
  total: 1,
  units: [unit],
  work_orders: ['FAB'],
  default_work_orders: ['FAB', 'WELD'],
  shipout_types: ['KIT'],
  default_shipout_types: ['KIT', 'MISC'],
};

afterEach(() => vi.unstubAllGlobals());

it('separates matching source bytes from the exact assigned family and its audit revision', () => {
  const targets = [targetFor(unit)];
  expect(assigned(targets, unit)).toBe(true);
  expect(assigned(targets, { ...unit, family: 'UVI' })).toBe(false);
  expect(assigned(targets, { ...unit, unit_type: 'kit' })).toBe(false);
  expect(assigned(targets, { ...unit, checklist: { ...checklist, sha256: 'd'.repeat(64) } })).toBe(
    false,
  );
  expect(assigned(targets, { ...unit, checklist: { ...checklist, audit_sha256: null } })).toBe(
    false,
  );
  expect(assigned(targets, { ...unit, checklist: null })).toBe(false);
});

it('does not carry a section exception to another Book, unit or personal reference', () => {
  const id = 'a'.repeat(32);
  const row = reviewUnit(unit, evidence, id, null);
  expect(row.changes).toEqual(['Missing Shipout', 'Missing Work Order type WELD']);
  const notes = { usual: [], exceptions: [{ unit: row.key, reason: 'Included with the kit' }] };
  expect(reviewUnit(unit, evidence, id, notes).saved).toBe('Included with the kit');
  expect(reviewUnit(unit, evidence, 'b'.repeat(32), notes).saved).toBeUndefined();
  expect(reviewUnit({ ...unit, packet: 2 }, evidence, id, notes).saved).toBeUndefined();
  const own = { ...notes, usual: [row.selected] };
  expect(reviewUnit(unit, evidence, id, own).saved).toBeUndefined();
  expect(reviewUnit(unit, evidence, id, own).changes).toEqual([]);
  expect(reviewUnit({ ...unit, family: 'UVI' }, evidence, id, own).changes).toEqual(row.changes);
  const withShipout = { ...unit, sections: unit.defaults };
  expect(reviewUnit(withShipout, evidence, id, null).changes).toContain(
    'Missing Shipout type MISC',
  );
});

it('keeps local versions immutable and isolated by actor, and preserves unreadable settings', async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    length: 0,
  });
  vi.stubGlobal('navigator', {
    locks: { request: async (_key: string, action: () => unknown) => action() },
  });
  const context = { actor_sid: 'operator-a', instance_id: 'instance' };
  const base = notesKey(context, 'checklists');
  const saved = { revision: 'D1', checks: ['Proposed check'], targets: [targetFor(unit)] };
  await addDraft(base, saved);
  await expect(
    addDraft(base, { ...saved, revision: 'd1', checks: ['Changed check'] }),
  ).rejects.toThrow();
  expect(draftIssue('d1', ['New check'], [saved])).toContain('new revision');
  expect(readDrafts(base)).toEqual([saved]);
  expect(readDrafts(notesKey({ ...context, actor_sid: 'operator-b' }, 'checklists'))).toEqual([]);
  expect(readDrafts(notesKey({ ...context, instance_id: 'other' }, 'checklists'))).toEqual([]);
  stored.set(base, 'broken');
  expect(readDrafts(base)).toBeNull();
  await expect(addDraft(base, saved)).rejects.toThrow();
  expect(stored.get(base)).toBe('broken');
});
