import { useEffect, useState } from 'react';
import { buyerReport, type BuyerIdentity } from './purchaseClient';
import { problemText } from './purchaseBoard';
import type {
  BuyerReportQuery,
  BuyerReportResponse,
  SupplierDelivery,
  PurchaseActivity,
} from './generated/types.gen';
import { ExcelExportProblem } from './excelWorkbook';
import { sameContext } from '../lib/remoteProtocol';

export function reportSnapshot(data?: BuyerReportResponse) {
  const loaded = data?.freshness.last_load;
  return loaded
    ? 'pc/MRP snapshot · ' +
        new Date(loaded).toLocaleString() +
        (data.freshness.offline ? ' · Offline' : data.freshness.is_stale ? ' · Refresh due' : '')
    : 'pc/MRP snapshot';
}

export const activityNames = {
  open: 'Open',
  late: 'Late',
  partial: 'Partial',
  undated: 'No date',
  history: 'History',
  excluded: 'Excluded',
} as const;

export function nearReportEnd(grid: HTMLDivElement) {
  if (!grid.clientHeight || grid.scrollTop <= 0) return false;
  return grid.scrollHeight - grid.scrollTop - grid.clientHeight <= Math.max(grid.clientHeight, 400);
}

function compatible(first: BuyerReportResponse, next: BuyerReportResponse) {
  type Stamp = { planning_snapshot?: string | null; planning_day?: string | null };
  const prior: Stamp = first.result as Stamp;
  const current: Stamp = next.result as Stamp;
  const a = first.result.performance;
  const b = next.result.performance;
  if (
    prior.planning_snapshot !== current.planning_snapshot ||
    prior.planning_day !== current.planning_day ||
    a?.as_of !== b?.as_of ||
    a?.supplier_total !== b?.supplier_total ||
    (a &&
      b &&
      (Object.keys(a.overall) as Array<keyof typeof a.overall>).some(
        (key) => a.overall[key] !== b.overall[key],
      )) ||
    !next.result.captured ||
    !sameContext(first.context, next.context) ||
    first.role !== next.role ||
    first.generation_id !== next.generation_id ||
    first.policy_revision !== next.policy_revision ||
    first.freshness.last_load !== next.freshness.last_load ||
    first.result.late_count !== next.result.late_count ||
    first.result.total !== next.result.total
  ) {
    throw new ExcelExportProblem(
      'The purchase snapshot changed. Refresh the report before continuing.',
    );
  }
}
type PageSource<Row> = {
  rows: (data: BuyerReportResponse) => Row[];
  total: (data: BuyerReportResponse) => number;
  page: (offset: number, limit?: number) => Partial<BuyerReportQuery>;
  check?: (rows: Row[]) => void;
};
const lines: PageSource<PurchaseActivity> = {
  rows: (data) => data.result.items,
  total: (data) => data.result.total,
  page: (offset, limit) => (limit === undefined ? { offset } : { offset, limit }),
};
const suppliers: PageSource<SupplierDelivery> = {
  rows: (data) => data.result.performance?.suppliers ?? [],
  total: (data) => data.result.performance?.supplier_total ?? -1,
  page: (supplier_offset, supplier_limit) =>
    supplier_limit === undefined ? { supplier_offset } : { supplier_offset, supplier_limit },
  check(rows) {
    if (new Set(rows.map((r) => r.supplier_id)).size !== rows.length)
      throw new ExcelExportProblem(
        'The report contains duplicate supplier IDs. Refresh and try again.',
      );
  },
};

function appendPage(prior: BuyerReportResponse, data: BuyerReportResponse, summary: boolean) {
  compatible(prior, data);
  const performance = data.result.performance;
  const result = { ...data.result };
  if (summary && performance) {
    const rows = [...suppliers.rows(prior), ...performance.suppliers];
    suppliers.check?.(rows);
    result.performance = { ...performance, suppliers: rows };
  } else {
    result.items = [...prior.result.items, ...result.items];
  }
  return { ...data, result };
}

export function useBuyerActivity(
  buyer: BuyerIdentity,
  query: BuyerReportQuery,
  active: boolean,
  epoch = 0,
  summary = false,
) {
  type Selection = { key: string; query: BuyerReportQuery };
  const [loaded, setLoaded] = useState<Selection & { data: BuyerReportResponse }>();
  const [failure, setFailure] = useState<Selection & { text: string }>();
  const [after, setAfter] = useState<Selection & { from: BuyerReportResponse }>();
  const key = JSON.stringify([query, epoch, buyer.context, summary]);
  // A return to an earlier filter starts at row one. Drilling into the same
  // supplier list keeps its memoized query, loaded rows and scroll position.
  const current = <T extends Selection>(state: T | undefined) =>
    state?.key === key && state.query === query ? state : undefined;
  // A retry of the same offset has the same previous data, but is a new request.
  const request = current(after);
  useEffect(() => {
    if (!active) return;
    const ctl = new AbortController();
    const source = summary ? suppliers : lines;
    const prior = request?.from;
    const offset = prior ? source.rows(prior).length : 0;
    void buyerReport(buyer, { ...query, ...source.page(offset) }, ctl.signal)
      .then((data) => {
        if (ctl.signal.aborted) return;
        if (prior) {
          const length = source.rows(data).length;
          if (length === 0 || offset + length > source.total(data))
            throw new Error('The next set of rows was incomplete. Retry or refresh the report.');
        }
        setLoaded({ key, query, data: prior ? appendPage(prior, data, summary) : data });
        setFailure(undefined);
      })
      .catch((error) => {
        if (!ctl.signal.aborted) setFailure({ key, query, text: problemText(error) });
      });
    return () => ctl.abort();
  }, [active, buyer, key, query, request, summary]);
  const problem = current(failure)?.text ?? '';
  const data = current(loaded)?.data;
  const busy = !problem && (!data || data === request?.from);
  return {
    data,
    problem,
    busy,
    more: () => {
      const source = summary ? suppliers : lines;
      if (active && data && !busy && source.rows(data).length < source.total(data)) {
        setFailure(undefined);
        setAfter({ key, query, from: data });
      }
    },
  };
}

function collector<Row>(source: PageSource<Row>) {
  return async function collect(
    buyer: BuyerIdentity,
    query: BuyerReportQuery,
    first: BuyerReportResponse,
    signal: AbortSignal,
    progress: (done: number, total: number) => void,
  ) {
    signal.throwIfAborted();
    const rows = [...source.rows(first)];
    const count = source.total(first);
    if (
      !first.result.captured ||
      !sameContext(first.context, buyer.context) ||
      (query.offset ?? 0) !== 0 ||
      (query.supplier_offset ?? 0) !== 0 ||
      !Number.isSafeInteger(count) ||
      rows.length > count ||
      (!rows.length && count)
    ) {
      throw new ExcelExportProblem(
        'The purchase report is incomplete. Refresh to reload its first page.',
      );
    }
    source.check?.(rows);
    progress(rows.length, count);
    while (rows.length < count) {
      signal.throwIfAborted();
      const limit = Math.min(250, count - rows.length);
      const next = await buyerReport(
        buyer,
        { ...query, ...source.page(rows.length, limit) },
        signal,
      );
      signal.throwIfAborted();
      compatible(first, next);
      const batch = source.rows(next);
      if (batch.length !== limit) {
        throw new ExcelExportProblem(
          'The service returned an incomplete report. Refresh and try again.',
        );
      }
      rows.push(...batch);
      source.check?.(rows);
      progress(rows.length, count);
    }
    signal.throwIfAborted();
    return rows;
  };
}

export const collectActivity = collector(lines);
export const collectSuppliers = collector(suppliers);
