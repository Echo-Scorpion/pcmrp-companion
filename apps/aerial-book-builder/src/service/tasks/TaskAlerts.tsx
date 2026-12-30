import './trainingSummary.css';
import { useUiText } from '../interfaceLanguage';
import { useLayoutEffect, useRef, useState } from 'react';
import type { TaskAlertReport } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import {
  readPreview,
  sameTopics,
  savePreference,
  savedTopics,
  type AlertScope,
  type AlertTopic,
} from './alertPreferences';
import { formatDate } from './taskDisplay';

const labels = {
  off: 'Off',
  mine: 'My missed checks',
  team: 'Team missed checks and holds',
} as const;

const topics = {
  approvals: 'Approvals waiting for me',
  returns: 'Drafts returned to me',
  reviews: 'My procedures due for review',
  feedback: 'Feedback on approved revisions I wrote',
  training_due: 'Training due or expiring within 7 days',
  training_expired: 'Expired qualifications',
} as const satisfies Record<AlertTopic, string>;

export function ReminderChoices({
  report,
  selected,
  toggle,
  weekly,
  onWeekly,
  openSchedule,
  openFeedback,
}: {
  report: TaskAlertReport;
  selected: AlertTopic[];
  toggle: (topic: AlertTopic) => void;
  weekly?: boolean;
  onWeekly?: (enabled: boolean) => void;
  openSchedule?: () => void;
  openFeedback?: () => void;
}) {
  const t = useUiText();
  const options: { topic: AlertTopic; count: number | null }[] = [
    ...(report.available_topics ?? []),
  ];
  if (report.author_feedback)
    options.push({ topic: 'feedback', count: report.author_feedback.count });
  const week = report.training_only && report.weekly_summary;
  if (!options.length && !week)
    return report.training_only ? (
      <p className="lean-caution">
        {t(
          'Ask a Skills supervisor to link your account to your training profile, then refresh the preview.',
        )}
      </p>
    ) : null;
  return (
    <div className="lean-panel lean-stack tight" role="group" aria-label={t('My reminders')}>
      {week && (
        <div className="lean-stack tight">
          <label className="lean-check">
            <input
              type="checkbox"
              checked={weekly ?? week.enabled}
              disabled={!onWeekly || (!week.matrices && !week.enabled)}
              onChange={(e) => onWeekly?.(e.target.checked)}
            />
            <strong>{t('Email me a weekly training summary')}</strong>
          </label>
          {week.matrices ? (
            <>
              <p>
                {t(
                  'Each week, get counts for the matrices you own. Plans and expirations cover the next seven days. Empty weeks are skipped.',
                )}
              </p>
              <dl className="matrix-week-counts">
                <div>
                  <dt>{t('Planned')}</dt>
                  <dd>{week.planned}</dd>
                </div>
                <div>
                  <dt>{t('Expiring soon')}</dt>
                  <dd>{week.expiring}</dd>
                </div>
                <div>
                  <dt>{t('Overdue')}</dt>
                  <dd>{week.overdue}</dd>
                </div>
                <div>
                  <dt>{t('Needs attention')}</dt>
                  <dd>{week.attention}</dd>
                </div>
              </dl>
              <p className="lean-muted">
                {t('A planned renewal may also be expiring or overdue. Names stay in Skills.')}
              </p>
              {openSchedule && (
                <div>
                  <button type="button" onClick={openSchedule}>
                    {t('Review training')}
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="lean-caution">
              {t('Weekly summaries are paused. You can turn them off here.')}
            </p>
          )}
        </div>
      )}
      {!!options.length && (
        <>
          <h3>{t('My reminders')}</h3>
          <p className="lean-muted">
            {t(
              'The numbers include items already reported. Choosing a reminder does not send a message now.',
            )}
          </p>
          {options.map(({ topic, count }) => (
            <label className="lean-check" key={topic}>
              <input
                type="checkbox"
                checked={selected.includes(topic)}
                disabled={count === null && !selected.includes(topic)}
                onChange={() => toggle(topic)}
              />
              {t(topics[topic])}
              {count !== null && ' · ' + count}
            </label>
          ))}
          {openFeedback && !!report.author_feedback?.count && (
            <div>
              <button type="button" onClick={openFeedback}>
                {t('Review feedback')}
              </button>
            </div>
          )}
          {options.some((row) => row.topic === 'approvals') && (
            <p>
              {t(
                'Open Approvals in Procedures for your next decision. Returns go to the draft author. Review dates go to the approved owner, or to the author if no owner was assigned.',
              )}
            </p>
          )}
          {report.training_link && (
            <p>
              {t(
                'Open My training in Skills for overdue assignments and renewals. If your profile is linked again, choose your reminders again.',
              )}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function AlertPreview({
  report,
  extended = false,
  includeChecks = true,
}: {
  report: TaskAlertReport;
  extended?: boolean;
  includeChecks?: boolean;
}) {
  const t = useUiText();
  const { preview, first_on: first, last_on: last, held, missed } = report;
  return (
    <section className="lean-panel lean-stack tight" aria-label={t('Alert preview')}>
      {!report.training_only && includeChecks && (
        <>
          <h3>
            {t('Preview ·')} {t(labels[preview])}
          </h3>
          <p role="status">
            {missed + held === 0 ? (
              t('No open checks match this choice.')
            ) : (
              <>
                {missed} {t('missed')}
                {preview === 'team' && ' · ' + held + ' ' + t('on hold')}
                {first && last && (
                  <>
                    {' '}
                    {t('· Station dates')} {formatDate(first)}
                    {first !== last && ' – ' + formatDate(last)}
                  </>
                )}
              </>
            )}
          </p>
          <p className="lean-muted">
            {t('This snapshot includes checks already reported. It does not send anything.')}
          </p>
        </>
      )}
      {(!report.weekly_summary || extended) && (
        <div className="lean-note">
          <strong>{t('Private notification')}</strong>
          <p>{extended || report.training_only ? report.topic_message : report.message}</p>
        </div>
      )}
      {report.relay_bound ? (
        <p>{t('Private relay connected. A relay receipt confirms handoff only.')}</p>
      ) : (
        <p className="lean-caution">
          {t(
            'Private delivery is unavailable. You can save a preference now. Delivery requires an approved relay and a verified work address.',
          )}
        </p>
      )}
      {report.last_accepted_at && (
        <p>
          {t('Last relay receipt ·')} {new Date(report.last_accepted_at).toLocaleString()}
        </p>
      )}
    </section>
  );
}

export function TaskAlerts({
  owner,
  back,
  trainingOnly = false,
  openSchedule,
  openFeedback,
}: {
  owner: LeanOwner;
  back: () => void;
  trainingOnly?: boolean;
  openSchedule?: () => void;
  openFeedback?: () => void;
}) {
  const t = useUiText();
  const title = trainingOnly ? t('Training reminders') : t('Private alerts');
  const [choice, choose] = useState<AlertScope>();
  const [draft, setDraft] = useState<{
    revision: string;
    link: TaskAlertReport['training_link'];
    topics: AlertTopic[];
    weekly: boolean;
  }>();
  const [confirmed, check] = useState(false);
  const [message, tell] = useState('');
  const select = useRef<HTMLSelectElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  const view = useLeanData(
    owner,
    readPreview,
    trainingOnly ? { training_only: true } : choice && choice !== 'off' ? { preview: choice } : {},
  );
  const task = useLeanTask();
  const report = view.data;
  const selected = choice ?? report?.scope ?? 'off';
  const saved = report ? savedTopics(report) : [];
  const editing =
    draft && draft.revision === report?.revision && draft.link === report?.training_link
      ? draft
      : undefined;
  const picking = editing?.topics ?? saved;
  const alreadyWeekly = report?.weekly_summary?.enabled ?? false;
  const weekly = editing?.weekly ?? alreadyWeekly;
  const off = selected === 'off' && !picking.length && !weekly;
  const unavailable = selected === 'team' && !owner.supervise;
  const changed =
    report &&
    (report.scope !== selected || !sameTopics(saved, picking) || weekly !== alreadyWeekly);
  const ready = changed && !unavailable && (off || confirmed);
  useLayoutEffect(() => {
    if (!returning.current || (!report && !view.error)) return;
    returning.current = false;
    if (document.activeElement === document.body) (select.current ?? refresh.current)?.focus();
  }, [report, view.error]);
  function edit(topics: AlertTopic[], summary: boolean) {
    if (!report) return;
    setDraft({
      revision: report.revision,
      link: report.training_link,
      topics,
      weekly: summary,
    });
    reset(choice);
  }
  function toggle(topic: AlertTopic) {
    edit(
      picking.includes(topic) ? picking.filter((item) => item !== topic) : [...picking, topic],
      weekly,
    );
  }
  function reset(value?: AlertScope) {
    choose(value);
    check(false);
    task.clearError();
    tell('');
  }
  function save() {
    if (!report || !ready || task.busy) return;
    void task.run(
      (signal) => savePreference(owner, report, selected, signal, picking, weekly),
      () => {
        setDraft(undefined);
        reset();
        tell(
          off
            ? trainingOnly
              ? t('Training reminders turned off.')
              : t('Private alerts turned off.')
            : t('Private alert preference saved.'),
        );
        view.reload();
      },
    );
  }
  return (
    <>
      <LeanHeading title={title} back={task.busy ? undefined : back} />
      <section className="lean-body lean-stack" aria-label={title}>
        <p>
          {report?.available_topics?.length || trainingOnly
            ? t(
                'Only you receive these reminders. Companion groups new items into one private notification at most every 15 minutes, even when the app is closed.',
              )
            : t(
                'Choose which open checks should alert you when Companion is closed. Only you receive your alerts. The service groups checks into a single private notification at most once every 15 minutes.',
              )}
        </p>
        {message && (
          <p role="status" className="lean-confirm">
            {message}
          </p>
        )}
        {report ? (
          <>
            <fieldset className="lean-stack" disabled={task.busy}>
              {!trainingOnly && (
                <>
                  <div className="lean-fields">
                    <label>
                      {t('Alert me about')}
                      <select
                        ref={select}
                        value={selected}
                        onChange={(e) => {
                          returning.current = true;
                          reset(e.target.value as AlertScope);
                        }}
                      >
                        <option value="off">
                          {report.available_topics?.length
                            ? t('No missed check alerts')
                            : t(labels.off)}
                        </option>
                        <option value="mine">{t(labels.mine)}</option>
                        {owner.supervise && <option value="team">{t(labels.team)}</option>}
                        {unavailable && (
                          <option value="team" disabled>
                            {t('Team alerts paused')}
                          </option>
                        )}
                      </select>
                    </label>
                    <p>
                      {report.available_topics?.length
                        ? t('Saved task alerts ·')
                        : t('Saved choice ·')}{' '}
                      {t(labels[report.scope])}
                    </p>
                  </div>
                  {(unavailable || report.author_feedback?.count === null) && (
                    <p className="lean-caution">
                      {t(
                        'You no longer supervise Procedures. Turn alerts off or choose your own missed checks.',
                      )}
                    </p>
                  )}
                  <p>
                    {t(
                      'Held work is excluded from personal reminders. A supervisor can review held checks in the team preview. Open Track tasks to check the latest assignment and instructions.',
                    )}
                  </p>
                </>
              )}
              <ReminderChoices
                report={report}
                selected={picking}
                toggle={toggle}
                weekly={weekly}
                onWeekly={(value) => edit(picking, value)}
                openSchedule={changed ? undefined : openSchedule}
                openFeedback={changed ? undefined : openFeedback}
              />
              <AlertPreview
                report={report}
                extended={!!picking.length}
                includeChecks={
                  !unavailable && (selected !== 'off' || (!changed && !picking.length))
                }
              />
              {changed && !off && !unavailable && (
                <label className="lean-check">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => check(e.target.checked)}
                  />
                  {t('I want private alerts for this selection when delivery is available.')}
                </label>
              )}
              <div className="lean-actions">
                <button type="button" className="lean-primary" disabled={!ready} onClick={save}>
                  {task.busy
                    ? t('Checking access…')
                    : off && changed
                      ? trainingOnly
                        ? t('Turn training reminders off')
                        : t('Turn alerts off')
                      : t('Save alert preference')}
                </button>
              </div>
              <LeanProblem message={task.error} />
            </fieldset>
          </>
        ) : (
          <LeanLoading {...view} />
        )}
        <div className="lean-actions">
          <button
            ref={refresh}
            type="button"
            disabled={task.busy}
            onClick={() => {
              setDraft(undefined);
              reset(choice);
              view.reload();
            }}
          >
            {t('Refresh preview')}
          </button>
        </div>
      </section>
    </>
  );
}
