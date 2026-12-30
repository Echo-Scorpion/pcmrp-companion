import { expect, it } from 'vitest';
import { matchingRows, selectWorkbook } from './excelSelection';
import { summarizeWorkbook, unchangedWorkbook } from './excelSummary';
import { excelDecimal } from './excelDecimal';
import type { ExcelSheet, ExcelWorkbook } from './excelWorkbook';

function subsets(length: number) {
  return Array.from({ length: 2 ** length }, (_, mask) =>
    Array.from({ length }, (_, i) => i).filter((i) => Boolean(mask & (1 << i))),
  );
}

const stock = {
  name: 'Inventory',
  columns: ['Part Number', 'Description', 'Stores', 'Stock unit'],
  rows: [
    ['007', 'Red', null, 'EA'],
    ['007', 'Blue', 0, 'EA'],
    ['001', 'Red', -3, 'FT'],
    ['009', 'Blue', 4, 'EA'],
  ],
};
const selection = {
  name: 'Selection',
  columns: ['Field', 'Value'],
  rows: [
    ['Parts', 4],
    ['Search', 'Fixture'],
  ],
};
const original = { name: 'Inventory', sheets: [stock, selection] };

it('projects every four-row basket and column subset in source order across repeated searches', () => {
  const baseline = structuredClone(original);
  for (const indexes of subsets(4)) {
    const picked = new Set(indexes.slice().reverse());
    for (const columns of subsets(stock.columns.length)) {
      const expected = indexes.map((i) => columns.map((j) => stock.rows[i][j]));
      for (const search of ['', 'rEd', 'BLUE', 'no such entry']) {
        const result = selectWorkbook(original, {
          Inventory: { picked, search, field: 1, columns },
        });
        expect(result.problem === null).toBe(!!indexes.length && !!columns.length);
        expect(result.data.sheets[0].rows).toEqual(expected);
        expect(result.data.sheets[0].columns).toEqual(columns.map((j) => stock.columns[j]));
        expect(result.context[0].rows).toContainEqual(['Parts', indexes.length]);
        expect(result.context[0].rows).toContainEqual(['Search', 'Fixture']);
      }
    }
    expect([...picked]).toEqual(indexes.slice().reverse());
  }
  expect(original).toEqual(baseline);
});

it('matches complete BOM path segments and sums only verified occurrences for every basket', () => {
  // Equal identifiers intentionally occur in different units, positions and review states.
  const positions = [[1], [1, 1], [1, 10], [10], [10, 1], [10, 10]];
  const cents = [15, -5, 30, 100, 20, -35];
  const units = ['EA', 'EA', 'FT', 'EA', '—', 'FT'];
  const tree: ExcelSheet = {
    name: 'BOM tree',
    columns: ['Part number', 'Path', 'Extended', 'Review', 'Unit'],
    rows: positions.map((path, i) => [
      '007',
      path.join('.') + ' · ROOT › 007',
      cents[i] / 100,
      i === 3 ? 'Cycle' : i === 4 ? 'Missing stock unit' : '',
      units[i],
    ]),
  };
  for (const [branch, expected] of [
    ['1', [0, 1, 2]],
    ['10', [3, 4, 5]],
    ['1.1', [1]],
    ['1.10', [2]],
    ['10.1', [4]],
    ['10.10', [5]],
    ['', []],
    ['0', []],
  ] as const)
    expect(matchingRows(tree, { filter: 'branch', branch })).toEqual(expected);
  for (const indexes of subsets(positions.length)) {
    const picked = new Set(indexes);
    const result = selectWorkbook(
      { name: 'BOM', sheets: [tree] },
      { 'BOM tree': { picked } },
      true,
    );
    const ea = [0, 1].filter((i) => picked.has(i));
    const ft = [2, 5].filter((i) => picked.has(i));
    const totals = [
      ...(ea.length ? [['007', 'EA', ea.length, ea.reduce((v, i) => v + cents[i], 0) / 100]] : []),
      ...(ft.length ? [['007', 'FT', ft.length, ft.reduce((v, i) => v + cents[i], 0) / 100]] : []),
    ];
    expect(result.sheet.rows).toEqual(totals);
    expect(result.skipped).toBe(Number(picked.has(3)) + Number(picked.has(4)));
    expect(result.problem === null).toBe(totals.length > 0);
  }
});

it('keeps precise scientific quantity cells in totals without rounding them to zero', () => {
  const book = (quantity: string): ExcelWorkbook => ({
    name: 'Usage',
    sheets: [
      {
        name: 'Components',
        columns: ['Usage per parent', 'Unit'],
        rows: [[excelDecimal(quantity), 'FT']],
      },
    ],
  });
  const total = (text: string) => selectWorkbook(book(text), {}, true).sheet.rows;
  expect(total('1e-400')).toEqual([
    ['Components', 'All parts', 'Usage per parent', 'FT', 1, '1e-400'],
  ]);
  for (const sign of ['', '-']) {
    for (const exponent of [0, 3, 17, 100, 309, 400]) {
      const digits = '12345678901234567';
      const padded = digits.padStart(exponent + 1, '0');
      const plain = exponent ? padded.slice(0, -exponent) + '.' + padded.slice(-exponent) : padded;
      const scientific = sign + digits + 'E-' + exponent;
      expect(total(scientific)).toEqual(total(sign + plain));
    }
  }
});

it('preserves order and stock unit pairing through every purchase line projection', () => {
  const fields = ['Order units', 'Unit', 'Stock qty', 'Stock unit', 'Price'];
  for (const kept of subsets(fields.length)) {
    const columns = kept.map((i) => fields[i]);
    const rows = [
      [1, 'BOX', 12, 'EA', 99],
      [2, 'BOX', 24, 'EA', 98],
      [0, 'PACK', null, 'FT', 97],
    ];
    const result = summarizeWorkbook({
      name: 'PO',
      sheets: [{ name: 'Lines', columns, rows: rows.map((r) => kept.map((i) => r[i])) }],
    });
    const totals = result.sheets[0].totals.map((t) => [t.field, t.unit, t.quantity, t.count]);
    const ordered = kept.includes(0) && kept.includes(1);
    const stock = kept.includes(2) && kept.includes(3);
    expect(totals).toHaveLength(Number(ordered) * 2 + Number(stock));
    if (ordered) {
      expect(totals).toContainEqual(['Order units', 'BOX', '3', 2]);
      expect(totals).toContainEqual(['Order units', 'PACK', '0', 1]);
    }
    if (stock) expect(totals).toContainEqual(['Stock qty', 'EA', '36', 2]);
  }
});

it('recognizes every changed cell even outside the visible Excel preview', () => {
  const book: ExcelWorkbook = {
    ...original,
    sheets: [
      { ...stock, rows: Array.from({ length: 13 }, (_, i) => stock.rows[i % 4]) },
      selection,
    ],
  };
  const copy = () => JSON.parse(JSON.stringify(book)) as typeof original;
  expect(unchangedWorkbook(book, copy())).toBe(true);
  for (const [i, sheet] of book.sheets.entries()) {
    for (const [j, row] of sheet.rows.entries())
      for (const column of row.keys()) {
        const changed = copy();
        changed.sheets[i].rows[j][column] = 'correction';
        expect(unchangedWorkbook(book, changed)).toBe(false);
      }
    for (const j of sheet.columns.keys()) {
      const changed = copy();
      changed.sheets[i].columns[j] = 'renamed';
      expect(unchangedWorkbook(book, changed)).toBe(false);
    }
  }
});

it('does not silently drop a stale row pick or crash on a column removed by a scope change', () => {
  const short = { name: 'List', sheets: [{ name: 'Items', columns: ['ID'], rows: [['A']] }] };
  expect(selectWorkbook(short, { Items: { picked: new Set([0, 1]) } }).problem).toBeTruthy();
  expect(selectWorkbook(short, { Items: { columns: [0, 1] } }).problem).toBeTruthy();
  expect(selectWorkbook(short, { Items: { columns: [0, 0] } }).problem).toBeTruthy();
  expect(selectWorkbook(short, { Items: { field: 1 } }).problem).toBeTruthy();
});

it('treats each inherited object key as an ordinary Excel sheet name', () => {
  for (const name of Object.getOwnPropertyNames(Object.prototype)) {
    const result = selectWorkbook({ name: 'Types', sheets: [{ ...stock, name }] }, {}, true);
    expect(result.problem).toBeNull();
    expect(result.sheets[0].rows).toEqual(stock.rows);
    expect(result.sheet.rows.every((row) => row[0] === name)).toBe(true);
  }
});
