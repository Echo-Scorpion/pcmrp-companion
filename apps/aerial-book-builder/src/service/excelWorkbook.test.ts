import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { saveExcel, workbookProblem, type ExcelWorkbook } from './excelWorkbook';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
beforeEach(() => call.mockReset());

const exportData: ExcelWorkbook = {
  name: 'BOM 001234',
  sheets: [
    {
      name: 'Components',
      columns: ['Part', 'Description', 'Usage', 'Lead time'],
      rows: [
        ['001234', '=1+1', 0.095, null],
        ['-2', '@risk', -1.25, 5],
      ],
    },
    { name: 'Details', columns: ['Field', 'Value'], rows: [['Notes', '+1']] },
  ],
};

it('requests an Excel save with typed cells and no client-controlled path', async () => {
  call.mockResolvedValue({ saved: true });
  await expect(saveExcel({ ...exportData, ...{ path: 'wrong' } })).resolves.toBe(true);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith('service.export-excel', exportData);
});

it('distinguishes cancellation from an unverified save', async () => {
  call.mockResolvedValueOnce({ saved: false }).mockResolvedValueOnce({ saved: 1 });
  await expect(saveExcel(exportData)).resolves.toBe(false);
  await expect(saveExcel(exportData)).rejects.toThrow();
});

it('prevents a missing or non-finite value from becoming a blank numeric cell', async () => {
  for (const row of [['A', Number.NaN], ['B'], ['C', Infinity], new Array<number>(2)]) {
    await expect(
      saveExcel({
        name: 'MRP',
        sheets: [{ name: 'MRP', columns: ['Part', 'Order'], rows: [row] }],
      }),
    ).rejects.toThrow();
  }
  expect(call).not.toHaveBeenCalled();
});

it('checks all native bounds before asking for a destination, including UTF-16 and UTF-8 limits', async () => {
  const sheet = { name: 'Part', columns: ['ID'], rows: [['001']] };
  const check = (sheets: ExcelWorkbook['sheets']) => workbookProblem({ name: 'Parts', sheets });
  expect(check([{ ...sheet, rows: [['😀'.repeat(16_383) + 'A']] }])).toBeNull();
  expect(check([{ ...sheet, rows: [['😀'.repeat(16_384)]] }])).toMatch(/32,767/);
  expect(check([{ ...sheet, rows: Array(100_001).fill(['x']) }])).toMatch(/100,000/);
  expect(
    check([
      { ...sheet, rows: Array(100_000).fill(Array(10).fill(0)), columns: Array(10).fill('X') },
    ]),
  ).toMatch(/1,000,000/);
  expect(check([{ ...sheet, rows: Array(257).fill(['表'.repeat(32_767)]) }])).toMatch(/24 MiB/);
  expect(check([{ ...sheet, columns: Array(65).fill('A') }])).toMatch(/64/);
  expect(check(Array.from({ length: 9 }, (_, i) => ({ ...sheet, name: String(i) })))).toMatch(/8/);
  for (const bad of ['a/b', '', 'a'.repeat(32), 'part']) {
    expect(check([sheet, { ...sheet, name: bad }])).toBeTruthy();
  }
  await expect(
    saveExcel({ name: 'Parts', sheets: [{ ...sheet, rows: [['A'.repeat(32_768)]] }] }),
  ).rejects.toThrow(/32,767/);
  expect(call).not.toHaveBeenCalled();
});
