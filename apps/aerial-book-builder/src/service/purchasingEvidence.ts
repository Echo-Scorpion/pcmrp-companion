import type { DetailResponse, Evidence, InventoryRow } from './generated/types.gen';
import { planningPartNumber } from './deliveryEvidence';
import { planningBasis } from './purchasingPlan';

export type EvidenceRow = Evidence['demands'][number];
const quantity = new Intl.NumberFormat(undefined, { maximumFractionDigits: 20 });
export function formatPurchasingQuantity(value: number, unit?: string | null) {
  return [quantity.format(value), unit].filter(Boolean).join(' ');
}

export function deliveryWarnings(row: InventoryRow) {
  const risk = row.delivery_risk;
  if (!risk) return [];
  const units = (value: number) => formatPurchasingQuantity(value, row.purchase_sizing?.stock_unit);
  return [
    risk.after_need > 0 && `${units(risk.after_need)} after need`,
    risk.overdue > 0 && `${units(risk.overdue)} overdue`,
    risk.unknown_date > 0 && `${units(risk.unknown_date)} date unknown`,
  ].filter((label): label is string => typeof label === 'string');
}

// The screen, print layout and spreadsheet all use the same service decision.
export function replenishmentAction(row: InventoryRow): string {
  const sizing = row.purchase_sizing!;
  switch (sizing.status) {
    case 'no_shortage':
      return 'No shortage';
    case 'make_in_house':
      return 'Make ' + formatPurchasingQuantity(row.to_make, sizing.stock_unit);
    case 'review_sourcing':
      return 'Verify make or buy';
    case 'review_supply':
      return sizing.review_reasons.includes('unreviewed_inventory')
        ? 'Review stock eligibility'
        : sizing.review_reasons.includes('purchase_supply_reconciliation')
          ? 'Review PO balance'
          : 'Review open PO';
    case 'review_units':
      return 'Verify purchase units';
    default:
      return sizing.status === 'sized' && sizing.purchase_quantity != null
        ? 'Buy ' + formatPurchasingQuantity(sizing.purchase_quantity, sizing.purchase_unit)
        : 'Pack size unknown';
  }
}

export function matchesPurchasingRow(detail: DetailResponse, row: InventoryRow, basis: string) {
  const { result } = detail;
  const evidence = result?.evidence;
  const part = planningPartNumber(row.partno);
  return (
    detail.contract === 'companion-v1' &&
    !!evidence &&
    result.authoritative_path === 'canonical' &&
    planningBasis(detail) === basis &&
    result.system_demand === row.system_demand &&
    result.on_hand === row.planning_eligible_on_hand &&
    result.open_purchase_supply === row.open_purchase_supply &&
    result.allocated_supply === row.allocated_supply &&
    result.net_needed === row.to_make &&
    Number.isFinite(result.inventory_deficit) &&
    [
      evidence.demands,
      evidence.supply,
      evidence.allocations,
      evidence.shortages,
      evidence.inventory_deficits,
    ].every(
      (lines) =>
        Array.isArray(lines) &&
        lines.every((line) => line?.part_number === part && Number.isFinite(line.quantity)),
    ) &&
    (row.to_make === 0 || evidence.shortages.length > 0)
  );
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

function salesLine(id: string) {
  // The last number distinguishes repeated demand. It is not the sales order's printed line number.
  const match = /^demand:([^:/]+):([^:/]+):\d+$/.exec(id);
  return match && { order: match[1], root: match[2] };
}

export function demandSource(line: EvidenceRow) {
  const id = text(line.planning_demand_id);
  const sales = salesLine(id);
  const minimum = line.kind === 'minimum_stock' && id.startsWith('minimum-stock:');
  const deficit = line.kind === 'inventory_deficit' && id.startsWith('inventory-deficit:');
  const root = sales?.root || (minimum || deficit ? id.slice(id.indexOf(':') + 1) : '');
  const title = sales
    ? `SO ${sales.order}`
    : minimum
      ? `Shelf minimum for ${root}`
      : deficit
        ? `Stock deficit for ${root}`
        : id || 'Source unavailable';
  const demand = text(line.demand_id);
  const path = id && demand.startsWith(id + '/') ? demand.slice(id.length + 1) : '';
  const parts = path.split('/').map((segment) => /^[^:/]+:([^:/]+)$/.exec(segment)?.[1]);
  // Keep the original path if a source identifier contains reserved delimiters.
  const route =
    path && root && parts.every(Boolean) && parts.at(-1) === line.part_number
      ? [root, ...parts].join(' → ')
      : path
        ? [root, path].filter(Boolean).join(' → ')
        : sales?.root;
  const explanation =
    deficit && root
      ? root === line.part_number
        ? 'Eligible stock started below zero. The deficit brings it back to zero before any shelf minimum.'
        : root +
          ' started below zero in eligible stock. This quantity covers components needed to rebuild it.'
      : undefined;
  return { title, route, explanation };
}

export function supplySource(line: EvidenceRow) {
  const id = text(line.supply_id);
  const prefix = `supply:area:${line.part_number}:`;
  if (line.kind === 'inventory_area' && id.startsWith(prefix))
    return `Stock area ${id.slice(prefix.length)}`;
  if (line.kind === 'aggregate_on_order') return 'pc/MRP on-order balance';
  const match = /^pcmrp-po-line:([^:]+):([^:]+)(?::arrival:(\d{4}-\d{2}-\d{2}))?$/.exec(id);
  if (line.kind === 'purchase_line' && match) {
    try {
      const line = `PO ${decodeURIComponent(match[1])} · line ${decodeURIComponent(match[2])}`;
      return match[3] ? `${line} · accepted ${match[3]}` : line;
    } catch {
      /* Preserve the original source identifier if it cannot be decoded. */
    }
  }
  return id || 'Source unavailable';
}

export function supplyEligibility(line: EvidenceRow) {
  if (line.kind === 'aggregate_on_order') return 'Reconcile with PO lines';
  const reasons = Array.isArray(line.reason_codes) ? line.reason_codes : [];
  if (reasons.includes('purchase_supply_hold')) return 'On hold';
  if (line.peg_demand_id) {
    const peg = text(line.peg_demand_id);
    const sales = salesLine(peg);
    return `${line.eligible ? 'Reserved for' : 'Unavailable · reserved for'} ${sales ? 'SO ' + sales.order : peg}`;
  }
  if (reasons.includes('purchase_supply_status')) return 'Excluded by PO status';
  if (line.eligible) return 'Eligible';
  return line.kind === 'inventory_area' ? 'Excluded by stock policy' : 'Excluded';
}
