import { describe, expect, it } from 'vitest';
import { validPromises, promiseWorkbook, type PromiseReport } from './promiseScore';

const first = {
  revision: '2',
  reference: 'First',
  promised: '2026-10-18',
  acknowledged: '2026-10-10',
  split: false,
};
const latest = { ...first, revision: '3', reference: 'Updated', promised: '2026-10-20' };
const item = {
  order_id: '1',
  issued_revision: '1',
  line_id: 'line-1',
  supplier_id: '007',
  po_number: '002071',
  first,
  latest,
  completed: '2026-10-20',
  part_number: 'COMP',
  stock_unit: 'EA',
  stock_quantity: '10',
  status: 'scored' as const,
};
const overall = { lines: 3, eligible: 2, first_on_time: 1, latest_on_time: 2, changed: 1 };
const report: PromiseReport = {
  overall,
  as_of: '2026-10-31',
  order_count: 1,
  limited: false,
  suppliers: [{ ...overall, supplier_id: '007', supplier_name: 'Sample supply' }],
  items: [
    item,
    { ...item, part_number: 'PIN', line_id: 'line-2', first: latest },
    {
      ...item,
      line_id: 'line-3',
      part_number: 'PLATE',
      first: null,
      latest: null,
      status: 'missing_promise',
    },
  ],
};
describe('Recorded supplier deliveries', () => {
  it('exports references for the same population with exact PO and supplier IDs', () => {
    expect(validPromises(report)).toBe(true);
    const workbook = promiseWorkbook(report, report.suppliers, report.items, 'All');
    expect(workbook.sheets[0].rows[0]).toEqual(expect.arrayContaining(['007', 1, 2]));
    expect(workbook.sheets[1].rows[0]).toEqual(
      expect.arrayContaining(['002071', 'First', 'Updated', '2026-10-20']),
    );
    expect(workbook.sheets[1].rows[2]).toContain('Missing commitment');
  });
  it('refuses inconsistent denominators, missing dates and duplicated receipts', () => {
    expect(validPromises({ ...report, overall: { ...overall, eligible: 3 } })).toBe(false);
    expect(
      validPromises({ ...report, items: report.items.map((row) => ({ ...row, latest: null })) }),
    ).toBe(false);
    expect(validPromises({ ...report, items: [item, item, report.items[2]] })).toBe(false);
    expect(
      validPromises({
        ...report,
        items: [{ ...item, completed: '2026-10-32' }, ...report.items.slice(1)],
      }),
    ).toBe(false);
  });
});
