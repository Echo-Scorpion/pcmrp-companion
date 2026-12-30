import { day } from './deliveryEvidence';
import { formatPurchasingQuantity as quantity } from './purchasingEvidence';

export type PlanStamp = {
  generation_id: string;
  policy_revision: string;
  policy_version: string;
  snapshot_id: string;
  as_of_date: string;
};
export type PartFacts = {
  part_number: string;
  stock_unit: string | null;
  sourcing: 'make' | 'buy' | 'review';
  orders: number;
  shelf: number;
  deficit: number;
  eligible_stock: number;
  open_purchases: number;
  applied_stock: number;
  applied_purchases: number;
  gap: number;
  after_need: number;
  unknown_date: number;
  overdue: number;
  held: number;
  first_order_need: string | null;
  first_open_receipt: string | null;
  demand_signature: string;
  supply_signature: string;
};
export type NeedLink = {
  key: string;
  demand_id: string;
  planning_demand_id: string;
  supply_id: string | null;
  quantity: number;
  need_by_date: string | null;
  available_date: string | null;
  mrp_date_locked?: true;
  ambiguous_order_line?: true;
  kind: 'minimum_stock' | 'inventory_deficit' | null;
  reason: 'shortage' | 'after_need' | 'overdue' | 'unknown_date';
};
export const handoffReasons = {
  revised_date: 'Waiting for revised date',
  stock_check: 'Check stock or inspection',
  schedule: 'Review build schedule',
  sourcing: 'Confirm make or buy',
  other: 'Other follow-up',
};
export const ownership = ['Purchasing', 'Production', 'Inventory', 'Engineering'] as const;
export type Handoff = {
  role: (typeof ownership)[number];
  reason: keyof typeof handoffReasons;
  next_check: string;
  note: string;
};
export type Pending = {
  revision: string;
  state: 'open' | 'changed' | 'expired' | 'stale';
  details: Handoff & { stamp: PlanStamp; link: NeedLink; gap: number; stock_unit: string | null };
};

export type ReviewRow = {
  part_number: string;
  unit: string | null;
  prior_unit: string | null;
  previous_gap: number | null;
  previous_risk: number | null;
  gap: number | null;
  risk: number | null;
  changed: boolean;
  pending: number;
  next_check: string | null;
};
export type PartReview = {
  part_number: string;
  prior: PartFacts | null;
  current: PartFacts | null;
  change: {
    state: 'comparable' | 'no_prior' | 'missing_part' | 'policy_changed' | 'unit_changed';
    orders: number | null;
    shelf: number | null;
    deficit: number | null;
    stock: number | null;
    purchases: number | null;
    remainder: number | null;
  };
  links: NeedLink[];
  link_count: number;
  pending: Pending[];
};
export type ReviewPage = {
  stamp: PlanStamp;
  reviewed: { revision: string; saved_at: string; stamp: PlanStamp } | null;
  index: ReviewRow[];
  total: number;
  complete: boolean;
  focus: PartReview | null;
};
export type ReviewCommand = {
  action: 'review' | 'assign' | 'resolve';
  stamp: PlanStamp;
  expected_revision: string | null;
  part_number?: string;
  link_key?: string;
  handoff?: Handoff;
};

export function localMinute(value: string) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  return new Date(d.getTime() - 60000 * d.getTimezoneOffset()).toISOString().slice(0, 16);
}

export function nextCheck(value: string, now = Date.now()) {
  if (!day(value.slice(0, 10)) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const when = new Date(value);
  return when.getTime() > now && localMinute(value) === value ? when.toISOString() : null;
}

export function reviewExplanation(focus: PartReview) {
  const { change } = focus;
  if (change.state === 'missing_part')
    return 'Part missing from the current capture. Check the original references.';
  if (change.state === 'no_prior') return 'No prior exception saved for this part.';
  if (change.state === 'unit_changed')
    return 'Stock units differ or are unknown. Amounts cannot be compared.';
  if (change.state === 'policy_changed')
    return 'Policy or sourcing changed. Compare the two plans separately.';
  const unit = focus.current?.stock_unit;
  const movements: [number | null, string, string][] = [
    [change.orders, 'more order demand', 'less order demand'],
    [change.shelf, 'more shelf demand', 'less shelf demand'],
    [change.deficit, 'more inventory deficit', 'less inventory deficit'],
    [change.stock, 'more stock applied', 'less stock applied'],
    [change.purchases, 'more purchases applied', 'less purchases applied'],
    [change.remainder, 'unexplained increase', 'unexplained decrease'],
  ];
  return (
    movements
      .filter(([value]) => value !== null && value !== 0)
      .map(
        ([value, positive, negative]) =>
          quantity(Math.abs(value!), unit) + ' ' + (value! > 0 ? positive : negative),
      )
      .join(' · ') || 'No movement in the net quantity calculation.'
  );
}
