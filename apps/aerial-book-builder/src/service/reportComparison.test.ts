import { expect, it } from 'vitest';
import { compareReports, type SavedReport } from './reportComparison';
import { tableJob } from './reportTestFixtures';
import { readReportSnapshot, type ReportReference } from './reportProtocol';

const row = tableJob().table!.items[0];
function saved(parts: string[]): SavedReport {
  return {
    table_id: 'b'.repeat(64),
    scope: { sales_order: ['SO1', 'SO2'], aerials: [], unit_types: ['aerial', 'kit'] },
    root_parts: ['ROOT'],
    filter_needs_only: true,
    filter_search: '',
    filter_types: ['WELD', 'FAB'],
    items: parts.map((part_number) => ({ ...row, part_number })),
  };
}

it('compares visible rows by part, ignoring scope order and preserving both originals', () => {
  const left = saved(['A', 'B', 'OLD-1', 'OLD-2']);
  const right = saved(['B', 'C', 'D', 'E', 'A']);
  right.table_id = 'c'.repeat(64);
  right.scope.sales_order?.reverse();
  right.scope.unit_types?.reverse();
  right.filter_types.reverse();
  right.items[0].net_needed = 4.1;
  right.items[4].on_hand = -2;
  const before = structuredClone([left, right]);
  const diff = compareReports(left, right);
  expect(diff.sameScope).toBe(true);
  expect(diff.filters).toEqual([]);
  expect(diff.added.map((row) => row.part_number)).toEqual(['C', 'D', 'E']);
  expect(diff.removed.map((row) => row.part_number)).toEqual(['OLD-1', 'OLD-2']);
  expect(diff.changed.map((row) => row.after.part_number)).toEqual(['A', 'B']);
  expect(diff.changed[1].delta.net_needed).toBe('0.1');
  expect([left, right]).toEqual(before);
});

it('flags membership filters, including missing historical search text, before comparing totals', () => {
  const left = saved(['A']);
  const right = saved([]);
  right.filter_needs_only = false;
  right.filter_search = null;
  right.filter_types = [];
  const diff = compareReports(left, right);
  expect(diff.filters).toEqual([
    'Needs manufacturing only',
    'Part types',
    'Search text unavailable',
  ]);
  expect(diff.removed).toHaveLength(1);
});

it('shows scope differences instead of reporting selection changes as added assemblies', () => {
  const left = saved(['A']);
  const right = saved(['B']);
  right.scope.sales_order = ['SO1'];
  const diff = compareReports(left, right);
  expect(diff.sameScope).toBe(false);
  expect(diff.added).toEqual([]);
  expect(diff.removed).toEqual([]);
  expect(diff.changed).toEqual([]);
});

it('flags a different membership on the same table and a changed root population', () => {
  const left = saved(['A']);
  const right = saved(['B']);
  right.root_parts = ['NEW'];
  const diff = compareReports(left, right);
  expect(diff.sameScope).toBe(true);
  expect(diff.rootsChanged).toBe(true);
  expect(diff.filters).toContain('Selected rows');
});

it('accepts only the requested, completed table and rejects a second set of rows', () => {
  const { table, reviewed: _review, pdf: _pdf, contract: _contract, ...receipt } = tableJob();
  const reference: ReportReference = {
    ...receipt,
    version: 1,
    at: '2026-11-04T13:00:00Z',
    table_request: null,
    preparation_id: null,
    visible_count: null,
    scope_label: 'Test',
  };
  const snapshot = { ...saved([]), items: null, filter_types: [], filter_needs_only: false };
  const job = { ...tableJob(), snapshot };
  expect(readReportSnapshot(job, reference).items).toEqual(table!.items);
  expect(() => readReportSnapshot({ ...job, snapshot: saved(['OUTSIDE']) }, reference)).toThrow();
  expect(() =>
    readReportSnapshot({ ...job, snapshot: { ...snapshot, root_parts: ['OTHER'] } }, reference),
  ).toThrow();
  expect(() => readReportSnapshot({ ...job, generation_id: 'e'.repeat(64) }, reference)).toThrow();
  expect(() =>
    readReportSnapshot(
      { ...job, context: { ...job.context, actor_sid: 'S-1-5-21-1-2-3-1002' } },
      reference,
    ),
  ).toThrow();
});
