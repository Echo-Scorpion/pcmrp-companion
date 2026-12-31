import { describe, expect, it, vi, beforeEach } from 'vitest';
import { activityLine, activityPage, recordedOrder } from '../../tests/fixtures/receiverEvidence';
import type { BuyerReportResponse } from './generated/types.gen';
import { receiverPacket, receiverWorkbook } from './receiverEvidence';
import { activityWorkbook, orderWorkbook } from './purchaseWorkbook';
import { buyerReport } from './purchaseClient';
import { collectActivity } from './purchaseActivity';

vi.mock('./purchaseClient', () => ({ buyerReport: vi.fn() }));

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const buyer = { context, onAccessLost: vi.fn() };
const selection = {
  scope: 'open' as const,
  supplier_id: '002',
  search: 'plate & zinc',
  limit: 100,
};

function report(offset: number, limit: number): BuyerReportResponse {
  return {
    contract: 'companion-v1',
    context,
    generation_id: 'a'.repeat(64),
    policy_revision: '22',
    cursor: '4',
    role: 'Operator',
    freshness: { last_load: '2026-12-14T10:14:00Z', is_stale: false, offline: false },
    result: activityPage(357, offset, limit),
  };
}

describe('retained receivers', () => {
  it('keeps supplier count and physical arrival independent of later movements', () => {
    const order = recordedOrder();
    order.receipts[0].slip_quantity = '11';
    const [receivers] = receiverWorkbook(receiverPacket(order)).sheets;
    expect(receivers.rows.map((row) => row[receivers.columns.indexOf('Slip qty')])).toEqual([
      11,
      null,
    ]);
    expect(receivers.rows.map((row) => row[receivers.columns.indexOf('Count minus slip')])).toEqual(
      [-1, null],
    );
  });
  it('keeps actual freight and invoice comparisons separate from whole PO terms', () => {
    const order = recordedOrder();
    order.freight_summary = {
      approved: '12.00',
      extra: '1.25',
      assigned: '13.25',
      remaining: '0.00',
      invoices: [
        {
          revision: '17',
          receivers: ['000117'],
          assigned: '12.00',
          amount: '24',
          reference: 'BILL-1',
          difference: '12.00',
        },
      ],
    };
    order.receipts[0].freight_charged = '12.00';
    const latest = order.receipts.at(-1)!;
    latest.freight_charged = '1.25';
    latest.extra_freight = '1.25';
    const [receivers] = receiverWorkbook(receiverPacket(order)).sheets;
    expect(receivers.rows.map((row) => row[receivers.columns.indexOf('Receiver freight')])).toEqual(
      [12, 1.25],
    );
    expect(receivers.rows.map((row) => row[receivers.columns.indexOf('Approved extra')])).toEqual([
      null,
      1.25,
    ]);
    const check = orderWorkbook(order).sheets.find((sheet) => sheet.name === 'Freight invoices');
    expect(check?.rows[0]).toEqual(['BILL-1', '000117', 'USD', 12, 24, 12, 'Review', '17']);
  });

  it('archives a partial no-charge delivery separately from the original receipt movements', () => {
    const order = recordedOrder();
    const debit = order.receipts.find((entry) => entry.debit_number)!;
    debit.replacement_order_id = null;
    debit.credit = { resolution: 'replacement_agreement', reference: 'RMA-42' };
    debit.replacement_open_quantity = '1';
    debit.replacement_deliveries = [
      {
        order_id: '54',
        po_number: '000215',
        receiver_number: '000510',
        posted_revision: '6',
        packing_slip: 'SHIP-1',
        received_date: '2026-12-15',
        stock_quantity: '1',
        linked_by: 'A. Receiver',
        linked_at: '2026-12-15T10:17:00Z',
      },
    ];
    const selected = receiverWorkbook(receiverPacket(order, '000117'));
    for (const book of [selected, orderWorkbook(order)]) {
      const links = book.sheets.find((sheet) => sheet.name === 'Replacement deliveries')!;
      expect(links.rows).toHaveLength(1);
      expect(links.rows[0]).toEqual(
        expect.arrayContaining(['000984', 'RMA-42', '000215', '000510', 'SHIP-1', 'A. Receiver']),
      );
      const movements = book.sheets.find((sheet) => sheet.name === 'Movements')!;
      expect(movements.rows[2][movements.columns.indexOf('Replacement still due')]).toBe(1);
    }
    expect(selected.sheets[1].rows).toHaveLength(4);
    expect(JSON.stringify(receiverWorkbook(receiverPacket(order, '000119')))).not.toContain(
      'SHIP-1',
    );
  });

  it('keeps every linked correction, debit and response for one receiver with its own original price', () => {
    const order = recordedOrder();
    const packet = receiverPacket(order, '000117');
    expect(packet.receivers).toHaveLength(1);
    expect(packet.receivers[0].held).toBe('2');
    expect(packet.receivers[0].history).toHaveLength(4);
    expect(packet.movements).toHaveLength(4);
    const book = receiverWorkbook(packet);
    expect(book.sheets.map((s) => s.name)).toEqual([
      'Receivers',
      'Movements',
      'PO balances',
      'Selection',
      'PO at receipt',
    ]);
    const [receivers, movements, balances] = book.sheets;
    expect(movements.columns.at(-1)).toBe('Stock transfer');
    expect(movements.rows.map((row) => row.at(-1))).toEqual([null, 'T00054', null, null]);
    expect(receivers.rows[0][receivers.columns.indexOf('Still in inspection')]).toBe(2);
    expect(receivers.rows[0]).toEqual(
      expect.arrayContaining([
        '002071',
        '000117',
        '00081',
        '000071',
        10,
        'EA',
        18.25,
        'USD',
        'box',
        5,
        '4',
        '6',
      ]),
    );
    expect(movements.rows[2]).toEqual(
      expect.arrayContaining(['000984', 'Coating damage', 'CN-005', '00044']),
    );
    expect(movements.rows[3]).toEqual(expect.arrayContaining(['Count adjustment', 1]));
    expect(balances.rows[0]).toEqual(expect.arrayContaining(['000071', 10, 2, 2, 6]));
    expect(JSON.stringify(book)).not.toContain('21.75');
    expect(JSON.stringify(book)).not.toContain('S-091');
    const orderCopy = orderWorkbook(order);
    expect(orderCopy.sheets.find((s) => s.name === 'Receivers')?.rows).toHaveLength(2);
    expect(orderCopy.sheets.find((s) => s.name === 'Movements')?.rows).toHaveLength(5);
  });
  it('keeps split releases distinct and never substitutes a debit or Receiver for an older transfer', () => {
    const order = recordedOrder();
    const release = order.receipts[1];
    order.receipts.splice(
      1,
      1,
      { ...release, stock_quantity: '1', posted_revision: '7' },
      { ...release, stock_quantity: '1', transfer_number: undefined },
      { ...release, stock_quantity: '3', posted_revision: '9', transfer_number: 'M00002' },
    );
    const book = orderWorkbook(order);
    const sheet = book.sheets.find((s) => s.name === 'Movements')!;
    expect(sheet.columns.slice(-2)).toEqual(['Cancelled drafts', 'Stock transfer']);
    expect(sheet.rows.map((row) => row.at(-1))).toEqual([
      null,
      'T00054',
      'Unavailable',
      'M00002',
      null,
      null,
      null,
    ]);
    order.receipts[0].transfer_number = 'T00099';
    order.receipts[2].transfer_number = '000117';
    const movement = receiverWorkbook(receiverPacket(order, '000117')).sheets[1];
    expect(movement.rows[0].at(-1)).toBeNull();
    expect(movement.rows[2].at(-1)).toBe('Unavailable');
  });
  it('keeps each full PO value once per issued revision, separate from individual receipts', () => {
    const order = recordedOrder();
    const [header, lines] = orderWorkbook(order).sheets;
    expect(header.rows[0]).toEqual(expect.arrayContaining(['002199', 87, 12, 0, 4.35, 103.35]));
    expect(lines.rows[0][lines.columns.indexOf('Tax %')]).toBe(5);
    const first = order.receipts[0];
    order.receipts.push({ ...first, receiver_number: '000118' });
    const receiptBook = receiverWorkbook(receiverPacket(order));
    expect(receiptBook.sheets[0].rows).toHaveLength(3);
    const amounts = receiptBook.sheets.find((s) => s.name === 'PO at receipt')!;
    expect(amounts.rows).toHaveLength(2);
    expect(amounts.rows[0]).toEqual(expect.arrayContaining(['4', 73, 10.5, 0, 3.65, 87.15]));
    expect(amounts.rows[1]).toEqual(expect.arrayContaining(['14', 87, 12, 0, 4.35, 103.35]));
    const selected = receiverWorkbook(receiverPacket(order, '000117'));
    expect(JSON.stringify(selected)).not.toContain('103.35');
    expect(orderWorkbook(order).sheets.at(-1)).toEqual(amounts);
  });
  it('does not backfill missing receipt prices with current prices or turn a cancelled balance into open supply', () => {
    const order = recordedOrder();
    order.receipts[0].terms = null;
    order.status = 'cancelled';
    const [received, , balances] = receiverWorkbook(receiverPacket(order, '000117')).sheets;
    expect(received.rows[0][received.columns.indexOf('Original unit cost')]).toBeNull();
    expect(balances.rows[0][balances.columns.indexOf('Open')]).toBeNull();
    expect(balances.rows[0][balances.columns.indexOf('Cancelled')]).toBe(6);
  });
  it('refuses orphaned, ambiguous or missing receipt records', () => {
    const order = recordedOrder();
    expect(() => receiverPacket(order, 'does-not-exist')).toThrow(/receiver/i);
    expect(() => receiverPacket({ ...order, receipts: order.receipts.slice(1) })).toThrow(
      /receipt/i,
    );
    expect(() =>
      receiverPacket({ ...order, receipts: [...order.receipts, order.receipts[0]] }),
    ).toThrow(/receipt/i);
  });
});

describe('buyer report', () => {
  beforeEach(() => vi.clearAllMocks());
  it('includes the full selection with stock and order units, precision, source references and supplier counts', async () => {
    const current = report(0, 100);
    const controller = new AbortController();
    const progress = vi.fn();
    vi.mocked(buyerReport).mockImplementation(async (_, q) => report(q.offset!, q.limit!));
    const rows = await collectActivity(buyer, selection, current, controller.signal, progress);
    expect(rows).toHaveLength(357);
    expect(vi.mocked(buyerReport).mock.calls.map((args) => args[1])).toEqual([
      { ...selection, offset: 100, limit: 250 },
      { ...selection, offset: 350, limit: 7 },
    ]);
    expect(progress).toHaveBeenLastCalledWith(357, 357);
    const line = {
      ...activityLine(2),
      inventory_description: 'Frame plate',
      rejected: '-1.25',
      related_document: '000035',
      cost: '100000000123.456738',
      acknowledged: false,
      original_required: '2026-12-01',
      revised_ship: '2026-12-19',
      freight: '17.25',
      discount_percent: '3',
      tax_percent: '6.25',
    };
    expect(() =>
      activityWorkbook([line, rows[0]], 'Open', { query: selection, snapshot: current }),
    ).toThrow(/refresh/i);
    const [activity, summary, selected] = activityWorkbook([line, rows[0]], 'Open', {
      query: selection,
      snapshot: { ...current, result: activityPage(2) },
    }).sheets;
    expect(activity.rows[0]).toEqual(
      expect.arrayContaining(['No', '2026-12-01', '2026-12-19', 17.25, 3, 6.25]),
    );
    expect(activity.rows[0]).toEqual(
      expect.arrayContaining([
        '000002',
        '01',
        'PL-000002',
        3,
        2,
        'box',
        5,
        'EA',
        '100000000123.456738',
        null,
        'CAD',
        -1.25,
        '000035',
      ]),
    );
    expect(activity.rows[0][activity.columns.indexOf('Inventory description')]).toBe('Frame plate');
    expect(activity.rows[1][activity.columns.indexOf('Inventory description')]).toBeNull();
    expect(summary.rows[0]).toEqual(['002', 'North Supply', 2, 2, 2, 1, 1, 1, '2026-12-12']);
    expect(selected.rows).toContainEqual(['Search', 'plate & zinc']);
    expect(selected.rows).toContainEqual(['Source loaded', current.freshness.last_load]);
    expect(selected.rows).toContainEqual(['Supplier ID', '002']);
  });
  it('refuses partial or changing snapshots and stops before the next request on cancellation', async () => {
    const initial = report(0, 100);
    const ctl = new AbortController();
    const run = () => collectActivity(buyer, selection, initial, ctl.signal, vi.fn());
    for (const next of [
      report(100, 249),
      { ...report(100, 250), generation_id: 'b'.repeat(64) },
      { ...report(100, 250), policy_revision: '23' },
    ]) {
      vi.mocked(buyerReport).mockResolvedValueOnce(next);
      await expect(run()).rejects.toThrow(/refresh/i);
    }
    ctl.abort();
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' });
    expect(buyerReport).toHaveBeenCalledTimes(3);
  });
});
