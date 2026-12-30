import { expect, it } from 'vitest';
import {
  editableReport,
  formatReportEntries,
  reportRows,
  reportScope,
  reportTotals,
  reportTypes,
} from './reportRows';
import { validReportIntent } from './reportProtocol';
import { tableIntent, tableJob } from './reportTestFixtures';

it('keeps Sales Order identities and canonicalizes explicit roots without duplicate picks', () => {
  expect(reportScope('sales', ' 00123,SO2\n00123 ', [])).toEqual({
    sales_order: ['00123', 'SO2'],
    aerials: [],
    unit_types: [],
  });
  expect(reportScope('sales', ['SO,012', '00123', 'SO,012'], []).sales_order).toEqual([
    'SO,012',
    '00123',
  ]);
  expect(reportScope('roots', 'root-a, ROOT-A\nroot-b', ['aerial'])).toEqual({
    sales_order: [],
    aerials: ['ROOT-A', 'ROOT-B'],
    unit_types: ['aerial'],
  });
});
it.each([
  '',
  '\t',
  'A\tB',
  'A'.repeat(257),
  Array.from({ length: 501 }, (_, index) => `SO${index}`).join(','),
])('rejects invalid scope before command creation %#', (text) =>
  expect(() => reportScope('sales', text, [])).toThrow(),
);
it('filters full-population rows without recomputing quantities or changing input', () => {
  const base = tableJob().table!.items[0];
  const rows = [
    base,
    { ...base, part_number: 'OTHER', net_needed: 0 },
    { ...base, part_number: 'THIRD', ticket_type: 'Weld', net_needed: -2 },
  ];
  const before = structuredClone(rows);
  expect(reportRows(rows, 'part', true, ['Fab'])).toEqual([base]);
  expect(reportRows(rows, '', false, []).map((row) => row.part_number)).toEqual([
    'COMP',
    'OTHER',
    'THIRD',
  ]);
  expect(reportRows(rows, 'no match', true, [])).toEqual([]);
  expect(rows).toEqual(before);
  expect(reportRows(rows, '', true, [])[0]).toBe(base);
});
it('adds the exact quantities of filtered rows, including small fractional material', () => {
  const base = tableJob().table!.items[0];
  const rows = [
    { ...base, qty_required: 0.1, on_hand: -0.4, net_needed: 0.0000001 },
    { ...base, qty_required: 0.2, on_hand: 0.1, net_needed: 0.0000002 },
    { ...base, qty_required: 8, on_hand: 2, net_needed: 0 },
  ];
  expect(reportTotals(reportRows(rows, '', true, []))).toEqual({
    required: '0.3',
    onHand: '-0.3',
    toMake: '0.0000003',
  });
  expect(reportTotals([])).toEqual({ required: '0', onHand: '0', toMake: '0' });
});

it('captures every matching row across display pages', () => {
  const base = tableJob().table!.items[0];
  const rows = Array.from({ length: 451 }, (_, index) => ({
    ...base,
    part_number: `PART${index}`,
  }));
  expect(reportRows(rows, '', true, []).map((row) => row.part_number)).toHaveLength(451);
});

it('round trips picked and saved Report identifiers through ordinary text edits without splitting an order', () => {
  const names = ['0012', 'SO,2', 'ABC"7', '"XL"', 'A,B"C', 'A/B', '\u{10400}'.repeat(256)];
  for (const mode of ['sales', 'roots'] as const) {
    for (const first of names)
      for (const second of names) {
        const selected = [first, second, first];
        const before = reportScope(mode, selected, ['kit', 'decal']);
        const request = { ...tableIntent, ...before };
        expect(validReportIntent(request)).toBe(true);
        const saved = JSON.stringify(request);
        const edit = editableReport(request)!;
        expect(edit.mode).toBe(mode);
        expect(reportScope(mode, edit.text, edit.types)).toEqual(before);
        const updated = reportScope(mode, formatReportEntries(selected) + '\n0045', edit.types);
        expect(updated[mode === 'sales' ? 'sales_order' : 'aerials']).toEqual([
          ...new Set([...selected, '0045']),
        ]);
        expect(JSON.stringify(request)).toBe(saved);
      }
  }
  expect(editableReport({ ...tableIntent, sales_order: ['A'], aerials: ['B'] })).toBeNull();
  for (const incomplete of ['"SO,1', '"A"unexpected', '"A" "B"']) {
    expect(() => reportScope('sales', incomplete, [])).toThrow();
  }
});

it('preserves all filtered quantities across page boundaries and equivalent Report type spellings', () => {
  const base = tableJob().table!.items[0];
  const kinds = ['Fab', 'FAB', 'SUB_ASSEMBLY', 'Sub Assembly', 'SAW'];
  const canonical = ['FAB', 'FAB', 'SUB ASSEMBLY', 'SUB ASSEMBLY', 'SAW'];
  for (const size of [0, 1, 199, 200, 201, 400, 401]) {
    const items = Array.from({ length: size }, (_, i) => ({
      ...base,
      part_number: 'R' + i,
      description: i % 2 ? 'Blue' : 'Red',
      ticket_type: kinds[i % 5],
      qty_required: (i + 1) / 100,
      on_hand: ((i % 7) - 4) / 100,
      net_needed: (i % 3) / 100,
    }));
    const initial = structuredClone(items);
    if (size >= 5) expect(reportTypes(items)).toEqual(['Fab', 'SAW', 'SUB_ASSEMBLY']);
    for (const types of [[], ['fab'], ['SUB ASSEMBLY'], ['FAB', 'SAW']]) {
      const selected = new Set(types.map((t) => t.toUpperCase()));
      for (const needs of [false, true])
        for (const search of ['', 'blue', 'red', 'none']) {
          const indices = Array.from({ length: size }, (_, i) => i).filter(
            (i) =>
              (!needs || i % 3 !== 0) &&
              (!types.length || selected.has(canonical[i % 5])) &&
              (!search || search === (i % 2 ? 'blue' : 'red')),
          );
          const matches = reportRows(items, search, needs, types);
          expect(matches.map((row) => row.part_number)).toEqual(indices.map((i) => 'R' + i));
          const totals = reportTotals(matches);
          const sum = (field: (index: number) => number) =>
            String(indices.reduce((total, i) => total + field(i), 0) / 100);
          expect(totals).toEqual({
            required: sum((i) => i + 1),
            onHand: sum((i) => (i % 7) - 4),
            toMake: sum((i) => i % 3),
          });
        }
    }
    expect(items).toEqual(initial);
  }
});
