import type { UiText } from '../interfaceLanguage';
import type { TaskPerson, TaskQuery } from './taskClient';
import { validDate } from './taskDisplay';

export const firstTaskDay = '2000-01-01';
export const lastTaskDay = '2199-12-31';

export function resetTaskFilters(query: TaskQuery): TaskQuery {
  return query.mine ? { view: 'work', mine: true } : { view: 'work' };
}

export function updateTaskFilters(query: TaskQuery, changes: Partial<TaskQuery>): TaskQuery {
  const next = { ...query, ...changes, offset: 0 };
  if (next.mine) delete next.worker_sid;
  return next;
}

export function taskDateProblem({ from_on, to_on }: TaskQuery, t: UiText) {
  if (from_on && !validDate(from_on))
    return t('Due from') + ' · ' + firstTaskDay + ' – ' + lastTaskDay;
  if (to_on && !validDate(to_on))
    return t('Due through') + ' · ' + firstTaskDay + ' – ' + lastTaskDay;
  if (from_on && to_on && from_on > to_on)
    return t('Choose a start date on or before the end date.');
  return '';
}

export function employeeLabels(people: TaskPerson[]) {
  const counts = new Map<string, number>();
  for (const { name } of people) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map(
    people.map(({ name, sid }) => [sid, counts.get(name) === 1 ? name : name + ' · ' + sid]),
  );
}

export function activeTaskFilters(query: TaskQuery, worker: string, t: UiText) {
  const labels = {
    station: t('Station'),
    worker_sid: t('Employee'),
    from_on: t('Due from'),
    to_on: t('Due through'),
  };
  return (Object.keys(labels) as Array<keyof typeof labels>)
    .filter((key) => query[key])
    .map((key) => ({
      key,
      text: labels[key] + ' · ' + (key === 'worker_sid' ? worker : query[key]),
    }));
}

export function lastTaskOffset(total: number) {
  return Math.floor(Math.max(0, total - 1) / 20) * 20;
}
