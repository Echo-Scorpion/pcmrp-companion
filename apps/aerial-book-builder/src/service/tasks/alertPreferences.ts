import { UiFailure } from '../interfaceLanguage/issue';
import { counter } from '../../lib/remoteProtocol';
import type { TaskAlertQuery, TaskAlertReport, TaskTopicCount } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { tasks } from './taskClient';

export type AlertScope = TaskAlertReport['scope'];
// Only the UI combines these choices. Older clients enforce a fixed topic list.
export type AlertTopic = TaskTopicCount['topic'] | 'feedback';
type Preview = Omit<TaskAlertQuery, 'expected_context'>;
export const notice =
  'Procedure checks need review. Sign in to Companion and open Track tasks. Check holds before starting work.';
export const topicNotice =
  'You have reminders in Companion. Sign in and check Private alerts in Procedures or Training reminders in Skills. Check holds before starting work.';
const changed = 'Alert settings changed. Refresh the preview before saving.';

function live(owner: LeanOwner, scope: AlertScope, signal: AbortSignal, trainingOnly = false) {
  signal.throwIfAborted();
  if (
    (!trainingOnly && !owner.procedures) ||
    !owner.valid() ||
    !['mine', 'team', 'off'].includes(scope) ||
    (scope === 'team' && (!owner.supervise || trainingOnly))
  )
    throw new UiFailure('Reopen Track tasks and check your access.');
}

const training = (topic: AlertTopic) => topic === 'training_due' || topic === 'training_expired';

export function savedTopics(report: TaskAlertReport): AlertTopic[] {
  const topics = report.topics ?? [];
  return report.author_feedback?.enabled ? [...topics, 'feedback'] : topics;
}

export function sameTopics(a: AlertTopic[], b: AlertTopic[]) {
  return a.length === b.length && a.every((topic) => b.includes(topic));
}

function permitted(report: TaskAlertReport, selected: AlertTopic[]) {
  const allowed = new Set<AlertTopic>(report.available_topics?.map((row) => row.topic));
  if (report.author_feedback) allowed.add('feedback');
  return (
    new Set(selected).size === selected.length && selected.every((topic) => allowed.has(topic))
  );
}

type Weekly = NonNullable<TaskAlertReport['weekly_summary']>;
const counts = ['planned', 'expiring', 'overdue', 'attention'] as const;

function validWeekly(report: TaskAlertReport, owner: LeanOwner, trainingOnly: boolean) {
  const value = report.weekly_summary;
  if (value === undefined) return true;
  if (
    !trainingOnly ||
    !value ||
    Array.isArray(value) ||
    Object.keys(value).length !== 7 ||
    typeof value.enabled !== 'boolean' ||
    !day(value.week_of) ||
    new Date(value.week_of).getUTCDay() !== 1 ||
    ![value.matrices, ...counts.map((k) => value[k])].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    return false;
  return value.matrices > 0
    ? owner.supervise
    : value.enabled && counts.every((k) => value[k] === 0);
}

function sameWeek(a: Weekly | null | undefined, b: Weekly | null | undefined) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.enabled === b.enabled &&
      a.week_of === b.week_of &&
      a.matrices === b.matrices &&
      counts.every((key) => a[key] === b[key]))
  );
}

function validFeedback(report: TaskAlertReport, owner: LeanOwner, trainingOnly: boolean) {
  const value = report.author_feedback;
  if (value === undefined) return true;
  if (
    trainingOnly ||
    !report.available_topics ||
    !value ||
    Array.isArray(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.enabled !== 'boolean'
  )
    return false;
  return owner.supervise
    ? value.count !== null && Number.isSafeInteger(value.count) && value.count >= 0
    : value.enabled && value.count === null;
}

function validTopics(report: TaskAlertReport, owner: LeanOwner, trainingOnly: boolean) {
  const { available_topics: options, topics, training_link: link } = report;
  if (!validWeekly(report, owner, trainingOnly) || !validFeedback(report, owner, trainingOnly))
    return false;
  if (report.training_only !== (trainingOnly ? true : undefined)) return false;
  if (
    trainingOnly &&
    (report.scope !== 'off' || report.preview !== 'mine' || report.missed || report.held)
  )
    return false;
  if (options === undefined) {
    // Legacy reports and receipts stay task-only, with the unmodified command body.
    return (
      !trainingOnly &&
      topics === undefined &&
      report.topic_message === undefined &&
      link === undefined
    );
  }
  if (!Array.isArray(options) || !Array.isArray(topics) || report.topic_message !== topicNotice)
    return false;
  const seen = new Set<AlertTopic>();
  for (const row of options) {
    if (!row || !Number.isSafeInteger(row.count) || row.count < 0 || seen.has(row.topic))
      return false;
    if (
      !training(row.topic) &&
      (trainingOnly || !owner.supervise || !['approvals', 'returns', 'reviews'].includes(row.topic))
    )
      return false;
    seen.add(row.topic);
  }
  if (options.some((row) => training(row.topic))) {
    if (typeof link !== 'string' || !/^[0-9a-f]{64}$/.test(link)) return false;
  } else if (link !== undefined) return false;
  return new Set(topics).size === topics.length && topics.every((topic) => seen.has(topic));
}

function day(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

export async function readPreview(owner: LeanOwner, query: Preview, signal: AbortSignal) {
  const trainingOnly = query.training_only === true;
  if (trainingOnly && query.preview != null) throw new UiFailure(changed);
  live(owner, query.preview ?? 'mine', signal, trainingOnly);
  const report = await tasks.alerts(owner, query, signal);
  const { scope, preview, missed, held, first_on: first, last_on: last } = report;
  live(owner, preview, signal, trainingOnly);
  if (
    !counter(report.revision, true) ||
    !['mine', 'team', 'off'].includes(scope) ||
    !['mine', 'team'].includes(preview) ||
    (query.preview && query.preview !== preview) ||
    ![held, missed].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    (preview === 'mine' && held > 0) ||
    (missed + held > 0
      ? !day(first) || !day(last) || first > last
      : first !== null || last !== null) ||
    typeof report.relay_bound !== 'boolean' ||
    report.message !== notice ||
    !validTopics(report, owner, trainingOnly) ||
    !Number.isFinite(Date.parse(report.checked_at)) ||
    (report.last_accepted_at !== null && !Number.isFinite(Date.parse(report.last_accepted_at)))
  )
    throw new UiFailure(
      'The service returned an incomplete alert preview. Refresh and check your access.',
    );
  return report;
}

export async function savePreference(
  owner: LeanOwner,
  preview: TaskAlertReport,
  scope: AlertScope,
  signal: AbortSignal,
  topics: AlertTopic[] = savedTopics(preview),
  weekly = preview.weekly_summary?.enabled ?? false,
) {
  const trainingOnly = preview.training_only === true;
  const changingWeekly = weekly !== (preview.weekly_summary?.enabled ?? false);
  const feedback = topics.includes('feedback');
  const changingFeedback = feedback !== (preview.author_feedback?.enabled ?? false);
  live(owner, scope, signal, trainingOnly);
  if (
    (trainingOnly && scope !== 'off') ||
    (changingWeekly &&
      (typeof weekly !== 'boolean' ||
        !preview.weekly_summary ||
        (weekly && !preview.weekly_summary.matrices))) ||
    (scope !== 'off' && preview.preview !== scope) ||
    !validTopics(preview, owner, trainingOnly) ||
    !permitted(preview, topics)
  )
    throw new UiFailure(changed);
  const current = await readPreview(
    owner,
    trainingOnly ? { training_only: true } : { preview: scope === 'off' ? 'mine' : scope },
    signal,
  );
  live(owner, scope, signal, trainingOnly);
  if (
    preview.revision !== current.revision ||
    preview.scope !== current.scope ||
    preview.training_link !== current.training_link ||
    preview.author_feedback?.enabled !== current.author_feedback?.enabled ||
    (changingFeedback &&
      feedback &&
      preview.author_feedback?.count !== current.author_feedback?.count) ||
    (preview.topics == null) !== (current.topics == null) ||
    !sameTopics(preview.topics ?? [], current.topics ?? []) ||
    !permitted(current, topics) ||
    (changingWeekly &&
      (!current.weekly_summary ||
        (weekly && !sameWeek(preview.weekly_summary, current.weekly_summary)))) ||
    ((scope !== 'off' || topics.length > 0 || (changingWeekly && weekly)) &&
      preview.relay_bound !== current.relay_bound)
  )
    throw new UiFailure(changed);
  return tasks.setAlerts(
    owner,
    {
      scope,
      expected_revision: current.revision,
      ...(current.topics ? { topics: topics.filter((topic) => topic !== 'feedback') } : {}),
      ...(changingFeedback ? { author_feedback: feedback } : {}),
      ...(trainingOnly ? { training_only: true as const } : {}),
      ...(changingWeekly ? { weekly_summary: weekly } : {}),
      ...(topics.some(training) ? { training_link: current.training_link } : {}),
    },
    signal,
  );
}
