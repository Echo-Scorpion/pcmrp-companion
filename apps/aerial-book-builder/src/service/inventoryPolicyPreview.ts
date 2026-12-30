import { sameContext } from '../lib/remoteProtocol';
import type {
  PolicyPreviewQuery,
  PolicyPreviewResponse,
  PreviewPosition,
} from './generated/types.gen';
import { assignmentNumbers, isAssignment, type PolicyEdit } from './policyCommands';

export function proposedChange(edit: PolicyEdit): PolicyPreviewQuery['change'] | null {
  if (isAssignment(edit))
    return {
      kind: 'classify_parts',
      parts: assignmentNumbers(edit).map((part_number) => ({
        part_number,
        ticket_type: edit.ticket_type,
      })),
    };
  if (edit.kind === 'part-lead')
    return { kind: 'set_part_lead', part_number: edit.part_number, days: edit.days };
  if (edit.kind === 'type-default')
    return { kind: 'change_type_default', name: edit.name, days: edit.days };
  return null;
}

function validPosition(row: PreviewPosition) {
  return (
    !!row &&
    typeof row.part_type === 'string' &&
    ['make', 'buy', 'review'].includes(row.sourcing) &&
    (row.lead_days === null || Number.isFinite(row.lead_days)) &&
    [row.order_demand, row.to_make].every((value) => Number.isFinite(value) && value >= 0) &&
    [row.mrp, row.shortages, row.production, row.work_order].every(
      (value) => typeof value === 'boolean',
    )
  );
}
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const label = (s: unknown) => typeof s === 'string' && !!s.trim();

export function verifiedImpact(data: PolicyPreviewResponse, query: PolicyPreviewQuery) {
  if (
    data?.contract !== 'companion-v1' ||
    !sameContext(data.context, query.expected_context) ||
    data.generation_id !== query.generation_id ||
    data.policy_revision !== query.policy_revision ||
    data.impact?.snapshot_id !== query.snapshot_id
  )
    return false;
  const p = data.impact;
  const book = p.next_book;
  return (
    count(p.order_count) &&
    Array.isArray(p.orders) &&
    p.orders.length === Math.min(p.order_count, 20) &&
    p.orders.every(label) &&
    new Set(p.orders).size === p.orders.length &&
    count(p.changed_parts) &&
    [p.new_buy, p.hidden_parts, p.hidden_mrp, p.hidden_shortages].every(
      (n) => count(n) && n <= p.changed_parts,
    ) &&
    p.hidden_parts >= Math.max(p.hidden_mrp, p.hidden_shortages) &&
    p.hidden_parts <= p.hidden_mrp + p.hidden_shortages &&
    Array.isArray(p.rows) &&
    p.rows.length === Math.min(p.changed_parts, 20) &&
    p.rows.every(
      (item) =>
        item && label(item.part_number) && validPosition(item.before) && validPosition(item.after),
    ) &&
    new Set(p.rows.map((item) => item.part_number)).size === p.rows.length &&
    (book === null ||
      (!!book &&
        label(book.root_part_number) &&
        label(book.sales_order) &&
        (book.need_by === null || label(book.need_by)) &&
        (p.order_count > 20 || p.orders.includes(book.sales_order))))
  );
}

const supply = { make: 'Make', buy: 'Buy', review: 'Review' };
const visible = (flag: boolean) => (flag ? 'shown' : 'hidden');
const workOrder = (flag: boolean) => (flag ? 'eligible' : 'excluded');
const lead = (days: number | null) => (days === null ? 'unknown' : days + ' days');
export function positionChanges(a: PreviewPosition, b: PreviewPosition) {
  const pairs: Array<[string, string | number, string | number]> = [
    ['Type', a.part_type || 'Unassigned', b.part_type || 'Unassigned'],
    ['Source', supply[a.sourcing], supply[b.sourcing]],
    ['Lead', lead(a.lead_days), lead(b.lead_days)],
    ['Order demand', a.order_demand, b.order_demand],
    ['To Make', a.to_make, b.to_make],
    ['MRP', visible(a.mrp), visible(b.mrp)],
    ['Shortages', visible(a.shortages), visible(b.shortages)],
    ['Production orders', visible(a.production), visible(b.production)],
    ['Book work order', workOrder(a.work_order), workOrder(b.work_order)],
  ];
  return pairs
    .filter(([, from, to]) => from !== to)
    .map(([name, from, to]) => name + ' ' + from + ' → ' + to);
}
