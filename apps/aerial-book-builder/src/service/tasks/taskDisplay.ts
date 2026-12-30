import type { TaskItem, TaskKey, TaskSchedule, TaskView } from './taskClient';
import type { UiText } from '../interfaceLanguage';

export const zones = {
  'America/Chicago': 'Central · Chicago',
  'America/New_York': 'Eastern · New York',
  'America/Denver': 'Mountain · Denver',
  'America/Phoenix': 'Arizona · Phoenix',
  'America/Los_Angeles': 'Pacific · Los Angeles',
  'America/Anchorage': 'Alaska · Anchorage',
  'Pacific/Honolulu': 'Hawaii · Honolulu',
  UTC: 'UTC',
} as const;
export const views = {
  work: 'To do',
  today: 'Today',
  planned: 'Planned',
  missed: 'Missed',
  failed: 'Failed',
  done: 'Completed',
  cancelled: 'Cancelled',
  all: 'All dates',
} as const satisfies Record<TaskView, string>;
export type TaskScan = { task_id: string; due_on?: string };

export function parseTaskCode(value: string): TaskScan | null {
  const match = /^(?:TASK\/)?(T[0-9A-F]{16})(?:\/(\d{4}-\d\d-\d\d))?$/.exec(
    value.trim().toUpperCase(),
  );
  if (!match || (match[2] && !validDate(match[2]))) return null;
  return match[2] ? { task_id: match[1], due_on: match[2] } : { task_id: match[1] };
}

export function taskCode({ task_id, due_on }: TaskKey, series: boolean) {
  return 'TASK/' + task_id + (series ? '' : '/' + due_on);
}

export function stateLabel(item: TaskItem) {
  if (item.status === 'cancelled') return 'Cancelled';
  if (item.status === 'done') return item.missed ? 'Completed late' : 'Completed';
  if (item.status === 'held') return 'Failed · On hold';
  if (item.operation_held) return 'On hold';
  if (item.status === 'recheck') return 'Check again';
  if (item.status === 'started') return 'In progress';
  if (item.status === 'planned') return item.reminder ? 'Due soon · Planned' : 'Planned';
  return item.missed ? 'Missed' : item.reminder ? 'Due soon' : 'Due today';
}

export function taskAction(item: TaskItem, actor: string) {
  if (item.status === 'held') return 'Review hold';
  if (item.status === 'done') return 'View evidence';
  if (
    item.status === 'cancelled' ||
    item.operation_held ||
    !item.worker_enabled ||
    item.worker.sid !== actor ||
    item.status === 'planned'
  )
    return 'View task';
  return item.status === 'started' ? 'Resume check' : 'Open check';
}

export function formatTime(value: string, zone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(value));
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value + 'T12:00:00Z'));
}

export function taskTimestamp(instant: string, zone: string) {
  return formatDate(localDay(instant, zone)) + ' · ' + formatTime(instant, zone);
}

export function dueLabel(item: TaskItem) {
  return formatDate(item.due_on) + ' · ' + formatTime(item.due_at, item.schedule.zone);
}

export function localDay(instant: string, zone: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(new Date(instant));
}

export function nextDate(isoDay: string, days: number) {
  if (!/^\d{4}-\d\d-\d\d$/.test(isoDay)) return '';
  const day = new Date(isoDay + 'T12:00:00Z');
  if (!Number.isFinite(day.getTime())) return '';
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export function validDate(day: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    day >= '2000-01-01' &&
    day <= '2199-12-31' &&
    nextDate(day, 0) === day
  );
}

export function defaultSchedule(now: string, zone = 'America/Chicago'): TaskSchedule {
  const next = new Date(Date.parse(now) + 60 * 60_000);
  const hours = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    hourCycle: 'h23',
  });
  // A repeated 1 a.m. is scheduled at the first occurrence. Skip a second 1 a.m.
  // here so a new assignment does not default to an already missed deadline.
  if (hours.format(next) === hours.format(new Date(now))) next.setUTCHours(next.getUTCHours() + 1);
  const hour = hours.format(next);
  return {
    first_on: localDay(next.toISOString(), zone),
    through: null,
    due_time: hour + ':00',
    zone,
    repeat: 'once',
    every: 1,
    remind_minutes: 30,
  };
}

// Convert a station clock reading to the same instant as deadlines() in the
// service. Check both offsets around a possible clock change. A repeated hour
// takes its first occurrence and a skipped hour moves forward by the gap.
export function firstDeadline(schedule: TaskSchedule) {
  const wall = Date.parse(schedule.first_on + 'T' + schedule.due_time + ':00Z');
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: schedule.zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  function local(instant: number) {
    const parts = Object.fromEntries(
      clock.formatToParts(instant).map(({ type, value }) => [type, Number(value)]),
    );
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  }
  const before = wall - 86_400_000;
  const after = wall + 86_400_000;
  const candidates = [before, after].map((instant) => wall - (local(instant) - instant));
  return new Date(
    Math.min(...candidates.filter((instant) => local(instant) >= wall)),
  ).toISOString();
}

export function earlierToday(schedule: TaskSchedule, now: string) {
  return (
    schedule.first_on === localDay(now, schedule.zone) &&
    Date.parse(firstDeadline(schedule)) <= Date.parse(now)
  );
}

export const repeatNames = {
  once: 'One time',
  daily: 'Daily',
  weekdays: 'Monday to Friday',
  weekly: 'Weekly',
  monthly: 'Monthly',
} as const satisfies Record<TaskSchedule['repeat'], string>;

export function cadence(schedule: TaskSchedule, t: UiText = (label) => label) {
  const { repeat, every } = schedule;
  if (every === 1 || repeat === 'once' || repeat === 'weekdays') return t(repeatNames[repeat]);
  return (
    t('Every') +
    ' ' +
    every +
    ' ' +
    t(({ daily: 'days', weekly: 'weeks', monthly: 'months' } as const)[repeat])
  );
}

export function scheduleProblem(s: TaskSchedule, now: string, t: UiText = (key) => key) {
  if (!Object.hasOwn(zones, s.zone)) return t('Time zone') + ' · ' + t('Reset');
  if (!Number.isInteger(s.remind_minutes) || s.remind_minutes < 0 || s.remind_minutes > 1440)
    return t('Show “Due soon” on this board') + ' · ' + t('Reset');
  if (!validDate(s.first_on) || s.first_on < localDay(now, s.zone))
    return t('Choose today or a later date in this time zone.');
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s.due_time)) return t('Set a due time.');
  if (!Number.isInteger(s.every) || s.every < 1 || s.every > 52)
    return t('Choose an interval from 1 to 52.');
  if (s.repeat === 'once')
    return s.through !== null || s.every !== 1 ? t('One time') + ' · ' + t('Reset') : '';
  if (s.repeat === 'weekdays' && s.every !== 1) return t('Monday to Friday') + ' · ' + t('Reset');
  if (s.repeat === 'weekdays' && [0, 6].includes(new Date(s.first_on).getUTCDay()))
    return t('Start on a Monday through Friday.');
  if (
    !s.through ||
    !validDate(s.through) ||
    s.through < s.first_on ||
    s.through > nextDate(s.first_on, 1827)
  )
    return t('Choose an end date within five years of the first check.');
  return '';
}

export function previewDates(schedule: TaskSchedule) {
  const { repeat, first_on, through, every } = schedule;
  if (repeat === 'once' || !through) return [first_on];
  const start = new Date(first_on);
  const dates: string[] = [];
  let day = first_on;
  for (let n = 1; day <= through && n <= 1828; n++) {
    if (repeat !== 'weekdays' || ![0, 6].includes(new Date(day).getUTCDay())) dates.push(day);
    if (repeat === 'monthly') {
      const last = new Date(
        Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n * every + 1, 0),
      );
      last.setUTCDate(Math.min(start.getUTCDate(), last.getUTCDate()));
      day = last.toISOString().slice(0, 10);
    } else {
      day = nextDate(first_on, n * every * (repeat === 'weekly' ? 7 : 1));
    }
  }
  return dates;
}
