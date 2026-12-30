import type {
  BuyerReportQuery,
  BuyerReportResponse,
  DeliveryCounts,
  PurchaseActivity,
  SupplierDelivery,
} from './generated/types.gen';
import { ExcelExportProblem, type ExcelWorkbook } from './excelWorkbook';
import { excelDecimal } from './purchaseDecimal';
import { purchaseDateReview } from './purchaseProjection';

export type Outcome = NonNullable<PurchaseActivity['outcome']>;
export const outcomes = {
  on_time: 'On time',
  late: 'Late',
  open_overdue: 'Overdue',
  open: 'Other open',
  closed_short: 'Closed short',
  missing: 'Check data',
  excluded: 'Excluded',
} satisfies Record<Outcome, string>;
export const deliveryKeys = Object.keys(outcomes) as Outcome[];
export type DeliveryRows = { suppliers: SupplierDelivery[] } | { lines: PurchaseActivity[] };

export const deliveryBasis =
  'For each PO line received in full, we compare the last receipt with the current due date in pc/MRP. Each eligible line counts once.';
export const omissions =
  'A due date or last receipt before the PO date keeps a delivery out of the rate. “Check data” covers missing or conflicting dates and unusable quantities. Open, closed short and excluded lines stay separate. Inspection results do not affect the rate.';
export const rangeNote =
  'Both dates are inclusive. A date filter leaves out lines without a due date.';

export function supplierLabel(row: Pick<SupplierDelivery, 'supplier_id' | 'supplier_name'>) {
  return [row.supplier_name, row.supplier_id].filter(Boolean).join(' · ') || 'No supplier ID';
}

export function supplierRate(hits: number, eligible: number) {
  if (!eligible) return '—';
  // Scale the integer count first. Dividing first turns 201 / 400 into
  // 502.49999999999994 tenths of a percent and rounds the tie downward.
  const percent = Math.round((1000 * hits) / eligible) / 10;
  if (percent === 100 && hits !== eligible) return '>99.9%';
  if (percent === 0 && hits) return '<0.1%';
  return percent + '%';
}

export function deliveryRate(counts: DeliveryCounts) {
  return supplierRate(counts.on_time, counts.eligible);
}

export function deliveryWorkbook(
  rows: DeliveryRows,
  query: BuyerReportQuery,
  snapshot: BuyerReportResponse,
): ExcelWorkbook {
  const descriptions = 'lines' in rows && rows.lines.some((item) => item.inventory_description);
  const performance = snapshot.result.performance;
  if (
    !performance ||
    ('lines' in rows && rows.lines.some((r) => !r.outcome || !outcomes[r.outcome]))
  ) {
    throw new ExcelExportProblem('The delivery evidence is incomplete. Refresh before exporting.');
  }
  return {
    name: 'Supplier delivery',
    sheets: [
      'suppliers' in rows
        ? {
            name: 'Suppliers',
            columns: [
              'Supplier ID',
              'Supplier',
              'Total lines',
              'Eligible lines',
              'On time',
              'Late',
              'On time (%)',
              'Overdue',
              'Other open',
              'Closed short',
              outcomes.missing,
              'Excluded',
            ],
            rows: rows.suppliers.map((r) => [
              r.supplier_id,
              r.supplier_name,
              r.total,
              r.eligible,
              r.on_time,
              r.late,
              r.eligible ? (r.on_time / r.eligible) * 100 : null,
              r.open_overdue,
              r.open,
              r.closed_short,
              r.missing,
              r.excluded,
            ]),
          }
        : {
            name: 'PO lines',
            columns: [
              'Supplier ID',
              'Supplier',
              'PO',
              'Item',
              'Part',
              'Outcome',
              'Original required',
              'Due',
              'Last receipt',
              'Ordered',
              'Received',
              'Order unit',
              'PO status',
              'PO date',
              'Date review',
              ...(descriptions ? ['Inventory description'] : []),
            ],
            rows: rows.lines.map((r) => [
              r.supplier_id,
              r.supplier_name,
              r.po_number,
              r.item_number,
              r.part_number,
              outcomes[r.outcome!],
              r.original_required ?? null,
              r.due_date,
              r.last_receipt,
              excelDecimal(r.ordered),
              excelDecimal(r.received),
              r.unit,
              r.status,
              r.order_date,
              purchaseDateReview(r),
              ...(descriptions ? [r.inventory_description ?? null] : []),
            ]),
          },
      {
        name: 'Selection',
        columns: ['Field', 'Value'],
        rows: [
          ['As of', performance.as_of],
          ['Due from', query.due_from ?? null],
          ['Due through', query.due_to ?? null],
          ['Search', query.search ?? null],
          ['Part', query.part_number ?? null],
          ['Supplier ID', query.missing_supplier ? 'Without ID' : (query.supplier_id ?? null)],
          ['Outcome', query.outcome ? outcomes[query.outcome] : 'All'],
          ['Source loaded', snapshot.freshness.last_load ?? null],
          ['Snapshot', snapshot.generation_id],
          [
            'Source status',
            snapshot.freshness.offline
              ? 'Offline'
              : snapshot.freshness.is_stale
                ? 'Refresh due'
                : 'Current',
          ],
          ['Basis', deliveryBasis],
          ['Eligibility', omissions],
          ['Period', rangeNote],
        ],
      },
    ],
  };
}
