import Big from 'big.js';
import { day, planningPartNumber } from './deliveryEvidence';
import type { BuyerReportPage, PurchaseActivity } from './generated/types.gen';

export type SupplyTarget = {
  part: string;
  id: string;
  date: string | null;
  quantity: string;
  unit: string | null;
  snapshot: string | null;
  day: string | null;
};

type Balance = { open_quantity: number; unallocated: number; short: number };
export type Coverage = {
  applied: number;
  moved: number;
  short: number;
  after_need: number;
  overdue: number;
  unknown_date: number;
  line_warnings: string[];
};
export type SupplyPreview = {
  state: 'ready' | 'blocked' | 'changed' | 'unresolved' | 'invalid';
  snapshot_id: string;
  as_of_date: string;
  part_number: string;
  stock_unit: string | null;
  supply_id: string;
  available_date: string | null;
  mrp_date_locked?: true;
  peg_demand_id: string | null;
  reasons: string[];
  current: Balance | null;
  proposed: Balance | null;
  total: number;
  needs: {
    demand_id: string;
    planning_demand_id: string;
    sales_order: string | null;
    root_part_number: string | null;
    quantity: number;
    inventory_deficit: number;
    kind: 'minimum_stock' | 'inventory_deficit' | null;
    need_by_date: string | null;
    current: Coverage;
    proposed: Coverage | null;
  }[];
};

export type SupplyProposal = {
  snapshot_id: string;
  open_quantity: string;
  move_quantity: string;
  move_date: string | null;
};

export function purchaseSupplyId(po: string, line: string) {
  // Match urllib.parse.quote(..., safe="") in pcmrp.purchase_supply.purchase_identity.
  const encode = (text: string) =>
    encodeURIComponent(text).replace(
      /[!'()*]/g,
      (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
    );
  return 'pcmrp-po-line:' + encode(po) + ':' + encode(line);
}

// Retain the exact key when a receipt came from a different source or an unfamiliar schema.
export function receiptName(id: string) {
  const match =
    /^(proposal:)?(pcmrp-po-line:([^:]+):([^:]+))(?::arrival:(\d{4}-\d{2}-\d{2}))?$/.exec(id);
  if (!match || (match[5] && !day(match[5]))) return id;
  const [, proposal, identity, order, item, date] = match;
  try {
    const po = decodeURIComponent(order);
    const line = decodeURIComponent(item);
    if (purchaseSupplyId(po, line) !== identity || !po.trim() || !line.trim()) return id;
    return (
      (proposal ? 'Proposed ' : '') +
      'PO ' +
      po +
      ' · Line ' +
      line +
      (date ? ' · Arrival ' + date : '')
    );
  } catch {
    return id;
  }
}

type PlanStamp = { planning_snapshot?: string | null; planning_day?: string | null };
type Arrival = { supply_id: string; day: string; stock_quantity: string };

export function buyerLineTargets(
  line: PurchaseActivity & { planning_arrivals?: Arrival[] | null },
  page: BuyerReportPage & PlanStamp,
): SupplyTarget[] {
  if (
    !line.item_number ||
    !line.po_number ||
    !line.part_number ||
    !line.stock_open ||
    !page.planning_snapshot ||
    !page.planning_day ||
    !['open', 'partial'].includes(line.status)
  )
    return [];
  const native = {
    part: line.part_number,
    id: purchaseSupplyId(line.po_number, line.item_number),
    date: line.due_date,
    quantity: line.stock_open,
    unit: line.stock_unit,
    snapshot: page.planning_snapshot,
    day: page.planning_day,
  };
  // Unscheduled history retains its native due date. An accepted schedule
  // replaces that line in the plan, even when it consists of only one date.
  const arrivals = line.planning_arrivals;
  if (arrivals == null) return [native];
  if (!Array.isArray(arrivals) || !arrivals.length || !/^\d+(?:\.\d+)?$/.test(native.quantity))
    return [];
  const seen = new Set<string>();
  const targets: SupplyTarget[] = [];
  let open = new Big(0);
  for (const arrival of arrivals) {
    if (
      !arrival ||
      !day(arrival.day) ||
      seen.has(arrival.day) ||
      arrival.supply_id !== native.id + ':arrival:' + arrival.day ||
      typeof arrival.stock_quantity !== 'string' ||
      !/^\d+(?:\.\d+)?$/.test(arrival.stock_quantity) ||
      !new Big(arrival.stock_quantity).gt(0)
    )
      return [];
    seen.add(arrival.day);
    open = open.plus(arrival.stock_quantity);
    targets.push({
      ...native,
      id: arrival.supply_id,
      quantity: arrival.stock_quantity,
      date: arrival.day,
    });
  }
  return open.eq(native.quantity) ? targets : [];
}

const numeric = (n: number) => Number.isFinite(n) && n >= 0;

// A date change can move the same quantity between risk buckets. Compare
// their decimal totals just as we do when reconciling the line balance.
function atRisk(row: Coverage) {
  return new Big(row.after_need).plus(row.overdue).plus(row.unknown_date);
}

export function coverageWorsens(current: Coverage, proposed: Coverage) {
  return proposed.short > current.short || atRisk(proposed).gt(atRisk(current));
}

function reconciles(trace: SupplyPreview, which: 'current' | 'proposed', moveQuantity = '0') {
  const balance = trace[which];
  if (!balance || ![balance.open_quantity, balance.unallocated, balance.short].every(numeric))
    return false;
  let applied = new Big(0);
  let moved = new Big(0);
  let short = new Big(0);
  for (const need of trace.needs) {
    const row = need[which];
    if (
      !row ||
      !Array.isArray(row.line_warnings) ||
      ![
        row.applied,
        row.moved,
        row.short,
        row.after_need,
        row.overdue,
        row.unknown_date,
        need.quantity,
        need.inventory_deficit,
      ].every(numeric) ||
      row.moved > row.applied ||
      (need.need_by_date !== null && !day(need.need_by_date))
    )
      return false;
    const required = new Big(need.quantity).plus(need.inventory_deficit);
    if (
      new Big(row.applied).plus(row.short).gt(required) ||
      atRisk(row).plus(row.short).gt(required)
    )
      return false;
    applied = applied.plus(row.applied);
    moved = moved.plus(row.moved);
    short = short.plus(row.short);
  }
  if (trace.state === 'blocked')
    return which === 'current' && trace.total === 0 && balance.unallocated <= balance.open_quantity;
  // Unused units and omitted builds may fall on either date. Neither visible
  // portion can consume more than its own share of this line, even in a partial trace.
  const unchanged = new Big(balance.open_quantity).minus(moveQuantity);
  if (moved.gt(moveQuantity) || applied.minus(moved).gt(unchanged) || short.gt(balance.short))
    return false;
  const accounted = applied.plus(balance.unallocated);
  return trace.total === trace.needs.length
    ? accounted.eq(balance.open_quantity)
    : accounted.lte(balance.open_quantity);
}

export function compatibleTrace(
  trace: SupplyPreview,
  target: SupplyTarget,
  proposal?: SupplyProposal,
) {
  return (
    (trace.state === 'ready' || trace.state === 'blocked') &&
    trace.snapshot_id === target.snapshot &&
    !!target.snapshot &&
    trace.as_of_date === target.day &&
    day(trace.as_of_date) &&
    trace.part_number === planningPartNumber(target.part) &&
    trace.supply_id === target.id &&
    trace.available_date === target.date &&
    (target.date === null || day(target.date)) &&
    (trace.stock_unit || '').toUpperCase() === (target.unit || '').toUpperCase() &&
    !!trace.current &&
    /^\d+(\.\d+)?$/.test(target.quantity) &&
    numeric(trace.current.open_quantity) &&
    new Big(target.quantity).eq(trace.current.open_quantity) &&
    Array.isArray(trace.needs) &&
    Number.isSafeInteger(trace.total) &&
    trace.total >= trace.needs.length &&
    trace.needs.every(
      (need) => need && typeof need.demand_id === 'string' && need.demand_id.length > 0,
    ) &&
    new Set(trace.needs.map((need) => need.demand_id)).size === trace.needs.length &&
    reconciles(trace, 'current') &&
    (proposal
      ? !!trace.proposed &&
        proposal.snapshot_id === trace.snapshot_id &&
        !!proposal.move_quantity &&
        !!proposedChange(
          trace,
          proposal.open_quantity,
          proposal.move_quantity,
          proposal.move_date ?? '',
        ) &&
        reconciles(trace, 'proposed', proposal.move_quantity) &&
        new Big(proposal.open_quantity).eq(trace.proposed.open_quantity)
      : !trace.proposed && trace.needs.every((need) => !need.proposed))
  );
}

export function proposedChange(
  trace: SupplyPreview,
  open: string,
  moved: string,
  when: string,
): SupplyProposal | null {
  const valid = /^(0|[1-9]\d{0,9})(\.\d{1,6})?$/;
  if (!valid.test(open) || !valid.test(moved || '0')) return null;
  const portion = new Big(moved || '0');
  if (portion.gt(open) || (portion.gt(0) ? !day(when) || when < trace.as_of_date : !!when))
    return null;
  return {
    snapshot_id: trace.snapshot_id,
    open_quantity: open,
    move_quantity: moved || '0',
    move_date: when || null,
  };
}
