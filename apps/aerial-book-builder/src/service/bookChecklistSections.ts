import type { BookDeliveryView, BookUnit } from './generated/types.gen';

export type OpenChecklist = (target: { serial: string; index: number }) => void;

// The renderer names a section after the serial it filled. An optional audit
// sheet is already part of that section. Never infer membership from the picker.
export function checklistRows(delivery: BookDeliveryView, counts?: number[] | null) {
  const prefix = 'checklist_';
  const indexed =
    delivery.delivery_mode === 'pdf' &&
    delivery.originals.length === 1 &&
    Array.isArray(counts) &&
    counts.length === delivery.originals[0].section_names.length &&
    counts.every((count) => Number.isSafeInteger(count) && count > 0) &&
    counts.reduce((sum, count) => sum + count, 0) === delivery.originals[0].artifact.page_count;
  let next = 1;
  const totals = new Map<string, number>();
  const rows = delivery.originals.flatMap((original, index) =>
    original.section_names.flatMap((name, section) => {
      const start = next;
      if (indexed) next += counts[section];
      const serial = name.startsWith(prefix) ? name.slice(prefix.length) : '';
      if (!serial.trim()) return [];
      const occurrence = (totals.get(serial) ?? 0) + 1;
      totals.set(serial, occurrence);
      return [
        {
          serial,
          occurrence,
          range: indexed ? { start, end: next - 1 } : null,
          group: delivery.delivery_mode === 'print' ? index + 1 : null,
          artifact: original.artifact,
        },
      ];
    }),
  );
  return rows.map((row, index) => {
    const count = totals.get(row.serial)!;
    const label = count > 1 ? row.serial + ' · ' + row.occurrence + ' of ' + count : row.serial;
    return { ...row, index, label, repeated: count > 1 };
  });
}

export function checklistForSample(
  units: readonly BookUnit[],
  sample: BookUnit,
  rows: ReturnType<typeof checklistRows>,
) {
  // The renderer appends checklists in retained packet order. Aerials may
  // share a serial across orders, including ones outside this draft's family.
  const eligible = units.filter(
    (unit) => unit.part_number === sample.part_number && unit.sections.includes('checklist'),
  );
  const occurrence = eligible.findIndex(
    (unit) => unit.packet === sample.packet && unit.sales_order === sample.sales_order,
  );
  const originals = rows.filter((row) => row.serial === sample.part_number);
  if (occurrence < 0 || eligible.length !== originals.length) return;
  const selected = originals[occurrence];
  // An unindexed combined PDF can only offer a text match. It cannot prove
  // which order owns a repeated serial. Keep manual browsing in the list.
  if (selected.repeated && !selected.range && !selected.group) return;
  return selected;
}
