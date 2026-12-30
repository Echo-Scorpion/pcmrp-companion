import { describe, expect, it } from 'vitest';
import type { ProcedureSummary } from '../generated/types.gen';
import {
  catalogRows,
  collectCatalog,
  foldersFor,
  proposedChanges,
  sameRows,
  emptyChange,
  selectedRows,
  scanDirectory,
  selectRange,
} from './catalog';

const a: ProcedureSummary = {
  procedure_id: 'JIG-001',
  title: 'Mount the fixture',
  part_number: '000012',
  station: 'Weld cell 2',
  revision: '3',
  changed_at: '2026-11-05T05:36:24Z',
  revision_note: 'Check the square.',
  languages: ['en', 'es'],
  status: 'approved',
  approvals: 2,
  signoffs: 2,
  operation: 'Fit',
  requires_reverification: true,
  folder: 'Production / Weld',
  tags: ['Fixtures', 'Night shift'],
  step_count: 4,
  review_on: '2027-02-01',
};
const b = {
  ...a,
  procedure_id: 'JIG-002',
  title: 'Lock the base',
  folder: 'Production / Weld / Jigs',
  tags: ['Fixtures'],
};
const c = { ...a, procedure_id: 'JIG-010', folder: null, tags: [] };
const revision = { ...a, revision: '4' };
const filters = { folder: null, tag: '', station: '', order: 'number' as const };
const next = {
  ...emptyChange,
  folder: 'Training / Fixtures',
  folderAction: 'set' as const,
  addTags: 'Setup, Fixtures',
  removeTags: 'Night shift',
};
describe('procedure library', () => {
  it('builds a nested folder tree, includes lower folders without prefix matches, and handles unfiled records', () => {
    const sibling = { ...c, folder: 'Production / Welding' };
    const rows = [sibling, b, a];
    expect(foldersFor(rows)).toEqual([
      { name: 'Production', count: 3, depth: 0, path: 'Production' },
      { name: 'Weld', count: 2, depth: 1, path: 'Production / Weld' },
      { name: 'Jigs', count: 1, depth: 2, path: 'Production / Weld / Jigs' },
      { name: 'Welding', count: 1, depth: 1, path: 'Production / Welding' },
    ]);
    expect(catalogRows(rows, { ...filters, folder: 'Production / Weld' })).toEqual([a, b]);
    expect(catalogRows(rows, { ...filters, tag: 'night SHIFT' })).toEqual([a]);
    expect(catalogRows([b, c, a], { ...filters, folder: '' })).toEqual([c]);
    expect(catalogRows([b, c, a], { ...filters, order: 'name' })).toEqual([b, a, c]);
    expect(catalogRows([b, c, a], { ...filters, station: 'Receiving' })).toEqual([]);
  });
  it('previews only requested fields, keeps old votes out of the new review and distinguishes unchanged records', () => {
    const plan = proposedChanges([a, b, c], next);
    expect(plan[0].fields).toEqual({ folder: 'Training / Fixtures', tags: ['Fixtures', 'Setup'] });
    expect(plan[0].changes.map((change) => [change.label, change.before, change.after])).toEqual([
      ['Folder', 'Production / Weld', 'Training / Fixtures'],
      ['Tags', 'Fixtures, Night shift', 'Fixtures, Setup'],
    ]);
    expect(plan[2].fields.tags).toEqual(['Setup', 'Fixtures']);
    expect(a.tags).toEqual(['Fixtures', 'Night shift']);
    const keep = { ...emptyChange, addTags: 'fixtures' };
    expect(proposedChanges([a, b], keep).every((e) => !e.changes.length)).toBe(true);
    expect(
      proposedChanges([a], { ...emptyChange, folderAction: 'remove', dateAction: 'remove' })[0]
        .fields,
    ).toEqual({ folder: null, review_on: null });
  });
  it('blocks ambiguous folder names, conflicting tags and invalid review dates before any write', () => {
    expect(() => proposedChanges([a], { ...next, folder: 'A//B' })).toThrow(/folder/i);
    expect(() => proposedChanges([a], { ...next, removeTags: 'SETUP' })).toThrow(/tag/i);
    expect(() => proposedChanges([a], { ...next, dateAction: 'set', date: '2027-02-29' })).toThrow(
      /date/i,
    );
    expect(() => proposedChanges([a], { ...next, dateAction: 'set', date: '1800-01-01' })).toThrow(
      /date/i,
    );
    const overflow = proposedChanges([b], { ...next, addTags: 'a,b,c,d,e,f,g,h' })[0];
    expect(overflow.problem).toMatch(/JIG-002/);
    expect(overflow.fields).toEqual({});
    const returned = proposedChanges([{ ...a, status: 'returned' }], next)[0];
    expect(returned.problem).toMatch(/approved/);
    expect(returned.fields).toEqual({});
  });
  it('uses only visible revisions for shift selection and never includes stale or hidden rows', () => {
    const rows = [a, b, c];
    const range = selectRange(rows, [], c, true, a.procedure_id);
    expect(selectedRows(rows, range)).toEqual(rows);
    expect(selectedRows([b], range)).toEqual([b]);
    expect(selectedRows([revision, c], range)).toEqual([c]);
    expect(selectedRows(rows, selectRange(rows, range, b, false, c.procedure_id))).toEqual([a]);
    expect(selectedRows(rows, selectRange(rows, range, b, false))).toEqual([a, c]);
  });
  it('recognizes only a complete folder or instruction request label', () => {
    expect(scanDirectory('  folder/ab012345678901234567 ')).toBe('FOLDER/AB012345678901234567');
    expect(scanDirectory('FOLDER/12345')).toBeUndefined();
    expect(scanDirectory('REQUEST/SOP')).toBe('REQUEST/SOP');
    expect(scanDirectory('SOP/INS-1')).toBeUndefined();
  });
  it('traverses pages, detects a moved row and refuses stale output', async () => {
    const read = async (offset: number) =>
      offset === 0 ? { items: [a, b], next_offset: 30 } : { items: [c], next_offset: null };
    const all = await collectCatalog(read, new AbortController().signal);
    expect(all).toEqual([a, b, c]);
    expect(sameRows(all, [b, a, c])).toBe(true);
    expect(sameRows(all, [b, revision, c])).toBe(false);
    expect(sameRows(all, [a, b])).toBe(false);
    await expect(
      collectCatalog(
        async (n) => (n ? { items: [a], next_offset: null } : read(0)),
        new AbortController().signal,
      ),
    ).rejects.toThrow(/changed/);
    await expect(
      collectCatalog(async () => ({ items: [b], next_offset: 0 }), new AbortController().signal),
    ).rejects.toThrow(/changed/);
  });
});
