import type { ScheduleDraft, ScheduleLine, ScheduleRun, WorkCalendar } from './generated/types.gen';

export function plusDays(start: string, count: number) {
  const day = new Date(start + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() + count);
  return day.getUTCFullYear() > 0 && day.getUTCFullYear() <= 9999
    ? day.toISOString().slice(0, 10)
    : '';
}

export function closedOn(center: WorkCalendar, day: string) {
  const weekday = new Date(day + 'T00:00:00Z').getUTCDay() || 7;
  return !!center.closed?.includes(day) || !(center.weekdays ?? [1, 2, 3, 4, 5]).includes(weekday);
}

type Load = { firm: number; selected: number };

export function calendarLoad(run: ScheduleRun) {
  const loads = new Map<string, Map<string, Load>>();
  const selectedDays = new Set<string>();
  function add(days: Map<string, Load>, date: string, kind: keyof Load) {
    const count = days.get(date) ?? { firm: 0, selected: 0 };
    count[kind]++;
    days.set(date, count);
  }
  for (const row of run.projection.lines ?? []) {
    if (!row.center) continue;
    const days = loads.get(row.center) ?? new Map<string, Load>();
    loads.set(row.center, days);
    for (const day of row.timing.booked) {
      add(days, day, 'selected');
      selectedDays.add(day);
    }
  }
  for (const [center, booked] of Object.entries(run.projection.reserved ?? {})) {
    const days = loads.get(center);
    if (days) for (const day of booked) add(days, day, 'firm');
  }
  return { loads, selectedDays: [...selectedDays].sort() };
}

export function capacityWindow(start: string, selectedDays: readonly string[]) {
  const days = Array.from({ length: 7 }, (_, index) => plusDays(start, index)).filter(Boolean);
  const end = days.at(-1) ?? start;
  let previous: string | undefined;
  let next: string | undefined;
  for (const day of selectedDays) {
    if (day < start) previous = day;
    if (day > end) {
      next = day;
      break;
    }
  }
  return {
    days,
    previous: previous && (plusDays(previous, -6) || '0001-01-01'),
    next,
    includesWork: selectedDays.some((day) => day >= start && day <= end),
  };
}

/** Rebuild from physical BOM parents and current edits. A comparison's
 * predecessor list includes links that may since have been removed. */
export function dependencyProblem(
  lines: readonly Pick<ScheduleLine, 'line_id' | 'parent_id'>[],
  dependencies: ScheduleDraft['dependencies'],
  before: string,
  after: string,
) {
  if (before === after) return 'Choose two different operations.';
  const successors = new Map<string, Set<string>>();
  for (const line of lines) {
    successors.set(line.line_id, new Set(line.parent_id ? [line.parent_id] : []));
  }
  if (!successors.has(before) || !successors.has(after))
    return 'Run the comparison again to refresh the operation list.';
  for (const edge of dependencies ?? []) successors.get(edge.before)?.add(edge.after);
  if (successors.get(before)?.has(after))
    return 'These operations are already linked in this order.';
  const pending = [after];
  const seen = new Set<string>();
  while (pending.length) {
    const key = pending.pop()!;
    if (key === before)
      return 'This link would create a loop. The first operation already depends on the second.';
    if (seen.has(key)) continue;
    seen.add(key);
    for (const next of successors.get(key) ?? []) pending.push(next);
  }
  return '';
}
