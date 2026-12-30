import { describe, expect, it, vi } from 'vitest';
import {
  approvalChanges,
  categoryProblem,
  filterDescription,
  groupedQuery,
  nextLabel,
  organizationFor,
  responseProgress,
  statusGroups,
  thumbnailQueue,
  type LibraryDetail,
  type LibraryPage,
} from './controlledLibrary';
import { evidenceWorkbook, libraryWorkbook } from './controlledExcel';
import type { ControlledClient } from './controlledClient';

const actor = { sid: 'A', name: 'Reviewer', at: '2026-12-25T03:41:00Z' };
const context = { actor_sid: 'A', instance_id: '11111111-1111-4111-8111-111111111111' };
const template: LibraryDetail = {
  contract: 'companion-v1',
  context,
  publication: {
    code: 'QA-25',
    kind: 'form',
    label: 'A',
    title: 'Plate',
    approved: actor,
    reason: 'New',
    scope: { part: 'FAB-042' },
    status: 'superseded',
    revision: '1',
    latest_revision: '2',
    latest_label: 'B',
    withdrawn: null,
    withdrawal_reason: null,
  },
  link: null,
  entry: null,
  definition: {
    fields: [
      {
        key: 'a',
        label: 'Width',
        kind: 'measurement',
        minimum: '1.20',
        unit: 'mm',
        required: true,
      },
      { key: 'b', label: 'Side', kind: 'choice', choices: ['Left', 'Right'], required: true },
      { key: 'c', label: 'Gauge', kind: 'text', required: false },
    ],
    instructions: 'Read before welding.',
    file: null,
    pages: null,
    source: null,
    reference: null,
  },
};

describe('Approvals and responses', () => {
  it('keeps revision naming explicit beyond a safe suggestion', () => {
    expect(nextLabel()).toBe('A');
    expect(nextLabel('B')).toBe('C');
    expect(nextLabel('R009')).toBe('R010');
    expect(nextLabel('099')).toBe('100');
    expect(nextLabel('Z')).toBe('');
    expect(nextLabel('FINAL')).toBe('');
    expect(nextLabel('9'.repeat(20))).toBe('');
  });
  it('trims folder and tag names without treating a label as permission', () => {
    expect(organizationFor(' Final ', ' Line 1, Gauge , ', '2026-12-25')).toEqual({
      folder: 'Final',
      tags: ['Line 1', 'Gauge'],
      review_on: '2026-12-25',
    });
    expect(organizationFor('  ', ' , ', '')).toBeUndefined();
    expect(categoryProblem({ tags: ['LEFT', 'left'] })).toContain('once');
    expect(categoryProblem({ tags: ['a'.repeat(37)] })).toContain('36');
    expect(categoryProblem({ folder: 'Area/bench' })).toContain('folder');
    expect(categoryProblem({ folder: 'https://example.invalid' })).toBeTruthy();
    expect(categoryProblem({ tags: ['password=test'] })).toBeTruthy();
    expect(categoryProblem({ review_on: '2025-02-29' })).toBeTruthy();
  });
  it('compares stable field keys, order, instructions, limits, choices, removal, addition and exact scope', () => {
    const [width, side] = template.definition.fields;
    const next: LibraryDetail = {
      ...template,
      publication: {
        ...template.publication,
        label: 'B',
        revision: '2',
        status: 'current',
        scope: { ...template.publication.scope, operation: '2 · Finish' },
      },
      definition: {
        ...template.definition,
        instructions: 'Check after welding.',
        fields: [
          { ...side, choices: ['Left', 'Right', 'Both'] },
          { ...width, label: 'New width', minimum: '1.30', hint: 'Outer face' },
          { key: 'd', kind: 'pass_fail', required: true, label: 'Surface' },
        ],
      },
    };
    const differences = approvalChanges(template, next);
    expect(differences.filter((item) => item.changed).map((item) => item.name)).toEqual(
      expect.arrayContaining(['Operation', 'Instructions', 'Width', 'Side', 'Gauge', 'Surface']),
    );
    expect(differences.find((item) => item.name === 'Gauge')?.after).toBe('');
    const updated = differences.find((item) => item.name === 'Width');
    expect(updated?.before).toContain('1.20');
    expect(updated?.after).toContain('1.30');
    expect(updated?.after).toContain('Outer face');
    expect(updated?.after).toContain('2.');
    expect(approvalChanges(template, template).every((item) => !item.changed)).toBe(true);
  });
  it('checks every required reading and signoff, with no guessed numeric values', () => {
    const fields = [
      ...template.definition.fields,
      { key: 'proof', label: 'Checked', kind: 'signoff' as const, required: true },
    ];
    const progress = responseProgress(fields, { a: '1.1 ', b: 'Right', proof: false });
    expect(progress.missing.map((f) => f.key)).toEqual(['proof']);
    expect(progress.exceptions.map((f) => f.key)).toEqual(['a']);
    expect(progress.required).toBe(3);
    expect(
      responseProgress(fields, { a: '  ', b: 'Right', proof: true }).missing.map((f) => f.key),
    ).toEqual(['a']);
    expect(
      responseProgress(fields, { a: '3.x', b: 'Right', proof: true }).invalid.map((f) => f.key),
    ).toEqual(['a']);
  });
  it('uses only status groups that the current view can explain', () => {
    expect(statusGroups({ view: 'links' }, true).map((g) => g.label)).toEqual([
      'All',
      'Open',
      'Completed',
      'Exceptions',
      'Needs review',
    ]);
    expect(statusGroups({ view: 'catalog' }, false).map((g) => g.label)).not.toContain(
      'Superseded',
    );
    expect(
      statusGroups({ view: 'catalog', all_revisions: true }, false).map((g) => g.label),
    ).toContain('Superseded');
  });
  it('keeps the job and filters while switching between work and revision groups', () => {
    const issued = {
      view: 'links' as const,
      code: 'QA-25',
      revision: '1',
      offset: 30,
      scope: { job: 'WO-15' },
      folder: '',
      tag: 'Gauge',
      stage: 'draft' as const,
      status: 'open' as const,
      search: 'bracket',
    };
    const held = groupedQuery(issued, 'withdrawn');
    expect(held).toEqual({ ...issued, offset: 0, status: undefined, state: 'withdrawn' });
    expect(groupedQuery(held, 'review')).toEqual({
      ...issued,
      offset: 0,
      state: undefined,
      status: 'review',
    });
    expect(filterDescription(held)).toBe('Unfiled · Tag Gauge · Draft');
  });
  it('advances the preview queue after an unreadable original', async () => {
    const queue = thumbnailQueue();
    const events: string[] = [];
    const failed = queue(async () => {
      events.push('first');
      await Promise.resolve();
      events.push('failed');
      throw new Error('Cannot show this page');
    });
    const next = queue(async () => {
      events.push('second');
    });
    await expect(failed).rejects.toThrow('Cannot show this page');
    await next;
    expect(events).toEqual(['first', 'failed', 'second']);
  });
});

describe('Workbook uses authorized records', () => {
  const summary = {
    snapshot: '31',
    total: 31,
    counts: { all: 31 },
    folders: [],
    tags: [],
    more_folders: false,
    more_tags: false,
  };
  const page = (offset: number, snapshot = '31'): LibraryPage => ({
    contract: 'companion-v1',
    context,
    summary: { ...summary, snapshot },
    items: Array.from({ length: offset ? 1 : 30 }, (_, i) => ({
      ...template,
      publication: { ...template.publication, code: 'FI-' + (offset + i) },
    })),
    next_offset: offset ? null : 30,
  });
  it('exports all pages of the filter and stops on a changed result or duplicate row', async () => {
    const list = vi
      .fn<ControlledClient['list']>()
      .mockResolvedValueOnce(page(0))
      .mockResolvedValueOnce(page(30));
    const query = { view: 'catalog' as const, offset: 30, folder: 'Final' };
    const signal = new AbortController().signal;
    const book = await libraryWorkbook({ list, system: 'forms' }, query, summary, signal, vi.fn());
    expect(book.sheets[0].rows).toHaveLength(31);
    expect(book.sheets[0].rows[30]).toContain('FI-30');
    expect(list.mock.calls[0][0]).toMatchObject({
      offset: 0,
      folder: 'Final',
      include_summary: true,
      for_export: true,
    });
    list.mockResolvedValueOnce(page(0)).mockResolvedValueOnce(page(30, '32'));
    await expect(
      libraryWorkbook({ list, system: 'forms' }, query, summary, signal, vi.fn()),
    ).rejects.toThrow(/changed/i);
    list
      .mockResolvedValueOnce(page(0))
      .mockResolvedValueOnce({ ...page(30), items: [page(0).items[0]] });
    await expect(
      libraryWorkbook({ list, system: 'forms' }, query, summary, signal, vi.fn()),
    ).rejects.toThrow(/changed/i);
  });
  it('rejects oversized or stalled exports before opening a file dialog', async () => {
    const list = vi.fn<ControlledClient['list']>();
    const signal = new AbortController().signal;
    const client = { list, system: 'forms' as const };
    await expect(
      libraryWorkbook(client, { view: 'catalog' }, { ...summary, total: 10001 }, signal, vi.fn()),
    ).rejects.toThrow('10,000');
    expect(list).not.toHaveBeenCalled();
    list.mockResolvedValueOnce({ ...page(0), items: [], next_offset: 0 });
    await expect(
      libraryWorkbook(client, { view: 'catalog' }, summary, signal, vi.fn()),
    ).rejects.toThrow(/changed/i);
    const large = { ...summary, total: 9000 };
    const note = '測'.repeat(1000);
    list.mockImplementation(async ({ offset = 0 }) => ({
      ...page(0),
      summary: large,
      next_offset: (offset ?? 0) + 30,
      items: Array.from({ length: 30 }, (_, i) => ({
        ...template,
        publication: { ...template.publication, code: 'F' + ((offset ?? 0) + i), reason: note },
      })),
    }));
    await expect(
      libraryWorkbook(client, { view: 'catalog' }, large, signal, vi.fn()),
    ).rejects.toThrow('24 MiB');
    expect(list.mock.calls.length).toBeLessThan(300);
  });

  it('keeps signed history, exact decimal text, zero-padded serials and latest exceptions distinct', async () => {
    const link = {
      link_id: '11111111-1111-4111-8111-111111111111',
      scope: { serial: '0005', job: 'WO-15', operation: '20' },
      note: 'Right tab',
      version: '2',
      stage: 'correct' as const,
      issued: actor,
      updated: actor,
      exceptions: ['a'],
    };
    const earlier = {
      ...template,
      link,
      entry: {
        version: '1',
        recorded: actor,
        answers: [{ key: 'a', value: '1.3000' }],
        stage: 'complete' as const,
        note: '',
        reason: '',
        exceptions: [],
      },
    };
    const latest = {
      ...earlier,
      entry: {
        ...earlier.entry,
        stage: 'correct' as const,
        version: '2',
        reason: 'Read wrong scale',
        answers: [{ key: 'a', value: '1.000' }],
        note: 'Reinspect',
        exceptions: ['a'],
      },
    };
    const read = vi
      .fn<ControlledClient['read']>()
      .mockImplementation(async (target) => (target.version === '1' ? earlier : latest));
    const book = await evidenceWorkbook({ read }, earlier, new AbortController().signal, vi.fn());
    expect(read.mock.calls.every(([query]) => query.for_export)).toBe(true);
    expect(book.sheets[0].rows).toHaveLength(2);
    expect(book.sheets[0].rows[0]).toContain('0005');
    expect(book.sheets[0].rows[1]).toContain('Reinspect');
    expect(book.sheets[1].rows[0]).toContain('1.3000');
    expect(book.sheets[1].rows[3]).toContain('1.000');
    expect(book.sheets[1].rows[3]).toContain('Exception');
    expect(book.sheets[1].rows[0]).not.toContain('Exception');
  });
});
