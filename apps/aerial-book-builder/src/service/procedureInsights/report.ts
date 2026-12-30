import type { UiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import type {
  SopInsightRecord,
  SopInsightTask,
  SopInsights,
  SopInsightsQuery,
} from '../generated/types.gen';

export type Scope = Omit<SopInsightsQuery, 'expected_context' | 'page' | 'audit_ids'> & {
  paged?: boolean;
};
export type Entry = SopInsightRecord | SopInsightTask;
export type By = 'station' | 'instruction' | 'account' | 'operator' | 'day';
export type Filters = { sid: string; search: string };
export type Selection = { metric: Metric; by?: By; key?: string };

export const labels = {
  runs: 'Runs',
  successful: 'No failures',
  failed: 'Failed runs',
  critical: 'Critical failures',
  holds: 'Open holds',
  resolved: 'Resolved holds',
  reads: 'Reads',
  feedback: 'Feedback',
  unanswered: 'Open feedback',
  checks: 'Scheduled',
  onTime: 'On time',
  late: 'Finished late',
  missed: 'Missed deadline',
  overdue: 'Still overdue',
  unstarted: 'Never started',
  pending: 'Not yet late',
  cancelled: 'Cancelled',
} as const;
export type Metric = keyof typeof labels;
export const metrics = Object.keys(labels) as Metric[];
export const oldestFirst = new Set<Metric>(['holds', 'overdue', 'unstarted', 'unanswered']);

export function isRecord(entry: Entry): entry is SopInsightRecord {
  return 'record_id' in entry;
}

export function entryKey(entry: Entry) {
  return isRecord(entry) ? entry.record_id : entry.task_id + '/' + entry.due_on;
}

export function person(entry: Entry) {
  return isRecord(entry) ? entry.actor : entry.worker;
}

function statusKeys(entry: Entry): Metric[] {
  if (isRecord(entry)) {
    if (entry.action === 'read') return ['reads'];
    if (entry.action === 'feedback')
      return entry.resolved_at ? ['feedback'] : ['feedback', 'unanswered'];
    if (!entry.failed.length) return ['runs', 'successful'];
    const keys: Metric[] = ['runs', 'failed', entry.resolved_at ? 'resolved' : 'holds'];
    if (entry.critical_failed.length) keys.push('critical');
    return keys;
  }
  if (entry.action === 'cancelled') return ['checks', 'cancelled'];
  if (entry.action === 'done')
    return entry.missed ? ['checks', 'missed', 'late'] : ['checks', 'onTime'];
  if (!entry.missed) return ['checks', 'pending'];
  return entry.was_started
    ? ['checks', 'missed', 'overdue']
    : ['checks', 'missed', 'overdue', 'unstarted'];
}

export function matches(entry: Entry, metric: Metric) {
  return statusKeys(entry).includes(metric);
}

export function tally(rows: Entry[]) {
  const counts = Object.fromEntries(metrics.map((key) => [key, 0])) as Record<Metric, number>;
  for (const row of rows) for (const key of statusKeys(row)) counts[key]++;
  return counts;
}

export function outcome(entry: Entry, t: UiText = (key) => key) {
  if (isRecord(entry)) {
    if (entry.action === 'read') return t('Reading acknowledged');
    if (entry.action === 'feedback')
      return entry.resolved_at ? t('Resolved feedback') : t('Open feedback');
    if (!entry.failed.length) return t('Run · No failed checks');
    const failure = entry.critical_failed.length ? 'Critical failure' : 'Failed run';
    return t(failure) + ' · ' + (entry.resolved_at ? t('Hold resolved') : t('Open hold'));
  }
  if (entry.action === 'cancelled') return t('Cancelled');
  if (entry.action === 'done') return entry.missed ? t('Finished late') : t('Finished on time');
  const status =
    entry.action === 'failed'
      ? entry.resolved
        ? 'Recheck needed'
        : 'On hold'
      : entry.action === 'started'
        ? 'Started'
        : entry.was_started
          ? 'Waiting for restart'
          : 'Not started';
  return entry.missed ? t('Overdue') + ' · ' + t(status) : t(status);
}

export function groupLabel(entry: Entry, by: By, t: UiText = (key) => key) {
  if (by === 'day') {
    const day = isRecord(entry) ? utcDay(entry.recorded_at) : entry.due_on;
    return { key: day, name: day, note: '' };
  }
  if (by === 'station') return { key: entry.station.toLowerCase(), name: entry.station, note: '' };
  if (by === 'instruction') {
    const id = entry.procedure_id + ' · Rev ' + entry.revision;
    return {
      key: id,
      name: entry.title,
      note: entry.procedure_id + ' ' + t('· Rev') + ' ' + entry.revision,
    };
  }
  const account = person(entry);
  if (by === 'operator' && isRecord(entry) && entry.operator_name)
    return {
      key: JSON.stringify([account.sid, entry.operator_name]),
      name: entry.operator_name,
      note: t('Entered by') + ' ' + account.name,
    };
  return { key: account.sid, name: account.name, note: '' };
}

export function groupRows(rows: Entry[], by: By, t: UiText = (key) => key) {
  const groups = new Map<string, ReturnType<typeof groupLabel> & { rows: Entry[] }>();
  for (const entry of rows) {
    const label = groupLabel(entry, by, t);
    const group = groups.get(label.key) ?? { ...label, rows: [] as Entry[] };
    group.rows.push(entry);
    groups.set(label.key, group);
  }
  const list = Array.from(groups.values());
  const duplicates = new Map<string, number>();
  for (const item of list) duplicates.set(item.name, (duplicates.get(item.name) ?? 0) + 1);
  return list
    .map(({ rows: items, ...group }) => {
      const duplicate = (by === 'operator' || by === 'account') && duplicates.get(group.name)! > 1;
      const note = duplicate
        ? [group.note, person(items[0]).sid].filter(Boolean).join(' · ')
        : group.note;
      return { ...group, note, counts: tally(items) };
    })
    .sort((a, b) =>
      by === 'day'
        ? b.key.localeCompare(a.key)
        : a.name.localeCompare(b.name, undefined, { numeric: true }) || a.key.localeCompare(b.key),
    );
}

export function selectRows(rows: Entry[], filters: Filters, selected?: Selection) {
  const search = filters.search.trim().toLowerCase();
  const results = rows.filter((row) => {
    if (selected && !matches(row, selected.metric)) return false;
    if (selected?.by && groupLabel(row, selected.by).key !== selected.key) return false;
    if (filters.sid && filters.sid !== person(row).sid) return false;
    if (!search) return true;
    return [
      row.title,
      row.procedure_id,
      row.station,
      row.job,
      row.operation,
      row.serial,
      entryKey(row),
      row.task_id,
      person(row).name,
      isRecord(row) && row.operator_name,
    ].some((value) => value && value.toLowerCase().includes(search));
  });
  // Each metric covers only one of the service's two newest-first streams.
  return selected && oldestFirst.has(selected.metric) ? results.reverse() : results;
}

function utcDay(value: string) {
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString().slice(0, 10) : '';
}

// Treat each report as an indivisible response. Never present a plausible partial total.
export function validateReport(data: SopInsights, scope: Scope) {
  const incomplete = () =>
    new UiFailure('The activity report is incomplete. Refresh and try again.');
  const { records, dates, start_date: start, end_date: end } = data;
  if (
    !Array.isArray(records) ||
    !Array.isArray(dates) ||
    !!data.next_page ||
    records.length + dates.length > (scope.full_history || scope.paged ? 100_000 : 3000) ||
    !start ||
    !end ||
    !utcDay(data.now) ||
    utcDay(start) !== start ||
    utcDay(end) !== end ||
    start > end ||
    (scope.start_date && scope.start_date !== start) ||
    (scope.end_date && scope.end_date !== end) ||
    (!scope.end_date &&
      (utcDay(data.now) !== end ||
        (scope.full_history
          ? start !== '2000-01-01'
          : Date.parse(end) - Date.parse(start) !== 29 * 86400000)))
  )
    throw incomplete();
  const inRange = (day: string) => start <= day && day <= end;
  const keys = new Set<string>();
  for (const row of [...records, ...dates]) {
    const key = entryKey(row);
    if (
      !row.procedure_id ||
      !row.revision ||
      !row.station ||
      !row.title ||
      !person(row)?.sid ||
      !key ||
      keys.has(key) ||
      (scope.procedure_id && scope.procedure_id !== row.procedure_id) ||
      (scope.station && scope.station.toLowerCase() !== row.station.toLowerCase())
    )
      throw incomplete();
    keys.add(key);
  }
  for (const row of dates) {
    if (
      !row.task_id ||
      !row.event ||
      !row.worker ||
      !inRange(row.due_on) ||
      !utcDay(row.due_at) ||
      ![null, 'failed', 'done', 'started', 'cancelled', 'moved'].includes(row.action) ||
      typeof row.missed !== 'boolean' ||
      typeof row.was_started !== 'boolean' ||
      (row.action === 'done') !== !!row.finished_at ||
      (row.action === 'cancelled' && row.missed) ||
      (row.resolved && row.action !== 'failed')
    )
      throw incomplete();
  }
  for (const row of records) {
    if (
      !!row.audit ||
      !row.record_id ||
      !row.actor ||
      !inRange(utcDay(row.recorded_at)) ||
      !['run', 'feedback', 'read'].includes(row.action) ||
      !Array.isArray(row.failed) ||
      !Array.isArray(row.critical_failed) ||
      row.critical_failed.some((step) => !row.failed.includes(step)) ||
      (row.action !== 'run' && (row.task_id || row.failed.length)) ||
      !!row.task_id !== !!row.due_on ||
      (row.due_on && inRange(row.due_on) && !keys.has(row.task_id + '/' + row.due_on))
    )
      throw incomplete();
  }
  return data;
}
