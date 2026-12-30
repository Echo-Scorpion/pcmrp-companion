import type { InventoryRow } from './generated/types.gen';

export const leadSources = {
  override: 'Part override',
  pcmrp: 'pc/MRP',
  type_default: 'Part type default',
  global_default: 'Global default',
};

// Display-only projection of the first uncovered order in the shared plan.
// Calendar dates stay in UTC to avoid changing the day at a DST boundary.
export function latestStart(row: InventoryRow): string | null {
  const need = row.replenishment_basis?.first_order_need;
  if (!need || row.to_make <= 0 || !Number.isFinite(row.lead_days) || row.lead_days <= 0)
    return null;
  const start = new Date(need + 'T00:00:00Z');
  if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0, 10) !== need) return null;
  start.setUTCDate(start.getUTCDate() - Math.ceil(row.lead_days));
  return start.getUTCFullYear() > 0 ? start.toISOString().slice(0, 10) : null;
}

// null retains the original order, an empty string ranks without a cutoff.
// Unscheduled shortages must remain visible for manual review.
export function scheduleShortages(rows: InventoryRow[], cutoff: string | null) {
  if (cutoff === null) return rows;
  return rows
    .map((row) => ({ row, start: latestStart(row) }))
    .filter(
      ({ row, start }) =>
        !cutoff || !start || start <= cutoff || row.replenishment_basis?.has_undated_order,
    )
    .sort((a, b) =>
      a.start === b.start ? 0 : !a.start ? 1 : !b.start || a.start < b.start ? -1 : 1,
    )
    .map(({ row }) => row);
}
