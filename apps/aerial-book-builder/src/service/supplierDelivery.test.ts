import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { activityLine, activityPage } from '../../tests/fixtures/receiverEvidence';
import { DeliveryLines } from './DeliveryTables';
import type {
  BuyerReportResponse,
  PurchaseActivity,
  SupplierDelivery,
} from './generated/types.gen';
import { buyerReport } from './purchaseClient';
import { collectActivity, collectSuppliers } from './purchaseActivity';
import { activityWorkbook } from './purchaseWorkbook';
import { deliveryRate, deliveryWorkbook } from './supplierDelivery';

vi.mock('./purchaseClient', () => ({ buyerReport: vi.fn() }));

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const buyer = { context, onAccessLost: vi.fn() };
const selection = {
  scope: 'performance' as const,
  due_from: '2026-11-01',
  search: 'plate & zinc',
  limit: 1,
  supplier_limit: 100,
};
const group = {
  total: 9,
  eligible: 3,
  on_time: 2,
  late: 1,
  open: 1,
  open_overdue: 1,
  missing: 2,
  closed_short: 1,
  excluded: 1,
};

function report(offset = 0, limit = 100): BuyerReportResponse {
  const total = 357;
  const suppliers: SupplierDelivery[] = Array.from(
    { length: Math.max(0, Math.min(limit, total - offset)) },
    (_, i) => ({
      supplier_id: String(i + offset + 1).padStart(4, '0'),
      supplier_name: 'North Supply',
      ...group,
    }),
  );
  return {
    contract: 'companion-v1',
    context,
    generation_id: 'a'.repeat(64),
    policy_revision: '22',
    cursor: '4',
    role: 'Operator',
    freshness: { last_load: '2026-12-14T10:14:00Z', is_stale: false, offline: false },
    result: {
      ...activityPage(total * 9, 0, 1),
      performance: {
        as_of: '2026-12-14',
        overall: {
          total: 3213,
          eligible: 1071,
          on_time: 714,
          late: 357,
          open: 357,
          open_overdue: 357,
          missing: 714,
          closed_short: 357,
          excluded: 357,
        },
        supplier_total: total,
        suppliers,
      },
    },
  };
}

describe('supplier delivery evidence', () => {
  beforeEach(() => vi.resetAllMocks());

  it('uses only completed lines with evidence and avoids rounding into a perfect or zero result', () => {
    expect(deliveryRate(group)).toBe('66.7%');
    expect(deliveryRate({ ...group, eligible: 0, on_time: 0 })).toBe('—');
    expect(deliveryRate({ ...group, eligible: 30, on_time: 30 })).toBe('100%');
    expect(deliveryRate({ ...group, eligible: 10000, on_time: 9999 })).toBe('>99.9%');
    expect(deliveryRate({ ...group, eligible: 10000, on_time: 1 })).toBe('<0.1%');
  });

  it('paginates suppliers independently of lines, keeping IDs, due date scope and denominator in Excel', async () => {
    const signal = new AbortController().signal;
    vi.mocked(buyerReport)
      .mockResolvedValueOnce(report(100, 250))
      .mockResolvedValueOnce(report(350, 7));
    const progress = vi.fn();
    const snapshot = report();
    const suppliers = await collectSuppliers(buyer, selection, snapshot, signal, progress);
    expect(suppliers).toHaveLength(357);
    expect(progress).toHaveBeenLastCalledWith(357, 357);
    expect(buyerReport).toHaveBeenCalledTimes(2);
    expect(buyerReport).toHaveBeenNthCalledWith(
      2,
      buyer,
      { ...selection, supplier_offset: 350, supplier_limit: 7 },
      signal,
    );
    const [sheet, notes] = deliveryWorkbook({ suppliers }, selection, snapshot).sheets;
    expect(sheet.rows[0]).toEqual([
      '0001',
      'North Supply',
      9,
      3,
      2,
      1,
      (2 / 3) * 100,
      1,
      1,
      1,
      2,
      1,
    ]);
    expect(sheet.rows[356][0]).toBe('0357');
    expect(notes.rows).toContainEqual(['Due from', '2026-11-01']);
    expect(notes.rows).toContainEqual(['As of', '2026-12-14']);
    expect(notes.rows).toContainEqual(['Search', 'plate & zinc']);
  });

  it('exports the service outcome, original and current required dates, recorded receipt and order units', () => {
    const lines = [
      { ...activityLine(2), original_required: '2026-12-09', outcome: 'open_overdue' as const },
    ];
    const [sheet, notes] = deliveryWorkbook(
      { lines },
      { ...selection, outcome: 'open_overdue', supplier_id: '002' },
      report(),
    ).sheets;
    expect(sheet.rows[0]).toEqual([
      '002',
      'North Supply',
      '000002',
      '01',
      'PL-000002',
      'Overdue',
      '2026-12-09',
      '2026-12-12',
      '2026-12-11',
      3,
      2,
      'box',
      'partial',
      '2026-12-01',
      null,
    ]);
    const [described] = deliveryWorkbook(
      { lines: [{ ...lines[0], inventory_description: 'Header plate' }] },
      selection,
      report(),
    ).sheets;
    expect(described.rows[0][described.columns.indexOf('Inventory description')]).toBe(
      'Header plate',
    );
    expect(notes.rows).toContainEqual(['Supplier ID', '002']);
    expect(notes.rows).toContainEqual(['Outcome', 'Overdue']);
    expect(() => deliveryWorkbook({ lines: [activityLine(2)] }, selection, report())).toThrow(
      /incomplete/i,
    );
  });

  it('flags conflicting dates on screen, paper and both Excel reports without altering service outcomes', () => {
    const completed: PurchaseActivity = {
      ...activityLine(2),
      status: 'fulfilled',
      received: '3',
      stock_open: '0',
      late: false,
      order_date: '2026-12-12',
      due_date: '2026-12-10',
      last_receipt: '2026-12-13',
      outcome: 'missing',
    };
    const lines: PurchaseActivity[] = [
      completed,
      { ...activityLine(4), due_date: '2026-11-30', outcome: 'open_overdue' },
      {
        ...activityLine(6),
        status: 'closed',
        late: false,
        last_receipt: '2026-11-29',
        outcome: 'closed_short',
      },
      {
        ...activityLine(8),
        status: 'excluded',
        late: false,
        order_date: '2026-12-14',
        outcome: 'excluded',
      },
      {
        ...completed,
        po_number: '000010',
        due_date: completed.order_date,
        last_receipt: completed.order_date,
        original_required: '2026-11-30',
        outcome: 'on_time',
      },
      { ...completed, po_number: '000012', order_date: null, outcome: 'late' },
      { ...completed, po_number: '000014', due_date: null, last_receipt: null },
    ];
    const snapshot = report();
    snapshot.result.total = lines.length;
    const [activity] = activityWorkbook(lines, 'History', {
      query: { scope: 'history' },
      snapshot,
    }).sheets;
    const [delivery, notes] = deliveryWorkbook(
      { lines },
      { scope: 'performance' },
      snapshot,
    ).sheets;
    for (const sheet of [activity, delivery]) {
      const column = (name: string) => sheet.rows.map((row) => row[sheet.columns.indexOf(name)]);
      expect(column('Date review')).toEqual([
        'Due before PO date',
        'Due before PO date',
        'Receipt before PO date',
        'Due and receipt before PO date',
        null,
        null,
        null,
      ]);
      expect(column('PO date')[0]).toBe('2026-12-12');
      expect(column('Due')[0]).toBe('2026-12-10');
      expect(column('Last receipt')[0]).toBe('2026-12-13');
    }
    expect(activity.rows[1][activity.columns.indexOf('Late')]).toBe('Yes');
    expect(delivery.rows.map((r) => r[delivery.columns.indexOf('Outcome')])).toEqual([
      'Check data',
      'Overdue',
      'Closed short',
      'Excluded',
      'On time',
      'Late',
      'Check data',
    ]);
    expect(notes.rows.find(([field]) => field === 'Eligibility')?.[1]).toContain(
      'before the PO date',
    );
    for (const printing of [false, true]) {
      const table = renderToStaticMarkup(createElement(DeliveryLines, { rows: lines, printing }));
      expect(table).toContain('Due before PO date');
      expect(table).toContain('Receipt before PO date');
      expect(table).toContain('Due and receipt before PO date');
      expect(table).toContain('Overdue');
      expect(table).toContain('Check data');
    }
  });

  it('refuses a mixed service day, changed counts, missing performance, duplicated IDs and incomplete pages', async () => {
    const first = report();
    const signal = new AbortController().signal;
    const run = () => collectSuppliers(buyer, selection, first, signal, vi.fn());
    const next = report(100, 250);
    const stats = next.result.performance!;
    const bad = { ...stats, as_of: '2026-12-15' };
    const other = { ...next, result: { ...next.result, performance: bad } };
    vi.mocked(buyerReport).mockResolvedValueOnce(other);
    await expect(run()).rejects.toThrow(/snapshot changed/);
    vi.mocked(buyerReport).mockResolvedValueOnce(other);
    await expect(collectActivity(buyer, selection, first, signal, vi.fn())).rejects.toThrow(
      /snapshot changed/,
    );
    vi.mocked(buyerReport).mockResolvedValueOnce({
      ...next,
      result: {
        ...next.result,
        performance: { ...stats, overall: { ...stats.overall, missing: 9 } },
      },
    });
    await expect(run()).rejects.toThrow(/snapshot changed/);
    vi.mocked(buyerReport).mockResolvedValueOnce({
      ...next,
      result: { ...next.result, performance: null },
    });
    await expect(run()).rejects.toThrow(/snapshot changed/);
    vi.mocked(buyerReport).mockResolvedValueOnce(report(100, 249));
    await expect(run()).rejects.toThrow(/incomplete/);
    vi.mocked(buyerReport).mockResolvedValueOnce(report(0, 250));
    await expect(run()).rejects.toThrow(/duplicate/i);
    expect(buyerReport).toHaveBeenCalledTimes(6);
  });

  it('does not fetch more after cancellation or when the employee changes', async () => {
    const ctl = new AbortController();
    const run = () => collectSuppliers(buyer, selection, report(), ctl.signal, () => ctl.abort());
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' });
    const other = { ...buyer, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1051' } };
    await expect(
      collectSuppliers(other, selection, report(), new AbortController().signal, vi.fn()),
    ).rejects.toThrow(/incomplete/);
    expect(buyerReport).not.toHaveBeenCalled();
  });
});
