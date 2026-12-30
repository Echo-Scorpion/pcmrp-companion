import { expect, it } from 'vitest';
import { quoteGroups, suggestQuoteSuppliers } from './quoteGroups';

const lines = ['001', '002', '003'].map((n) => ({
  part_number: n,
  description: n,
  quantity: '1',
  stock_unit: 'EA',
}));
const a = { supplier_id: 'A', name: 'Twin' },
  b = { supplier_id: 'B', name: 'Twin' },
  manual = { supplier_id: 'manual:SHOP', name: 'Shop' };
it('groups identical coverage for comparison while splitting partial coverage and preserving each part once per supplier', () => {
  const shared = { '001': [a, b], '002': [a, b], '003': [a] };
  expect(quoteGroups(lines, [a, b, manual], shared, { 'MANUAL:SHOP': ['003'] })).toEqual({
    groups: [
      { lines, suppliers: [a] },
      { lines: lines.slice(0, 2), suppliers: [b, manual] },
    ],
    empty: [],
    missing: [],
  });
  expect(quoteGroups(lines, [b], shared, {}).missing).toEqual(lines.slice(2));
  expect(quoteGroups(lines, [b], shared, { B: ['001', '002'] }).empty).toEqual([b]);
});

it('reserves coverage for every eligible part before filling the remaining slots with competitors', () => {
  const many = Array.from({ length: 25 }, (_, i) => ({
    supplier_id: 'X' + i,
    name: 'Alternative',
  }));
  const options = { '001': many, '002': [a, b], '003': [b] };
  const selected = suggestQuoteSuppliers([], ['001', '002', '003'], options, new Set(), {});
  expect(selected).toHaveLength(25);
  expect(selected).toContain(b);
  expect(quoteGroups(lines, selected, options, {})).toMatchObject({ missing: [], empty: [] });
});

it('keeps explicit recipients and respects removals and line exclusions when suggesting suppliers', () => {
  const options = { '001': [a, b], '002': [a, b], '003': [b] };
  const removed = new Set(['B']);
  const excluded = { A: ['002'] };
  const selected = suggestQuoteSuppliers(
    [manual, a],
    ['001', '002', '003'],
    options,
    removed,
    excluded,
  );
  expect(selected).toEqual([manual, a]);
  expect(quoteGroups(lines, selected, options, excluded).groups).toEqual([
    { suppliers: [manual], lines },
    { suppliers: [a], lines: lines.slice(0, 1) },
  ]);
});
