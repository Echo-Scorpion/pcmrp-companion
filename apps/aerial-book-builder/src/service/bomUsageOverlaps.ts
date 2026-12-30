import { lineQuantity, type EditableLine } from './engineeringBomLines';

type Line = Pick<
  EditableLine,
  'line_id' | 'part_number' | 'quantity' | 'reference' | 'unit' | 'effective_from' | 'effective_to'
>;
type Position = { line: Line; position: number };
type Window = Position & { start: string | null; end: string | null; offset: boolean };
export type UsageConflict = {
  first: Position;
  second: Position;
  start: string | null;
  end: string | null;
  days: number | null;
  offset: boolean;
};

// Captured dates may still use legacy M/D/YYYY spelling. Compare only known calendar
// days and keep open ends separate from a malformed or reversed interval.
function bound(value?: string | null) {
  const text = value?.trim().replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  if (!text) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)?$/.exec(text);
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!iso && !local) return undefined;
  const year = iso?.[1] ?? local![3];
  const month = iso?.[2] ?? local![1];
  const day = iso?.[3] ?? local![2];
  const date = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  const stamp = Date.parse(date);
  return year !== '0000' &&
    Number.isFinite(stamp) &&
    new Date(stamp).toISOString().slice(0, 10) === date
    ? date
    : undefined;
}

export function usageOverlaps(rows: Line[]) {
  const byReference = new Map<string, Window[]>();
  const unresolved: Position[] = [];
  const conflicts: UsageConflict[] = [];
  rows.forEach((line, index) => {
    const ref = line.reference.trim().replace(/\s+/g, ' ').toUpperCase();
    const usage = lineQuantity(line.quantity);
    if (!ref || !usage) return;
    const start = bound(line.effective_from);
    const end = bound(line.effective_to);
    const position = index + 1;
    if (start === undefined || end === undefined || (start && end && start > end)) {
      unresolved.push({ line, position });
      return;
    }
    const placements = byReference.get(ref) ?? [];
    placements.push({ line, position, start, end, offset: usage < 0 });
    byReference.set(ref, placements);
  });
  // For each start only walk forward to placements inside its inclusive window.
  // Stop rendering duplicate pairs once a dense reference reaches the review limit.
  for (const placements of byReference.values()) {
    placements.sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''));
    for (const [i, first] of placements.entries()) {
      for (let j = i + 1; j < placements.length; j++) {
        const second = placements[j];
        const start = second.start;
        if (first.end && start && first.end < start) break;
        if (conflicts.length === 100) return { conflicts, unresolved, truncated: true };
        const end =
          first.end && second.end
            ? first.end < second.end
              ? first.end
              : second.end
            : (first.end ?? second.end);
        conflicts.push({
          first,
          second,
          start,
          end,
          days: start && end ? 1 + (Date.parse(end) - Date.parse(start)) / 86400000 : null,
          offset: first.offset || second.offset,
        });
      }
    }
  }
  return { conflicts, unresolved, truncated: false };
}
