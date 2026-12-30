import { describe, expect, it } from 'vitest';
import type { ExcelWorkbook } from './excelWorkbook';
import { summarizeWorkbook, unchangedWorkbook } from './excelSummary';

const book: ExcelWorkbook = {
  name: 'Purchasing MRP',
  sheets: [
    {
      name: 'Purchasing MRP',
      columns: [
        'Part number',
        'Part type',
        'Stock unit',
        'Order demand',
        'Make qty',
        'Buy qty',
        'Purchase unit',
        'Above maximum',
      ],
      rows: [
        ['004', 'DECAL', 'EA', 3, 0.1, null, null, null],
        ['005', 'DECAL', 'EA', 7, 0.2, null, null, 0],
        ['006', 'DECAL', 'FT', 0, 5, null, null, null],
        ['007', 'PURCHASED', 'EA', 30, null, 3, 'BOX', 0],
        ['008', 'PURCHASED', 'EA', 7, null, 2, 'PKG', 0],
        ['009', 'PURCHASED', 'EA', 2, null, null, null, 0],
      ],
    },
    {
      name: 'Selection',
      columns: ['Field', 'Value'],
      rows: [
        ['Filter', '*KIT* & *CIS*'],
        ['Parts', 6],
      ],
    },
  ],
};

describe('Excel preview on the actual filtered sheets', () => {
  it('pairs each Purchasing quantity with its own unit and separates movements by event', () => {
    const { sheets } = summarizeWorkbook({
      name: 'Purchasing',
      sheets: [
        {
          name: 'Lines',
          columns: ['Order units', 'Unit', 'Stock qty', 'Stock unit'],
          rows: [[2, 'BOX', 24, 'EA']],
        },
        { name: 'Lines', columns: ['Order units', 'Unit', 'Stock qty'], rows: [[2, 'BOX', 24]] },
        {
          name: 'Receivers',
          columns: ['Received qty', 'Stock unit', 'Order unit'],
          rows: [
            [9, 'EA', 'BOX'],
            [1, 'FT', 'ROLL'],
          ],
        },
        {
          name: 'Purchase activity',
          columns: ['Ordered', 'Order unit', 'Stock unit', 'Open in stock units'],
          rows: [[1, 'ROLL', 'FT', 15]],
        },
        { name: 'PO lines', columns: ['Received', 'Order unit'], rows: [['1.5', 'CASE']] },
        { name: 'PO balances', columns: ['Ordered', 'Stock unit'], rows: [[12, 'EA']] },
        {
          name: 'Movements',
          columns: ['Event', 'Qty', 'Stock unit'],
          rows: [
            ['Inspect', 1, 'EA'],
            ['Return', 3, 'EA'],
          ],
        },
        {
          name: 'Movements',
          columns: ['Qty', 'Stock unit'],
          rows: [
            [1, 'EA'],
            [3, 'EA'],
          ],
        },
        {
          name: 'Delivery evidence',
          columns: ['Stock quantity', 'Stock unit'],
          rows: [['0.25', 'FT']],
        },
      ],
    });
    const pairs = sheets.map((s) => s.totals.map((v) => [v.field, v.unit, v.quantity]));
    expect(pairs).toEqual([
      [
        ['Order units', 'BOX', '2'],
        ['Stock qty', 'EA', '24'],
      ],
      [['Order units', 'BOX', '2']],
      [
        ['Received qty', 'EA', '9'],
        ['Received qty', 'FT', '1'],
      ],
      [
        ['Open in stock units', 'FT', '15'],
        ['Ordered', 'ROLL', '1'],
      ],
      [['Received', 'CASE', '1.5']],
      [['Ordered', 'EA', '12']],
      [
        ['Qty', 'EA', '1'],
        ['Qty', 'EA', '3'],
      ],
      [],
      [['Stock quantity', 'FT', '0.25']],
    ]);
    expect(sheets[6].totals.map((total) => total.type)).toEqual(['Inspect', 'Return']);
  });
  it('retains units, excludes unknowns and keeps the workbook unchanged', () => {
    const original = structuredClone(book);
    const summary = summarizeWorkbook(book);
    expect(summary.selection).toEqual(book.sheets[1].rows);
    expect(summary.sheets).toHaveLength(1);
    const report = summary.sheets[0];
    expect(report.rows).toBe(6);
    expect(report.groups).toContainEqual({ type: 'DECAL', unit: 'EA', count: 2 });
    expect(report.groups).toContainEqual({ type: 'PURCHASED', unit: 'EA', count: 3 });
    expect(report.totals).toContainEqual({
      type: 'DECAL',
      unit: 'EA',
      field: 'Make qty',
      quantity: '0.3',
      count: 2,
    });
    expect(report.totals).toContainEqual({
      type: 'DECAL',
      unit: 'FT',
      field: 'Make qty',
      quantity: '5',
      count: 1,
    });
    expect(report.totals.filter((row) => row.field === 'Buy qty')).toHaveLength(2);
    expect(report.totals).toContainEqual({
      type: 'PURCHASED',
      unit: 'PKG',
      field: 'Buy qty',
      quantity: '2',
      count: 1,
    });
    expect(book).toEqual(original);
  });
  it('keeps signed stock, zero and blanks distinct without ever summing identifiers, prices or mixed unknown units', () => {
    const { sheets } = summarizeWorkbook({
      name: 'Stock',
      sheets: [
        {
          name: 'Parts',
          columns: ['Part Type', 'Unit', 'On Hand', 'Price', 'Part Number'],
          rows: [
            ['RAW', 'EA', -2, 5, 1234],
            ['RAW', 'EA', 0, 3, 12],
            ['RAW', 'EA', null, null, 120],
            ['RAW', '', 25, 1, 800],
          ],
        },
      ],
    });
    expect(sheets[0].totals).toEqual([
      { type: 'RAW', unit: 'EA', field: 'On Hand', quantity: '-2', count: 2 },
    ]);
    expect(sheets[0].groups).toContainEqual({ type: 'RAW', unit: 'Unknown', count: 1 });
  });
  it('refuses stale or reordered results including a change outside the visible rows or a changed filter', () => {
    expect(unchangedWorkbook(book, structuredClone(book))).toBe(true);
    for (const index of [0, 1]) {
      const updated = structuredClone(book) as {
        name: string;
        sheets: { name: string; columns: string[]; rows: (string | number | null)[][] }[];
      };
      updated.sheets[index].rows.at(-1)![1] = 'changed';
      expect(unchangedWorkbook(book, updated)).toBe(false);
    }
    expect(unchangedWorkbook(book, { ...book, sheets: [...book.sheets].reverse() })).toBe(false);
  });
  it('does not infer stock unit from a part description and handles tiny decimal usage', () => {
    const { sheets } = summarizeWorkbook({
      name: 'BOM',
      sheets: [
        {
          name: 'Components',
          columns: ['Component', 'Unit', 'Usage'],
          rows: [
            ['EA', 'LB', 1e-7],
            ['FT', 'LB', -0.00000002],
            ['FT', null, 10],
          ],
        },
      ],
    });
    expect(sheets[0].totals).toEqual([
      { type: 'All parts', unit: 'LB', field: 'Usage', quantity: '0.00000008', count: 2 },
    ]);
  });
});
