import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { saveExcel, workbookProblem, type ExcelCell, type ExcelWorkbook } from './excelWorkbook';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const native = vi.mocked(sidecarCall);
beforeEach(() => native.mockReset());

function table(columns: string[], rows: ExcelCell[][], name = 'Items'): ExcelWorkbook {
  return { name: 'Export', sheets: [{ name, columns, rows }] };
}

it('passes literal spreadsheet text and typed cells intact through the Excel IPC boundary', async () => {
  const inputs: ExcelCell[] = [null, 0, -1, 0.125, '0000123', '', '   PIN', 'A\nB'];
  for (const leading of ['', ' ', '\t', '\r\n']) {
    for (const token of ['=', '+', '-', '@', 'https://', 'mailto:', '＝'])
      inputs.push(leading + token + '1+2');
  }
  const rows = inputs.map((value, i) => [
    String(i).padStart(5, '0'),
    value,
    inputs[inputs.length - 1 - i],
  ]);
  const book = table(['Part', '=label', 'Reference'], rows);
  const baseline = structuredClone(book);
  for (const result of [true, false, 1, 'yes', undefined, null]) {
    native.mockResolvedValueOnce({ saved: result });
    const job = saveExcel({ ...book, ...{ path: 'outside.xlsx', formula: '1+2' } });
    if (typeof result === 'boolean') await expect(job).resolves.toBe(result);
    else await expect(job).rejects.toThrow(/Unconfirmed/);
    expect(native).toHaveBeenLastCalledWith('service.export-excel', baseline);
    expect(book).toEqual(baseline);
  }
  expect(native).toHaveBeenCalledTimes(6);
});

it('rejects a sparse Excel header before invoking the native picker', async () => {
  const book = table(new Array<string>(1), [[0]]);
  expect(workbookProblem(book)).toBeTruthy();
  await expect(saveExcel(book)).rejects.toThrow();
  expect(native).not.toHaveBeenCalled();
});

it('uses the original UTF-16 sheet length even when case folding expands a letter', () => {
  // Capital dotted I takes one code unit, its lowercase form takes two.
  expect(workbookProblem(table(['ID'], [['01']], 'İ'.repeat(31)))).toBeNull();
});

it('counts every included header and cell across Excel sheet boundaries without slicing', () => {
  // Aliasing a synthetic row keeps the boundary check small in memory.
  const sheet = (name: string, width: number, size: number) => {
    const columns = Array.from({ length: width }, (_, i) => String(i + 1));
    const row = Array<ExcelCell>(width).fill(null);
    return { name, columns, rows: Array<ExcelCell[]>(size).fill(row) };
  };
  for (const slack of [-1, 0, 1]) {
    for (const tabs of [
      [sheet('Rows', 1, 100000 + slack)],
      [sheet('Columns', 64 + slack, 1)],
      // 999,990 cells, then one heading and 8/9/10 data cells.
      [sheet('Main', 10, 99998), sheet('Extra', 1, 9 + slack)],
    ]) {
      const lengths = tabs.map((tab) => tab.rows.length);
      expect(workbookProblem({ name: 'Boundaries', sheets: tabs }) === null).toBe(slack <= 0);
      expect(tabs.map((tab) => tab.rows.length)).toEqual(lengths);
    }
  }
});

it('checks all column positions and rejects malformed cells before any Excel IPC', async () => {
  const invalid = [
    NaN,
    Infinity,
    -Infinity,
    undefined,
    true,
    { formula: '1+1' },
    [0],
  ] as unknown as ExcelCell[];
  for (let width = 1; width <= 5; width++) {
    const labels = Array.from({ length: width }, (_, i) => 'Column ' + i);
    const good = Array.from({ length: width }, (_, i) => (i % 2 ? null : i));
    expect(workbookProblem(table(labels, [good]))).toBeNull();
    for (let at = 0; at < width; at++) {
      const broken = labels.slice();
      delete broken[at];
      await expect(saveExcel(table(broken, [good]))).rejects.toThrow();
      const hole = good.slice();
      delete hole[at];
      await expect(saveExcel(table(labels, [hole]))).rejects.toThrow();
      for (const value of invalid) {
        const row: ExcelCell[] = [...good];
        row[at] = value;
        await expect(saveExcel(table(labels, [good, row]))).rejects.toThrow();
      }
    }
  }
  expect(native).not.toHaveBeenCalled();
});

it('keeps workbook byte budgets distinct from sheet and cell character limits', () => {
  for (const glyph of ['a', 'é', '表', '😀']) {
    for (const slack of [-1, 0, 1]) {
      const textOfSize = (size: number, unit: number) =>
        glyph.repeat(Math.floor(size / unit)) + 'a'.repeat(size % unit);
      const name = textOfSize(31 + slack, glyph.length);
      const cell = textOfSize(32767 + slack, glyph.length);
      const utf8 = new Blob([glyph]).size;
      const label = textOfSize(256 + slack, utf8);
      const title = textOfSize(320 + slack, utf8);
      const normal = table(['ID'], [['01']]);
      for (const book of [
        table(['ID'], [[cell]]),
        table([label], [[0]]),
        table(['ID'], [[0]], name),
        { ...normal, name: title },
      ]) {
        expect(workbookProblem(book) === null).toBe(slack <= 0);
      }
    }
  }
  for (const bad of ["'a", "b'", ...Array.from(':/\\?*[]', (c) => 'A' + c + 'B')]) {
    expect(workbookProblem(table(['ID'], [[1]], bad))).toBeTruthy();
  }
  for (let count = 0; count <= 9; count++) {
    const sheets = Array.from(
      { length: count },
      (_, i) => table(['ID'], [[i]], 'Tab' + i).sheets[0],
    );
    expect(workbookProblem({ name: 'Report', sheets }) === null).toBe(count >= 1 && count <= 8);
    if (count > 1) {
      sheets[0] = { ...sheets[0], name: 'tAB1' };
      expect(workbookProblem({ name: 'Report', sheets })).toBeTruthy();
    }
  }
});
