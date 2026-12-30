import { COLUMNS } from '../pages/inventoryTypes';
import { sameContext } from '../lib/remoteProtocol';
import { queryInventory } from './client';
import type { InventoryResponse, InventoryQuery, InventoryRow } from './generated/types.gen';
import {
  ExcelExportProblem,
  type ExcelCell,
  type ExcelScope,
  type ExcelWorkbook,
} from './excelWorkbook';
import {
  sameInventoryList,
  type InventorySession,
  type InventorySessionState,
} from './inventorySession';
import { planningBasis } from './purchasingPlan';

const changed = 'Inventory changed during export. Review the latest results and try again.';
type Scope = 'filtered' | 'all' | readonly string[];

export function inventoryScopes(
  query: InventoryQuery,
  checked: readonly string[],
  load: (scope: Scope) => ExcelScope['load'],
): ExcelScope[] {
  const filtered = !!(
    query.search ||
    query.type_filter ||
    query.quick_filter ||
    Object.keys(query.column_filters ?? {}).length
  );
  return [
    ...(checked.length
      ? [
          {
            label: 'Checked parts (' + checked.length.toLocaleString() + ')',
            hint: 'Includes parts checked in earlier searches, in the order you checked them.',
            load: load(checked),
          },
        ]
      : []),
    ...(filtered
      ? [
          {
            label: 'All inventory',
            hint: 'Ignores your search and column filters. Your screen stays the same.',
            load: load('all'),
          },
        ]
      : []),
  ];
}

// Read the complete filtered list in service-sized batches, without moving the virtual viewport.
export async function inventoryWorkbook(
  session: InventorySession,
  basis: InventorySessionState,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
  scope: Scope = 'filtered',
): Promise<ExcelWorkbook> {
  return allRows(basis, scope, session.denyAccess, signal, progress, () => {
    const state = session.getSnapshot();
    if (!state.online || state.blocked || !sameInventoryList(state, basis))
      throw new ExcelExportProblem(changed);
  });
}

export function partsWorkbook(
  view: InventoryResponse | null,
  query: InventoryQuery,
  denyAccess: () => void,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
  scope: Scope = 'filtered',
): Promise<ExcelWorkbook> {
  return allRows(
    {
      view,
      query: {
        ...query,
        sort_field: query.sort_field ?? 'partno',
        sort_dir: query.sort_dir ?? 'asc',
        include_purchase_sizing: true,
      },
      windowStart: 0,
    },
    scope,
    denyAccess,
    signal,
    progress,
  );
}

function inventoryCells(row: InventoryRow): ExcelCell[] {
  return [
    ...COLUMNS.map(({ key, numeric }) => row[key] ?? (numeric ? null : '')),
    row.system_demand,
    row.open_purchase_supply,
    row.allocated_supply,
  ];
}

async function allRows(
  basis: Pick<InventorySessionState, 'windowStart' | 'view' | 'query'>,
  scope: Scope,
  denyAccess: () => void,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
  assertSelection?: () => void,
): Promise<ExcelWorkbook> {
  const { view } = basis;
  const checked = typeof scope === 'string' ? null : scope;
  // Clear only display filters. Retain sort, permissions and service options.
  const query =
    scope === 'filtered'
      ? basis.query
      : {
          ...basis.query,
          search: null,
          type_filter: null,
          quick_filter: null,
          column_filters: {},
        };
  function assertCurrent() {
    signal.throwIfAborted();
    assertSelection?.();
  }
  assertCurrent();
  if (!view || (scope === 'filtered' && !view.result.total) || checked?.length === 0)
    throw new ExcelExportProblem('There are no inventory results to export.');
  let total = scope === 'all' ? undefined : (checked?.length ?? view.result.total);
  const seen = new Set<string>();
  const rows: ExcelCell[][] = [];
  const columns = [
    ...COLUMNS.map(({ label }) => label),
    'System demand',
    'Open PO supply',
    'Supply applied',
    'Stock unit',
  ];
  const tooMany = 'Over 100,000 parts. Narrow your search or choose checked parts.';
  if (total !== undefined && total > 100_000) throw new ExcelExportProblem(tooMany);
  while (total === undefined || rows.length < total) {
    assertCurrent();
    const limit = total === undefined ? 500 : Math.min(500, total - rows.length);
    const batch = checked?.slice(rows.length, rows.length + limit);
    const { data, response } = await queryInventory({
      headers: { 'X-PCMRP-Contract': 'companion-v1' },
      body: {
        ...query,
        offset: batch ? 0 : rows.length,
        limit,
        include_purchase_sizing: true,
        ...(batch && { column_filters: { partno: { type: 'set', values: batch } } }),
      },
      signal,
    });
    assertCurrent();
    if (
      [401, 403, 426].includes(response?.status ?? 0) ||
      (data && (!sameContext(data.context, view.context) || data.role !== view.role))
    ) {
      denyAccess();
      throw new ExcelExportProblem('Inventory access changed. Reopen Companion to reconnect.');
    }
    if (response?.status !== 200 || data?.contract !== 'companion-v1' || !data.result?.planning)
      throw new ExcelExportProblem(
        'Could not read all inventory results. Check the connection and try again.',
      );
    total ??= data.result.total;
    if (total > 100_000) throw new ExcelExportProblem(tooMany);
    if (
      planningBasis(data) !== planningBasis(view) ||
      !Number.isSafeInteger(total) ||
      total < 1 ||
      data.result.total !== (batch?.length ?? total) ||
      !Array.isArray(data.result.items) ||
      data.result.items.length !== Math.min(limit, total - rows.length)
    )
      throw new ExcelExportProblem(changed);
    const byNumber = new Map(data.result.items.map((row) => [row.partno, row]));
    const ordered = batch ? batch.map((part) => byNumber.get(part)) : data.result.items;
    for (const row of ordered) {
      const visible = scope === 'filtered' && view.result.items[rows.length - basis.windowStart];
      if (!row?.partno || seen.has(row.partno)) throw new ExcelExportProblem(changed);
      const cells = inventoryCells(row);
      const unit = row.purchase_sizing?.stock_unit ?? null;
      // A list without purchasing detail can acquire the unit on export.
      // Everything already displayed must still agree, including blank vs zero.
      if (
        visible &&
        (inventoryCells(visible).some((cell, i) => cell !== cells[i]) ||
          (visible.purchase_sizing && visible.purchase_sizing.stock_unit !== unit))
      )
        throw new ExcelExportProblem(changed);
      seen.add(row.partno);
      rows.push([...cells, unit]);
    }
    progress(rows.length, total);
  }
  assertCurrent();
  const sort =
    COLUMNS.find((c) => c.key === query.sort_field)?.label ?? query.sort_field ?? 'Part Number';
  return {
    name: 'Inventory',
    sheets: [
      { name: 'Inventory', columns, rows },
      {
        name: 'Selection',
        columns: ['Field', 'Value'],
        rows: [
          ['Parts', rows.length],
          [
            'Scope',
            checked
              ? 'Checked parts across searches'
              : scope === 'all'
                ? 'All inventory'
                : 'Current results',
          ],
          [
            'Stock quantities',
            'A blank means the source had no quantity. Recorded zeroes are shown as 0.',
          ],
          ['Planning date', view.result.planning.as_of_date],
          ['Source captured', view.freshness.last_load ?? 'Unknown'],
          [
            'Source status',
            view.freshness.offline
              ? 'Offline copy'
              : view.freshness.is_stale
                ? 'Older snapshot'
                : 'Connected',
          ],
          ['Search', query.search ?? ''],
          ['Part type', query.type_filter ?? 'All'],
          ['Stock filter', query.quick_filter?.replaceAll('_', ' ') ?? 'All'],
          [
            'Sort',
            checked
              ? 'Order checked'
              : sort + (query.sort_dir === 'desc' ? ' descending' : ' ascending'),
          ],
          ...Object.entries(query.column_filters ?? {}).map(([key, filter]) => [
            COLUMNS.find((c) => c.key === key)?.label ?? key,
            filter.type === 'set'
              ? filter.values.join(', ')
              : [
                  filter.min != null && 'Min ' + filter.min,
                  filter.max != null && 'Max ' + filter.max,
                  filter.nonZero && 'Nonzero',
                ]
                  .filter(Boolean)
                  .join(', '),
          ]),
        ],
      },
    ],
  };
}
