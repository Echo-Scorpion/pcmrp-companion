import type { InventoryRow, PlanningDetail } from './generated/types.gen';
import type { EvidenceRow } from './purchasingEvidence';

export const timingLabels = new Map([
  ['purchase_delivery_after_need', 'After need'],
  ['purchase_delivery_overdue', 'Overdue'],
  ['purchase_delivery_date_missing', 'PO date unknown'],
  ['demand_need_date_missing', 'Need date unknown'],
]);

// Inventory retains the original spelling for display. The planning snapshot
// keys parts and BOM occurrences by the trimmed, uppercase part number.
export function planningPartNumber(value: unknown) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

export function day(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000'))
    return false;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function identity(value: unknown): value is string {
  return typeof value === 'string' && !!value && value === value.trim();
}

function linkedDemand(root: unknown, id: unknown, kind: unknown, part: string) {
  if (!identity(root) || !identity(id)) return false;
  const sales = kind == null && /^demand:.+:.+:[1-9]\d*$/.test(root);
  if (
    !sales &&
    !(kind === 'minimum_stock' && root.startsWith('minimum-stock:')) &&
    !(kind === 'inventory_deficit' && root.startsWith('inventory-deficit:'))
  )
    return false;
  if (id !== root) {
    if (!id.startsWith(root + '/')) return false;
    // Repeated source item/part pairs retain the planner's #2, #3, … suffix.
    return id.endsWith(':' + part) || id.replace(/#(?:[2-9]|[1-9]\d+)$/, '').endsWith(':' + part);
  }
  const rootPart = sales ? root.slice(0, root.lastIndexOf(':')) : root;
  return rootPart.endsWith(':' + part);
}

const quantity = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

// The service sums decimals before publishing JSON numbers. Allow for the
// last binary digits when checking those numbers together (e.g. 0.1 + 0.2).
function agrees(a: number, b: unknown, terms = 3) {
  return (
    quantity(a) && quantity(b) && Math.abs(a - b) <= (terms + 1) * Number.EPSILON * Math.max(a, b)
  );
}

function fits(value: number, limit: number) {
  return value <= limit || agrees(value, limit);
}

export function validDeliverySummary(row: InventoryRow) {
  const basis = row.replenishment_basis;
  if (
    basis != null &&
    ((basis.first_order_need !== null && !day(basis.first_order_need)) ||
      typeof basis.has_undated_order !== 'boolean' ||
      !['make', 'buy', 'review'].includes(basis.sourcing))
  )
    return false;
  const risk = row.delivery_risk;
  if (risk == null) return true;
  const { after_need, overdue, unknown_date, held, allocated_purchase_supply, first_demand } = risk;
  if (
    ![
      after_need,
      overdue,
      unknown_date,
      held,
      allocated_purchase_supply,
      row.allocated_supply,
      row.open_purchase_supply,
    ].every(quantity)
  )
    return false;
  const applied = after_need + overdue + unknown_date;
  if (
    !fits(applied, allocated_purchase_supply) ||
    !fits(allocated_purchase_supply, row.allocated_supply) ||
    !fits(allocated_purchase_supply + held, row.open_purchase_supply)
  )
    return false;
  if (!applied) return held > 0 && row.to_make > 0 && first_demand === null;
  if (!first_demand) return false;
  const { demand_id, planning_demand_id, kind, need_by_date } = first_demand;
  const { inventory_deficit, required_quantity } = first_demand;
  return (
    kind !== undefined &&
    linkedDemand(planning_demand_id, demand_id, kind, planningPartNumber(row.partno)) &&
    (day(need_by_date) || (need_by_date === null && !after_need)) &&
    ((inventory_deficit == null && required_quantity == null) ||
      (quantity(inventory_deficit) &&
        inventory_deficit > 0 &&
        quantity(required_quantity) &&
        fits(inventory_deficit, required_quantity)))
  );
}

function byId(lines: EvidenceRow[], key: string) {
  const index = new Map<unknown, EvidenceRow>();
  for (const line of lines) {
    if (!identity(line?.[key]) || index.has(line[key])) return null;
    index.set(line[key], line);
  }
  return index;
}

function matchesWarning(
  line: EvidenceRow,
  source: EvidenceRow,
  demand: EvidenceRow,
  warning: EvidenceRow | undefined,
  asOf: string,
) {
  const reasons = line.timing_reasons;
  const need = demand.need_by_date;
  const due = source.available_date;
  if (
    !Array.isArray(reasons) ||
    !day(asOf) ||
    (need !== null && !day(need)) ||
    (due !== null && !day(due))
  )
    return false;
  // The allocation and PO can agree on an incomplete warning. Check all
  // independent facts before showing advice, especially for a locked line.
  const flags = new Set(reasons);
  if (
    flags.size !== reasons.length ||
    reasons.some((reason) => !timingLabels.has(reason)) ||
    flags.has('purchase_delivery_date_missing') !== (due === null) ||
    flags.has('demand_need_date_missing') !== (need === null) ||
    flags.has('purchase_delivery_overdue') !== (due !== null && due < asOf) ||
    flags.has('purchase_delivery_after_need') !== (due !== null && need !== null && due > need)
  )
    return false;
  if (!reasons.length) return !warning && line.timing_bucket === 'by_need';
  const codes = warning?.reason_codes;
  if (
    !warning ||
    warning.need_by_date !== need ||
    !Array.isArray(codes) ||
    codes.length !== reasons.length ||
    !reasons.every((reason, i) => typeof reason === 'string' && reason === codes[i])
  )
    return false;
  // Verify the planner's single accounting bucket. Never repair a response
  // locally or add the same allocation to more than one total.
  if (flags.has('purchase_delivery_overdue')) return line.timing_bucket === 'overdue';
  if (flags.has('purchase_delivery_after_need')) return line.timing_bucket === 'after_need';
  return line.timing_bucket === 'unknown_date';
}

export type DeliveryLinks = {
  byDemand: ReadonlyMap<unknown, EvidenceRow>;
  bySupply: ReadonlyMap<unknown, EvidenceRow>;
  deficits: ReadonlyMap<unknown, EvidenceRow>;
  shortages: ReadonlyMap<unknown, EvidenceRow>;
};

function demandLinks(row: InventoryRow, result: PlanningDetail) {
  const evidence = result.evidence;
  const byDemand = byId(evidence.demands, 'demand_id');
  const deficits = byId(evidence.inventory_deficits, 'demand_id');
  const shortages = byId(evidence.shortages, 'demand_id');
  if (!byDemand || !deficits || !shortages) return null;
  const part = planningPartNumber(row.partno);
  let orders = 0;
  let shelf = 0;
  for (const line of byDemand.values()) {
    if (
      !linkedDemand(line.planning_demand_id, line.demand_id, line.kind, part) ||
      !quantity(line.quantity) ||
      (line.need_by_date !== null && !day(line.need_by_date))
    )
      return null;
    // A stock target's components remain shelf demand. Its linked stock
    // deficit is a separate balance and never increases gross demand.
    if (line.kind) shelf += line.quantity;
    else orders += line.quantity;
  }
  if (
    !agrees(orders, row.order_demand, byDemand.size) ||
    !agrees(shelf, row.shelf_demand, byDemand.size) ||
    !agrees(orders + shelf, result.system_demand, byDemand.size + 1)
  )
    return null;
  let deficit = 0;
  for (const line of deficits.values()) {
    const demand = byDemand.get(line.demand_id);
    if (
      !demand ||
      demand.planning_demand_id !== line.planning_demand_id ||
      !quantity(demand.quantity) ||
      !quantity(line.quantity) ||
      !line.quantity
    )
      return null;
    if (
      (row.delivery_risk || row.replenishment_basis || line.required_quantity != null) &&
      (!quantity(line.required_quantity) ||
        !agrees(line.required_quantity, demand.quantity + line.quantity))
    )
      return null;
    deficit += line.quantity;
  }
  if (!agrees(deficit, result.inventory_deficit, deficits.size)) return null;
  const first = row.delivery_risk?.first_demand;
  if (first) {
    const linked = deficits.get(first.demand_id);
    if (
      (first.inventory_deficit ?? null) !== (linked?.quantity ?? null) ||
      (first.required_quantity ?? null) !== (linked?.required_quantity ?? null)
    )
      return null;
  }
  let short = 0;
  for (const line of shortages.values()) {
    if (!byDemand.has(line.demand_id) || !quantity(line.quantity)) return null;
    short += line.quantity;
  }
  if (!agrees(short, result.net_needed, shortages.size)) return null;
  return { byDemand, deficits, shortages };
}

function supplyLinks(row: InventoryRow, result: PlanningDetail) {
  const { supply, allocations } = result.evidence;
  const bySupply = byId(supply, 'supply_id');
  if (!bySupply) return null;
  const applied = new Set(allocations.map((line) => line.supply_id));
  const warnings = new Map<unknown, Map<unknown, EvidenceRow>>();
  let open = 0;
  let held = 0;
  for (const source of supply) {
    if (source.kind !== 'purchase_line' || !source.open_commitment) continue;
    if (
      !quantity(source.quantity) ||
      (source.available_date !== null && !day(source.available_date))
    )
      return null;
    open += source.quantity;
    const reasons = source.reason_codes;
    if (Array.isArray(reasons) && reasons.includes('purchase_supply_hold')) {
      if (applied.has(source.supply_id)) return null;
      held += source.quantity;
    }
    if (applied.has(source.supply_id) && (row.delivery_risk || row.replenishment_basis)) {
      if (!Array.isArray(source.timing_warnings)) return null;
      const index = byId(source.timing_warnings, 'planning_demand_id');
      if (!index) return null;
      warnings.set(source.supply_id, index);
    }
  }
  if (!agrees(open, result.open_purchase_supply, supply.length)) return null;
  // A spare hold is deliberately omitted from a stock-covered row.
  if (
    (row.delivery_risk || (row.replenishment_basis && row.to_make > 0)) &&
    !agrees(held, row.delivery_risk?.held ?? 0, supply.length)
  )
    return null;
  return { bySupply, warnings };
}

export function hasMrpDateLock(line: EvidenceRow) {
  return (
    line.kind === 'purchase_line' && line.open_commitment === true && line.mrp_date_locked === true
  );
}

// Match the verified allocation. A PO can also carry warnings for other orders.
export function dateLockCheck(line: EvidenceRow, source: EvidenceRow, demand?: EvidenceRow) {
  const reasons = line.timing_reasons;
  if (!demand || demand.kind != null || !hasMrpDateLock(source) || !Array.isArray(reasons))
    return null;
  const missingNeed = reasons.includes('demand_need_date_missing');
  if (reasons.includes('purchase_delivery_date_missing')) return missingNeed ? 'both' : 'delivery';
  if (missingNeed) return 'need';
  if (!reasons.includes('purchase_delivery_after_need')) return null;
  return reasons.includes('purchase_delivery_overdue') ? 'missed' : 'expedite';
}

export function deliveryLinks(row: InventoryRow, result: PlanningDetail): DeliveryLinks | null {
  const { allocations } = result.evidence;
  const needs = demandLinks(row, result);
  const incoming = supplyLinks(row, result);
  if (!needs || !incoming || !byId(allocations, 'allocation_id')) return null;
  const { bySupply, warnings } = incoming;
  const risk = row.delivery_risk;
  const first = risk?.first_demand;
  let matched = !first;
  let lockExplained = risk?.mrp_date_locked !== true;
  const totals = { after_need: 0, overdue: 0, unknown_date: 0 };
  let applied = 0;
  let purchases = 0;
  const used = new Map<unknown, number>();
  const appliedByDemand = new Map<unknown, number>();
  for (const line of allocations) {
    const demand = needs.byDemand.get(line.demand_id);
    const source = bySupply.get(line.supply_id);
    if (
      !demand ||
      !source ||
      source.eligible !== true ||
      !quantity(line.quantity) ||
      !line.quantity ||
      !quantity(source.quantity)
    )
      return null;
    const amount = (used.get(line.supply_id) ?? 0) + line.quantity;
    if (amount > source.quantity && !agrees(amount, source.quantity, allocations.length))
      return null;
    used.set(line.supply_id, amount);
    appliedByDemand.set(line.demand_id, (appliedByDemand.get(line.demand_id) ?? 0) + line.quantity);
    applied += line.quantity;
    if (source.kind === 'inventory_area') continue;
    if (source.kind !== 'purchase_line' || source.open_commitment !== true) return null;
    purchases += line.quantity;
    if (!risk && !row.replenishment_basis) continue;
    const warning = warnings.get(line.supply_id)?.get(demand.planning_demand_id);
    if (!matchesWarning(line, source, demand, warning, result.as_of_date)) return null;
    if (!lockExplained && dateLockCheck(line, source, demand)) lockExplained = true;
    const bucket = line.timing_bucket;
    if (bucket === 'by_need') continue;
    if (bucket !== 'after_need' && bucket !== 'overdue' && bucket !== 'unknown_date') return null;
    // A different affected order can reconcile to the same totals. Verify
    // the earliest date, preferring a customer need over a same-day target.
    if (
      !first ||
      (typeof demand.need_by_date === 'string' &&
        (!first.need_by_date || demand.need_by_date < first.need_by_date)) ||
      (demand.need_by_date === first.need_by_date && first.kind && !demand.kind)
    )
      return null;
    totals[bucket] += line.quantity;
    if (
      first.demand_id === line.demand_id &&
      first.planning_demand_id === demand.planning_demand_id &&
      first.need_by_date === demand.need_by_date &&
      first.kind === (demand.kind ?? null)
    )
      matched = true;
  }
  // Equal part totals can hide a receipt or shortage moved between two
  // occurrences of the same build. Reconcile each one, including zeroes.
  for (const [id, demand] of needs.byDemand) {
    const assigned =
      (appliedByDemand.get(id) ?? 0) + Number(needs.shortages.get(id)?.quantity ?? 0);
    const required = Number(demand.quantity) + Number(needs.deficits.get(id)?.quantity ?? 0);
    if (!agrees(assigned, required, allocations.length + 2)) return null;
  }
  if (
    !matched ||
    !lockExplained ||
    !agrees(applied, result.allocated_supply, allocations.length) ||
    !agrees(purchases, result.allocated_purchase_supply, allocations.length) ||
    (risk && !agrees(purchases, risk.allocated_purchase_supply, allocations.length)) ||
    !agrees(totals.after_need, risk?.after_need ?? 0, allocations.length) ||
    !agrees(totals.overdue, risk?.overdue ?? 0, allocations.length) ||
    !agrees(totals.unknown_date, risk?.unknown_date ?? 0, allocations.length)
  )
    return null;
  return { bySupply, ...needs };
}
