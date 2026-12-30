import { sameContext } from '../lib/remoteProtocol';
import { hasPermission } from './userAccess';
import type {
  PartRule,
  ScheduleDemand,
  ScheduleDraft,
  ScheduleLine,
  ScheduleRecord,
  ScheduleRun,
  UserAccessResponse,
  SourceCheck,
  WorkCalendar,
} from './generated/types.gen';

export type PlanningEditor = {
  run: ScheduleRun;
  draft: ScheduleDraft;
  update: (draft: ScheduleDraft) => void;
  inspect: (lineId: string) => void;
};

export const demandKind = {
  order: 'Order',
  sales: 'Pilot sales',
  target: 'Safety stock',
  deficit: 'Negative stock',
  job: 'Released job',
};
export function demandName(source: ScheduleDemand | undefined) {
  if (!source) return 'Source unavailable';
  const kind = demandKind[source.kind];
  return !source.reference || source.reference === kind ? kind : kind + ' ' + source.reference;
}

export const planStatus = {
  save: 'Draft',
  review: 'Reviewed',
  firm: 'Firm',
  withdraw: 'Withdrawn',
};
export const operation = {
  make: 'Make',
  buy: 'Buy',
  job: 'Job',
  covered: 'Covered',
  review: 'Check sourcing',
};
const reasons: Record<string, string> = {
  missing_component: 'Missing component record',
  invalid_target: 'Minimum exceeds the maximum',
  missing_center: 'Assign a work center',
  missing_date: 'Missing required date',
  missing_unit: 'Missing stock unit',
  missing_receipt: 'Unconfirmed receipt date',
  overdue_receipt: 'Past-due receipt needs confirmation',
  late_receipt: 'Receipt after need date',
  purchase_date_lock: 'Proposed receipt has a pc/MRP date lock',
  missing_part: 'Part missing from capture',
  quantity_precision: 'Quantity exceeds source precision',
  unit_mismatch: 'Check units against stock',
  backlog_aerial: 'Backlog only, components not released',
  default_lead: 'Confirm fallback lead time',
  unknown_sourcing: 'Check make or buy',
  job_overlap: 'Verify job and sales demand overlap',
  missing_job_materials: 'Missing released components',
  missing_revision: 'Verify job revision',
  revision_changed: 'Released revision differs from capture',
  unverified_sales: 'Unverified pilot sales',
  past_release: 'Release date passed',
  capacity: 'Waiting for capacity',
  late: 'Late finish',
  captured_only: 'Select one pilot sales release or released job',
  simulated_commitment: 'Remove proposed dates, receipts and safety stock changes',
  no_work: 'No work center slots to book',
  center_capacity_changed: 'Calendar differs from a firm booking',
  finish_unconfirmed: 'Finish is late or unknown',
  unresolved_inputs: 'Resolve review blockers',
  override: 'Part override',
  pcmrp: 'pc/MRP',
  type_default: 'Part type',
  global_default: 'Fallback',
  approved: 'Approved observation',
  scenario: 'Scenario override',
  unavailable_for_employee: 'Unavailable for this employee',
  buy_only: 'Buy only. Make leads require Dispatch supervision.',
  too_large: 'Too many records',
};
export function describeReason(code: string) {
  return reasons[code] ?? code.replaceAll('_', ' ');
}

export function canPlan(
  source: Pick<UserAccessResponse, 'context' | 'role'> | null,
  access: UserAccessResponse | null,
) {
  return (
    !!source &&
    !!access &&
    access.role === source.role &&
    sameContext(source.context, access.context) &&
    access.systems?.enabled.includes('planning') === true
  );
}
export function verified(check: SourceCheck) {
  return !check.overdue && (check.outcome === 'published' || check.outcome === 'unchanged');
}
export function nextDecision(record: ScheduleRecord, access: UserAccessResponse) {
  const { entry, run, stale, current_check } = record;
  const supervisor = access.systems?.supervised;
  if (!supervisor?.includes('planning') || record.latest_revision !== entry.revision) return;
  if (entry.action === 'firm') return 'withdraw';
  if (stale || !verified(current_check) || run.projection.blockers?.length) return;
  if (entry.action === 'save') return 'review';
  if (entry.action !== 'review' || run.firm_restrictions.length) return;
  const source = run.projection.sources[0];
  if (source?.kind !== 'job' && source?.kind !== 'sales') return;
  if (!supervisor.includes(source.kind === 'job' ? 'dispatch' : 'sales')) return;
  if (
    run.projection.lines?.some((line) => line.action === 'buy') &&
    !hasPermission(access, access, 'approve_purchases')
  )
    return;
  return 'firm';
}

export function choiceDraft(draft: ScheduleDraft, source: ScheduleDemand, lines: ScheduleLine[]) {
  const key = source.demand_id;
  if (!draft.demand_ids.includes(key)) return { ...draft, demand_ids: [...draft.demand_ids, key] };
  const removed = new Set(
    lines.filter((line) => line.demand_id === key).map((line) => line.line_id),
  );
  const keep = lines.filter((line) => line.demand_id !== key);
  const parts = new Set(keep.map((line) => line.part_number));
  const supply = new Set(keep.flatMap((line) => line.receipts.map((r) => r.supply_id)));
  return {
    ...draft,
    demand_ids: draft.demand_ids.filter((id) => id !== key),
    required_on: draft.demand_ids[0] === key ? null : draft.required_on,
    dependencies:
      draft.dependencies?.filter((edge) => !removed.has(edge.before) && !removed.has(edge.after)) ??
      [],
    rules: draft.rules?.filter((rule) => parts.has(rule.part_number)),
    deliveries: draft.deliveries?.filter((move) => supply.has(move.supply_id)),
  };
}

function meaningful(rule: PartRule) {
  return !!rule.center || rule.days != null || !!rule.use_approved || rule.minimum != null;
}

export function updateRule(draft: ScheduleDraft, rule: PartRule) {
  const rules = (draft.rules ?? []).filter((r) => r.part_number !== rule.part_number);
  if (meaningful(rule)) rules.push(rule);
  return { ...draft, rules };
}

export function calendarDraft(
  draft: ScheduleDraft,
  center: WorkCalendar | null,
  assign: ScheduleLine[],
  oldName = center?.name,
) {
  const names = (draft.calendars ?? []).filter((row) => row.name !== oldName);
  const rules = new Map((draft.rules ?? []).map((rule) => [rule.part_number, rule]));
  if (oldName) {
    for (const [part, { center: prior, ...rule }] of rules) {
      if (prior === oldName) rules.set(part, center ? { ...rule, center: center.name } : rule);
    }
  }
  if (center) {
    names.push(center);
    for (const line of assign) {
      if (line.action !== 'job' && line.action !== 'make') continue;
      const part = line.part_number;
      const rule = rules.get(part);
      if (!rule?.center) rules.set(part, { ...rule, part_number: part, center: center.name });
    }
  }
  return { ...draft, calendars: names, rules: [...rules.values()].filter(meaningful) };
}

export function lineName(lines: ScheduleLine[], id: string) {
  if (id === 'firm') return 'Firm booking';
  const index = lines.findIndex((line) => line.line_id === id);
  return index < 0 ? id : '#' + (index + 1) + ' ' + lines[index].part_number;
}
