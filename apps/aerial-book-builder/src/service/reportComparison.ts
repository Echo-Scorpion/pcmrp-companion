import Big from 'big.js';
import type { ReportSnapshot, ReportTableRow } from './generated/types.gen';

export type SavedReport = Omit<ReportSnapshot, 'items'> & { items: ReportTableRow[] };
type RowChange = {
  before: ReportTableRow;
  after: ReportTableRow;
  delta: Record<'qty_required' | 'on_hand' | 'net_needed' | 'lead_days', string>;
};

function sameList(a: string[] = [], b: string[] = []) {
  const sorted = [...b].sort();
  return a.length === b.length && [...a].sort().every((value, index) => value === sorted[index]);
}

export function compareReports(left: SavedReport, right: SavedReport) {
  const sameScope =
    sameList(left.scope.sales_order, right.scope.sales_order) &&
    sameList(left.scope.aerials, right.scope.aerials) &&
    sameList(left.scope.unit_types, right.scope.unit_types);
  const rootsChanged = !sameList(left.root_parts, right.root_parts);
  const oldRows = new Map(left.items.map((item) => [item.part_number, item]));
  const newRows = new Map(right.items.map((item) => [item.part_number, item]));
  const filters: string[] = [];
  if (left.filter_needs_only !== right.filter_needs_only) filters.push('Needs manufacturing only');
  if (!sameList(left.filter_types, right.filter_types)) filters.push('Part types');
  if (left.filter_search === null || right.filter_search === null)
    filters.push('Search text unavailable');
  else if (left.filter_search !== right.filter_search) filters.push('Search text');
  const added: ReportTableRow[] = [];
  const removed: ReportTableRow[] = [];
  const changed: RowChange[] = [];
  if (sameScope) {
    for (const [part, before] of oldRows) {
      const after = newRows.get(part);
      if (!after) {
        removed.push(before);
        continue;
      }
      const difference = (key: keyof RowChange['delta']) =>
        new Big(after[key]).minus(before[key]).toFixed();
      const delta = {
        qty_required: difference('qty_required'),
        on_hand: difference('on_hand'),
        net_needed: difference('net_needed'),
        lead_days: difference('lead_days'),
      };
      if (
        Object.values(delta).some((value) => value !== '0') ||
        before.description !== after.description ||
        before.ticket_type !== after.ticket_type ||
        before.lead_source !== after.lead_source
      )
        changed.push({ before, after, delta });
    }
    for (const [part, item] of newRows) if (!oldRows.has(part)) added.push(item);
    if (!filters.length && left.table_id === right.table_id && (added.length || removed.length))
      filters.push('Selected rows');
  }
  return { sameScope, rootsChanged, filters, added, removed, changed };
}
