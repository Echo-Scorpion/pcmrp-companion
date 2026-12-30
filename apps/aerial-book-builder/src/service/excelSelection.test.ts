import { expect, it } from 'vitest';
import { selectWorkbook, matchingRows, contextSheet } from './excelSelection';
import type { ExcelWorkbook } from './excelWorkbook';

const tree = {
  name: 'BOM tree',
  columns: ['Part number', 'Usage per parent', 'Unit', 'Extended', 'Review', 'Path', 'Part type'],
  rows: [
    ['0001', 1, 'EA', 3, '', '1 · R › A', 'FAB'],
    ['0001', 1, 'EA', -2, '', '2 · R › A', 'FAB'],
    ['0001', 0.2, 'FT', '0.200000000000000012', '', '2.1 · R › A › A1', 'FAB'],
    ['0001', 0.1, 'FT', 0.1, '', '3 · R › A1', 'FAB'],
    ['0001', 7, '', 12, 'Missing stock unit', '4 · R › A', 'FAB'],
    ['R', 1, 'EA', 99, 'Cycle', '5.1 · R › B › R', 'FAB'],
    ['0001', 1, 'EA', 800, 'Check saved unit', '6 · R › A', 'FAB'],
  ],
};
const parts = {
  name: 'Inventory',
  columns: ['Part Number', 'Stock unit', 'Stores', 'Type'],
  rows: [
    ['001', 'EA', 0.2, 'Weld'],
    ['002', 'EA', 0.1, 'Weld'],
    ['003', 'FT', 2, 'Steel'],
  ],
};
const selection = {
  name: 'Selection',
  columns: ['Field', 'Value'],
  rows: [
    ['Parts', 3],
    ['Search', 'FAB'],
  ],
};
const book: ExcelWorkbook = { name: 'Inventory', sheets: [parts, selection] };

it('previews exactly the chosen rows and columns across the full result without modifying the source', () => {
  const before = structuredClone(book);
  const selected = selectWorkbook(book, {
    Inventory: { search: 'wElD', field: 3, columns: [0, 2] },
  });
  expect(selected.data.sheets[0]).toEqual({
    name: 'Inventory',
    columns: ['Part Number', 'Stores'],
    rows: [
      ['001', 0.2],
      ['002', 0.1],
    ],
  });
  expect(selected.data.sheets[1].rows).toContainEqual(['Parts', 2]);
  expect(selected.data.sheets[1].rows).toContainEqual(['Search', 'FAB']);
  expect(selected.problem).toBeNull();
  expect(book).toEqual(before);
  expect(selectWorkbook(book, { Inventory: { search: 'none' } }).problem).toMatch(/row/i);
  expect(selectWorkbook(book, { Inventory: { columns: [] } }).problem).toMatch(/column/i);
  expect(selectWorkbook(book, { Inventory: { picked: new Set() } }).problem).toMatch(/row/i);
  expect(selectWorkbook(book, { Inventory: { include: false } }).problem).toMatch(/sheet/i);
});

it('picks by occurrence across searches, preserving input order and keeping unknown or affected units out of totals', () => {
  const full = { name: 'BOM', sheets: [tree, { ...selection, name: 'Assembly' }] };
  expect(matchingRows(tree, { filter: 'negative' })).toEqual([1]);
  expect(matchingRows(tree, { filter: 'review' })).toEqual([4, 5, 6]);
  expect(matchingRows(tree, { filter: 'branch', branch: '2' })).toEqual([1, 2]);
  expect(matchingRows(tree, { filter: 'branch', branch: '2.1' })).toEqual([2]);
  expect(matchingRows(tree, { filter: 'branch', branch: '' })).toEqual([]);
  const other = { ...tree, rows: [...tree.rows, ['x', 1, 'EA', 1, '', '21 · R › A', 'FAB']] };
  expect(matchingRows(other, { filter: 'branch', branch: '2' })).toEqual([1, 2]);
  const result = selectWorkbook(
    full,
    { 'BOM tree': { search: 'not a part', picked: new Set([5, 2, 0, 3, 6, 4, 1]) } },
    true,
  );
  expect(result.data.sheets[0].rows).toEqual(tree.rows);
  expect(result.data.sheets.find((sheet) => sheet.name === 'Part totals')?.rows).toEqual([
    ['0001', 'EA', 2, 1],
    ['0001', 'FT', 2, '0.300000000000000012'],
  ]);
  expect(result.skipped).toBe(3);
  expect([...result.reasons.keys()]).toEqual(['Missing stock unit', 'Cycle', 'Check saved unit']);
  const partial = selectWorkbook(full, { 'BOM tree': { field: 5, search: '2 ·' } }, true);
  expect(partial.data.sheets.find((sheet) => sheet.name === 'Part totals')?.rows).toEqual([
    ['0001', 'EA', 1, -2],
  ]);
  expect(selectWorkbook(full, { 'BOM tree': { columns: [0, 4] } }, true).problem).toMatch(
    /Extended/,
  );
  expect(selectWorkbook(full, { 'BOM tree': { columns: [0] } }).problem).toMatch(/Review/);
});

it('preserves the sign of products too small for numeric Excel cells', () => {
  const small = { ...tree, rows: [['P', -1e-200, 'FT', '-1e-400', '', '1 · R › P', 'FAB']] };
  expect(matchingRows(small, { filter: 'negative' })).toEqual([0]);
  const result = selectWorkbook({ name: 'Tiny usage', sheets: [small] }, {}, true);
  expect(result.problem).toBeNull();
  expect(result.sheet.rows).toEqual([['P', 'FT', 1, '-1e-400']]);
});

it('keeps optional totals by stock unit on only included columns and sheets', () => {
  const scoped = { name: 'Orders', sheets: [parts, tree, selection] };
  const result = selectWorkbook(
    scoped,
    { 'BOM tree': { include: false }, Inventory: { picked: new Set([0, 1]) } },
    true,
  );
  expect(result.data.sheets.map(({ name }) => name)).toEqual([
    'Inventory',
    'Selection',
    'Quantity totals',
  ]);
  expect(result.data.sheets.at(-1)?.rows).toEqual([['Inventory', 'Weld', 'Stores', 'EA', 2, 0.3]]);
  expect(contextSheet(selection)).toBe(true);
  expect(contextSheet(parts)).toBe(false);
});

it('does not silently clip large lists, and permits a small enough subset', () => {
  const large = { name: 'Stock', sheets: [{ ...parts, rows: Array(100_001).fill(parts.rows[0]) }] };
  expect(selectWorkbook(large, {}).problem).toMatch(/100,000/);
  const limited = selectWorkbook(large, { Inventory: { picked: new Set([100_000]) } });
  expect(limited.problem).toBeNull();
  expect(limited.data.sheets[0].rows).toEqual([parts.rows[0]]);
});
