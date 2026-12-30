import { counter } from '../lib/remoteProtocol';
import { day } from './deliveryEvidence';
import type { ExcelWorkbook } from './excelWorkbook';
import { supplierLabel } from './supplierDelivery';

export const scoreReasons = {
  scored: 'Comparable',
  missing_promise: 'Missing commitment',
  invalid_schedule: 'Split quantities unverified',
  invalid_dates: 'Invalid timeline',
  different_issue: 'Earlier issue has evidence',
  unverified: 'Posting unverified',
  open: 'Still open',
  inspection: 'In inspection',
  returned: 'Returned stock',
  cancelled: 'Cancelled',
};

export type Commitment = {
  reference: string;
  acknowledged: string;
  promised: string;
  revision: string;
  split: boolean;
};
export type PromiseLine = {
  order_id: string;
  po_number: string;
  issued_revision: string;
  line_id: string;
  part_number: string;
  supplier_id: string;
  stock_unit: string;
  stock_quantity: string;
  completed: string | null;
  first: Commitment | null;
  latest: Commitment | null;
  status: keyof typeof scoreReasons;
};
export type Score = {
  lines: number;
  eligible: number;
  first_on_time: number;
  latest_on_time: number;
  changed: number;
};
export type SupplierScore = Score & { supplier_id: string; supplier_name: string };
export type PromiseReport = {
  as_of: string;
  order_count: number;
  limited: boolean;
  overall: Score;
  suppliers: SupplierScore[];
  items: PromiseLine[];
};

export function changedPromise(row: PromiseLine) {
  return row.status === 'scored' && row.first?.promised !== row.latest?.promised;
}

export type PromiseDrill = { supplier?: SupplierScore; mode: 'all' | 'changed' | 'excluded' };

// The table, print header and workbook must identify the same supplier, even
// when two suppliers share a name or the issue only recorded an ID.
export function promiseSelection(
  report: PromiseReport,
  detail?: PromiseDrill,
  supplier?: string,
  part?: string,
) {
  const chosen = detail?.supplier;
  const metric = chosen ?? report.overall;
  const suppliers = chosen ? [chosen] : report.suppliers;
  const rows = report.items.filter(
    (line) =>
      (!chosen || line.supplier_id === chosen.supplier_id) &&
      (detail?.mode === 'changed'
        ? changedPromise(line)
        : detail?.mode === 'excluded'
          ? line.status !== 'scored'
          : true),
  );
  const label = [
    chosen ? supplierLabel(chosen) : supplier ? 'Supplier ' + supplier : 'All suppliers',
    part && 'Part ' + part,
    detail?.mode === 'changed'
      ? 'Changed dates'
      : detail?.mode === 'excluded'
        ? 'Excluded lines'
        : 'All lines',
  ]
    .filter(Boolean)
    .join(' · ');
  return { metric, suppliers, rows, label };
}

function matches(score: Score, lines: PromiseLine[]) {
  const comparable = lines.filter((line) => line.status === 'scored');
  return (
    !!score &&
    score.lines === lines.length &&
    score.eligible === comparable.length &&
    score.first_on_time ===
      comparable.filter((line) => line.completed! <= line.first!.promised).length &&
    score.latest_on_time ===
      comparable.filter((line) => line.completed! <= line.latest!.promised).length &&
    score.changed === comparable.filter(changedPromise).length
  );
}

export function validPromises(report: PromiseReport) {
  if (
    !report ||
    !day(report.as_of) ||
    !Array.isArray(report.items) ||
    !Array.isArray(report.suppliers) ||
    typeof report.limited !== 'boolean' ||
    report.order_count > 100 ||
    (report.limited && report.order_count !== 100)
  )
    return false;
  const keys = new Set<string>();
  const issues = new Map<string, PromiseLine>();
  const groups = new Map<string, PromiseLine[]>();
  for (const row of report.items) {
    if (!row || !counter(row.order_id) || !counter(row.issued_revision)) return false;
    const key = row.order_id + ':' + row.line_id;
    const issue = issues.get(row.order_id);
    if (
      !row.line_id ||
      !row.supplier_id ||
      !row.po_number ||
      (issue &&
        (issue.issued_revision !== row.issued_revision ||
          issue.po_number !== row.po_number ||
          issue.supplier_id !== row.supplier_id)) ||
      keys.has(key) ||
      !Object.hasOwn(scoreReasons, row.status)
    )
      return false;
    keys.add(key);
    issues.set(row.order_id, row);
    if (row.status === 'scored') {
      const { first, latest, completed } = row;
      if (
        !first ||
        !latest ||
        !counter(first.revision) ||
        !counter(latest.revision) ||
        BigInt(first.revision) <= BigInt(row.issued_revision) ||
        BigInt(first.revision) > BigInt(latest.revision) ||
        (first.revision === latest.revision &&
          (first.promised !== latest.promised ||
            first.acknowledged !== latest.acknowledged ||
            first.reference !== latest.reference ||
            first.split !== latest.split)) ||
        !day(completed) ||
        completed > report.as_of ||
        first.acknowledged > latest.acknowledged ||
        [first, latest].some(
          (item) =>
            !item.reference ||
            typeof item.split !== 'boolean' ||
            !day(item.promised) ||
            !day(item.acknowledged) ||
            item.acknowledged > item.promised ||
            item.acknowledged > completed,
        )
      )
        return false;
    }
    if (!groups.has(row.supplier_id)) groups.set(row.supplier_id, []);
    groups.get(row.supplier_id)!.push(row);
  }
  if (issues.size !== report.order_count) return false;
  for (const supplier of report.suppliers) {
    if (!supplier) return false;
    const rows = groups.get(supplier.supplier_id);
    if (!rows || !matches(supplier, rows)) return false;
    groups.delete(supplier.supplier_id);
  }
  return groups.size === 0 && matches(report.overall, report.items);
}

export function promiseWorkbook(
  report: PromiseReport,
  suppliers: SupplierScore[],
  lines: PromiseLine[],
  scope: string,
): ExcelWorkbook {
  return {
    name: 'Supplier promises',
    sheets: [
      {
        name: 'Suppliers',
        columns: [
          'Supplier ID',
          'Supplier',
          'All lines',
          'Comparable',
          'On time to first',
          'On time to latest',
          'Date changed',
          'Excluded',
        ],
        rows: suppliers.map((row) => [
          row.supplier_id,
          row.supplier_name,
          row.lines,
          row.eligible,
          row.first_on_time,
          row.latest_on_time,
          row.changed,
          row.lines - row.eligible,
        ]),
      },
      {
        name: 'Delivery evidence',
        columns: [
          'Supplier ID',
          'PO',
          'Issue revision',
          'Line ID',
          'Part',
          'Stock quantity',
          'Stock unit',
          'Physical completion',
          'First reference',
          'First promise',
          'Latest reference',
          'Latest promise',
          'Result',
        ],
        rows: lines.map((row) => [
          row.supplier_id,
          row.po_number,
          row.issued_revision,
          row.line_id,
          row.part_number,
          row.stock_quantity,
          row.stock_unit,
          row.completed,
          row.first?.reference ?? null,
          row.first?.promised ?? null,
          row.latest?.reference ?? null,
          row.latest?.promised ?? null,
          scoreReasons[row.status],
        ]),
      },
      {
        name: 'Scope',
        columns: ['Report', 'Value'],
        rows: [
          ['As of', report.as_of],
          ['Issued orders in selection', report.order_count],
          ['Line selection', scope],
          [
            'History',
            report.limited ? 'Latest 100 matching Companion issues' : 'Matching Companion issues',
          ],
          [
            'Method',
            'Both rates use the same completed lines. A split uses the last promised portion.',
          ],
        ],
      },
    ],
  };
}
