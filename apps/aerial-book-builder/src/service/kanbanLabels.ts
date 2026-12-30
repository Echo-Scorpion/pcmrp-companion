import type { KanbanHeadings, KanbanLayout, KanbanPatch, ReleasedCard } from './kanbanClient';

// These are names on paper. Like the four original headings, an override belongs to the saved version.
export const captions = {
  part: 'Part number',
  description: 'Description',
  location: 'Destination area',
  lead: 'Lead days',
  item: 'Supplier item',
  price: 'Price',
  freight: 'Freight',
  ordered: 'Date ordered',
  order_number: 'PO number',
  delivery: 'Delivery date',
  requested: 'Requested',
  job: 'Job or move',
  refilled: 'Refilled',
  custom_1: 'Custom field 1',
  custom_2: 'Custom field 2',
} as const;
export type Caption = keyof typeof captions;
export const captionKeys = Object.keys(captions) as Caption[];

export function changeCaption(headings: KanbanHeadings, field: Caption, text: string) {
  const next = { ...headings };
  if (text) next[field] = text;
  else delete next[field];
  return next;
}

export function purchaseUnitNeeded(rows: ReleasedCard[], patch: KanbanPatch) {
  if (!patch.order_quantity || patch.order_unit) return false;
  return new Set(rows.map(({ card }) => card.order_unit?.trim().toUpperCase())).size > 1;
}

export function binLayout(template: KanbanLayout) {
  return template === 'both' || template === 'bin' || template === 'first' || template === 'second';
}

export function placementReady(rows: ReleasedCard[], template: KanbanLayout) {
  if (!rows.length || !binLayout(template)) return false;
  let changed = false;
  for (const { card, first_bin_status: first, second_bin_status: second, print_status } of rows) {
    if (template === 'second' && !card.second_bin) return false;
    if (first == null) {
      // Older hosts can confirm a full set. They cannot track a partial replacement.
      if (
        template === 'second' ||
        (template === 'first' && card.second_bin) ||
        print_status !== 'printed'
      )
        return false;
      changed = true;
      continue;
    }
    const statuses =
      template === 'first' || !card.second_bin
        ? [first]
        : template === 'second'
          ? [second]
          : [first, second];
    if (statuses.some((s) => s !== 'printed' && s !== 'placed')) return false;
    if (statuses.includes('printed')) changed = true;
  }
  return changed;
}
