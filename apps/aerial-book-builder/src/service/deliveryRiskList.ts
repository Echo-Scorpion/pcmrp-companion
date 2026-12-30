import { compileSearch } from '../lib/search';
import { planningPartNumber } from './deliveryEvidence';
import type { InventoryRow } from './generated/types.gen';
import { demandSource } from './purchasingEvidence';

export const riskFilters = {
  all: 'All risks',
  after_need: 'Due after need',
  overdue: 'Overdue',
  unknown_date: 'Missing date',
  held: 'On hold',
  mrp_date_locked: 'MRP Date Lock',
};

export type RiskFilter = keyof typeof riskFilters;

function firstNeed(row: InventoryRow) {
  const affected = row.delivery_risk?.first_demand;
  if (affected) return affected.need_by_date;
  return row.to_make ? row.replenishment_basis?.first_order_need : undefined;
}

export function firstSource(row: InventoryRow) {
  const affected = row.delivery_risk?.first_demand;
  return affected && demandSource({ ...affected, part_number: planningPartNumber(row.partno) });
}

// This list has only the first affected need. Other orders are in the part detail.
export function matchingDeliveryRisks(rows: InventoryRow[], filter: RiskFilter, query: string) {
  const accepts = compileSearch(query);
  return rows
    .filter((row) => {
      const risk = row.delivery_risk;
      if (!risk || (filter !== 'all' && !risk[filter])) return false;
      if (!query) return true;
      const source = firstSource(row);
      return accepts(
        row.partno,
        row.descript,
        row.parttype,
        source?.title,
        source?.route,
        firstNeed(row),
      );
    })
    .sort((a, b) => {
      const first = firstNeed(a);
      const second = firstNeed(b);
      if (!first || !second) return Number(!first) - Number(!second);
      return first.localeCompare(second);
    });
}

export const pageSize = 40;

export function deliveryPage(matches: InventoryRow[], requested: number) {
  // A refreshed plan can remove the last page while the review is open.
  const finalOffset = Math.max(0, Math.ceil(matches.length / pageSize) - 1) * pageSize;
  const offset = Math.min(requested, finalOffset);
  return { offset, items: matches.slice(offset, offset + pageSize) };
}
