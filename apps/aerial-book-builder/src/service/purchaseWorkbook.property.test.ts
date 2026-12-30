import { expect, it } from 'vitest';
import { activityLine, activityPage, recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { receiverPacket, receiverWorkbook } from './receiverEvidence';
import { activityWorkbook, quoteWorkbook } from './purchaseWorkbook';
import { workbookProblem } from './excelWorkbook';
import type { BuyerReportResponse, QuoteDetail, QuoteReply } from './generated/types.gen';

it('preserves leading zeros and confines verified transfers to matching inspection movements', () => {
  const transfers = ['A00000', 'T00054', 'Z99999'];
  for (const transfer of [
    ...transfers,
    undefined,
    null,
    '',
    '000054',
    'T1234',
    'T123456',
    't00054',
    ' T00054',
    'T00054 ',
    '=1+2',
  ]) {
    const order = recordedOrder();
    // A transfer-like number on the wrong operation may never become receipt evidence.
    for (const move of order.receipts) move.transfer_number = transfer;
    const before = structuredClone(order);
    for (const number of ['', '000117', '000119']) {
      const book = receiverWorkbook(receiverPacket(order, number));
      expect(workbookProblem(book)).toBeNull();
      const moves = book.sheets.find((s) => s.name === 'Movements')!;
      const field = moves.columns.indexOf('Stock transfer');
      const expected = order.receipts.filter((r) => !number || r.receiver_number === number);
      expect(moves.rows.map((row) => [row[1], row[field]])).toEqual(
        expected.map((r) => [
          r.receiver_number,
          r.operation === 'accept_receipt'
            ? transfer && transfers.includes(transfer)
              ? transfer
              : 'Unavailable'
            : null,
        ]),
      );
      expect(moves.rows.every((row) => row[0] === '002071')).toBe(true);
    }
    expect(order).toEqual(before);
  }
});

it('preserves conflicting purchase dates and flags only earlier due or receipt dates in the workbook', () => {
  const days = [null, '2026-12-01', '2026-12-02', '2026-12-03'];
  const dates = days.flatMap((order_date, order) =>
    days.flatMap((due_date, due) =>
      days.map((last_receipt, receipt) => ({
        order_date,
        due_date,
        last_receipt,
        earlierDue: due > 0 && due < order,
        earlierReceipt: receipt > 0 && receipt < order,
      })),
    ),
  );
  const lines = dates.map(({ order_date, due_date, last_receipt }, i) => ({
    ...activityLine(i),
    order_date,
    due_date,
    last_receipt,
    original_required: '2025-01-01',
  }));
  const snapshot: BuyerReportResponse = {
    contract: 'companion-v1',
    context: { instance_id: 'fixture', actor_sid: 'sid' },
    generation_id: '1'.repeat(64),
    policy_revision: '1',
    cursor: '1',
    role: 'Operator',
    freshness: { last_load: null, offline: false, is_stale: false },
    result: { ...activityPage(lines.length), items: lines },
  };
  const query = { scope: 'open' as const, limit: 100 };
  const workbook = activityWorkbook(lines, 'Open', { snapshot, query });
  expect(workbookProblem(workbook)).toBeNull();
  const [table] = workbook.sheets;
  const review = table.columns.indexOf('Date review');
  expect(table.rows.map((row) => [row[2], row[7], row[14], row[review]])).toEqual(
    dates.map(({ order_date, due_date, last_receipt, earlierDue, earlierReceipt }) => [
      order_date,
      due_date,
      last_receipt,
      [null, 'Due before PO date', 'Receipt before PO date', 'Due and receipt before PO date'][
        Number(earlierDue) + 2 * Number(earlierReceipt)
      ],
    ]),
  );
  for (const drop of [0, 1, 32, 63]) {
    expect(() =>
      activityWorkbook(
        lines.filter((_, i) => i !== drop),
        'Open',
        { snapshot, query },
      ),
    ).toThrow(/Refresh/);
  }
});

it('keeps supplier and RFQ identity aligned with each pack quantity and unallocated delivery charge', () => {
  for (const pack of [2, 5])
    for (const freight of [null, '0', '2'])
      for (const tax of ['0', '4']) {
        for (const line_count of [1, 2])
          for (const blocked of [false, true]) {
            const suppliers = ['001', '002', '003'].map((supplier_id) => ({
              supplier_id,
              name: 'Vendor ' + supplier_id,
            }));
            const replies: QuoteReply[] = suppliers.map(({ supplier_id }) => ({
              part_number: '0001',
              supplier_id,
              price: '1.25',
              units_per_pack: String(pack),
              price_basis: 'pack',
              recorded_at: '2026-12-01T00:00:00Z',
              currency: 'USD',
              order_units: '3',
              quoted_total: '3.75',
              tax_percent: tax,
              discount_percent: '0',
              freight,
              lot_charge: '0',
              valid_until: '2099-12-31',
              revision: '1',
              award_block: blocked ? 'specification' : null,
            }));
            const lines = [
              { part_number: '0001', description: '=SHEET', stock_unit: 'EA', quantity: '6' },
            ];
            const delivered =
              freight === null
                ? null
                : (375 + (tax === '4' ? 15 : 0) + 100 * Number(freight)) / 100;
            const request: QuoteDetail = {
              request_id: '0008',
              created_at: replies[0].recorded_at,
              suppliers: suppliers.slice(0, 2),
              lines,
              replies: replies.slice(0, 2),
              comparisons: [
                {
                  request_id: '0009',
                  suppliers: suppliers.slice(2),
                  replies: replies.slice(2),
                  lines,
                  line_count,
                },
              ],
              supplier_totals: blocked
                ? []
                : suppliers.slice(0, 2).map(({ supplier_id }) => ({
                    supplier_id,
                    currency: 'USD',
                    quoted_lines: 1,
                    total_lines: 1,
                    quoted_total: '3.75',
                    delivered_total: delivered === null ? null : String(delivered),
                  })),
            };
            const before = structuredClone(request);
            for (const scope of [undefined, '001', '002', '003']) {
              const book = quoteWorkbook(request, scope);
              expect(workbookProblem(book)).toBeNull();
              const [table, totals] = book.sheets;
              const selected = suppliers.filter((v) => !scope || v.supplier_id === scope);
              expect(table.rows.map((row) => [row[0], row[1], row[5], ...row.slice(-4)])).toEqual(
                selected.map(({ supplier_id }) => {
                  const linked = supplier_id === '003';
                  const shared = linked && line_count > 1 && freight === '2';
                  const amounts = blocked
                    ? [null, null, null, null]
                    : [
                        pack * 3,
                        pack * 3 - 6,
                        shared ? null : delivered,
                        shared ? 'Shared RFQ charges' : freight === null ? 'Missing charges' : null,
                      ];
                  return [linked ? '0009' : '0008', '0001', supplier_id, ...amounts];
                }),
              );
              expect(totals?.rows.map((row) => [row[0], row[1], row[10]]) ?? []).toEqual(
                selected
                  .filter((v) => !blocked && v.supplier_id !== '003')
                  .map((v) => ['0008', v.supplier_id, delivered]),
              );
            }
            expect(request).toEqual(before);
          }
      }
});
