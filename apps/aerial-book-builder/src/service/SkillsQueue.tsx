import { formatUi } from './interfaceLanguage/issue';
import { useUiText, type UiText } from './interfaceLanguage';
import { useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Printer } from 'lucide-react';
import { StationScan } from './stationScan';
import { StationSetup } from './skillsStation/PassDesk';
import { PersonalLink } from './skillsStation/PersonalLink';
import { LeanLoading, LeanProblem } from './LeanShared';
import { useLeanData } from './leanHooks';
import { useLeanDraft } from './leanDrafts';
import { training, type SkillsAssignment } from './skillsClient';
import {
  byUrgency,
  courseProgress,
  expiring,
  pending,
  taskStatus,
  trainingCode,
} from './skillsTools';
import { skillReasons } from './skillCoverage';
import { targetLessons } from './skillsLearner';
import type { Destination, GoSkills, TrainingProps } from './SkillsTraining';
import type { SkillCoverage } from './generated/types.gen';
import { inFocus, type QueueView } from './skillsProgress/grouping';
import { ProgressGroups, ProgressLayout } from './skillsProgress/ProgressGroups';

function ScanTraining({ go, review }: { go: GoSkills; review: boolean }) {
  const t = useUiText();
  const [scan, set] = useState('');
  const [error, warn] = useState('');
  return (
    <form
      className="lean-stack tight"
      onSubmit={(e) => {
        e.preventDefault();
        const code = trainingCode(scan);
        if (!code) {
          warn(t('Enter the 12 letters and numbers under the QR code.'));
          return;
        }
        go({ view: 'lesson', code, review });
      }}
    >
      <div className="lean-toolbar">
        <label>
          {t('Scan or type a training code')}
          <input
            value={scan}
            maxLength={32}
            autoComplete="off"
            spellCheck={false}
            placeholder="TR/…"
            onChange={(e) => {
              set(e.target.value);
              warn('');
            }}
          />
        </label>
        <StationScan
          target="training"
          onCode={(value) => {
            set(value);
            warn('');
          }}
        />
        <button type="submit" disabled={!scan.trim()}>
          <ArrowRight size={16} />
          {t('Open slip')}
        </button>
      </div>
      <LeanProblem message={error} />
    </form>
  );
}

function Progress({ rows }: { rows: SkillsAssignment[] }) {
  const t = useUiText();
  const { items, done, complete, assigned } = courseProgress(rows);
  if (!assigned) return null;
  return (
    <div className="skills-progress" data-finished={complete === assigned}>
      {complete === assigned && <CheckCircle2 size={17} aria-hidden className="lean-good" />}
      <strong>
        {done} {t('of')} {items} {t('items complete')}
      </strong>
      <progress aria-label={t('Training items completed')} value={done} max={items} />
      <small>
        {complete} {t('of')} {assigned} {t('assignments complete')}
      </small>
    </div>
  );
}

function followUp(row: SkillCoverage, today: string, t: UiText) {
  if (row.gaps.includes('reverify'))
    return t('Ask your trainer to check the new procedure with you.');
  if (row.gaps.includes('unavailable'))
    return t('Ask your supervisor to check the procedure link and access.');
  if (row.gaps.includes('expired')) return t('Ask your supervisor for a renewal.');
  if (row.gaps.includes('below_target'))
    return t('Practice with your trainer and ask for another check.');
  if (row.gaps.length)
    return t('Complete the assigned course or ask your trainer to check your work.');
  if (expiring(row, today))
    return row.expires_on === today
      ? t('Arrange a renewal today.')
      : t('Arrange a renewal before') + ' ' + row.expires_on + '.';
  return '';
}

export function SkillsMine({ owner, go }: TrainingProps) {
  const t = useUiText();
  const view = useLeanData(owner, training.mine, {});
  if (!view.data) return <LeanLoading {...view} />;
  const { assignments, targets, today, linked } = view.data;
  const ordered = linked ? [...assignments].sort(byUrgency) : [];
  const active = ordered.filter(pending);
  return (
    <>
      <div className="lean-line skills-mine-heading">
        <Progress rows={ordered} />
        <ScanTraining go={go} review={false} />
        <button type="button" onClick={view.reload}>
          {t('Refresh')}
        </button>
      </div>
      {!linked && (
        <p className="lean-note">
          {t(
            'Ask your supervisor to link your Companion sign-in in Skills → People. Only your own courses and targets will appear here.',
          )}
        </p>
      )}
      {linked && !active.length && (
        <p role="status" className="lean-confirm">
          {t('No courses are waiting for you. Check your targets below for any renewals.')}
        </p>
      )}
      {active.map((row) => {
        const ready = row.total - row.done - row.waiting - row.locked;
        const label = ready
          ? row.version === '1'
            ? t('Start course')
            : t('Continue course')
          : t('View result');
        return (
          <section key={row.code} className="lean-panel lean-stack tight">
            <div className="lean-line">
              <h3 id={'my-course-' + row.code}>{row.title}</h3>
              <strong className={row.due_on && row.due_on < today ? 'lean-alert' : ''}>
                {row.due_on
                  ? (row.due_on < today ? t('Overdue') + ' · ' : t('Due') + ' ') + row.due_on
                  : t('No due date')}
              </strong>
            </div>
            {row.planned_on && (
              <p className={row.planned_on < today ? 'lean-alert' : ''}>
                {row.planned_on < today
                  ? t('Session date passed. Check with your trainer.')
                  : t('Training session ·') + ' ' + row.planned_on}
              </p>
            )}
            <p>
              {row.station} / {row.shift} {t('· Revision')} {row.revision} · {row.done} {t('of')}{' '}
              {row.total} {t('items complete')}
            </p>
            {!!row.waiting && (
              <p>
                {row.waiting} {t('waiting for a trainer. Show your work to a Skills supervisor.')}
              </p>
            )}
            {!!row.locked && (
              <p className="lean-caution">
                {t('Ask your trainer to review the missed quiz with you and allow another try.')}
              </p>
            )}
            <div className="lean-line">
              <progress
                aria-label={formatUi(t('{title} progress'), { title: row.title })}
                value={row.done}
                max={row.total}
              />
              <button
                type="button"
                className="lean-primary"
                aria-describedby={'my-course-' + row.code}
                onClick={() => go({ view: 'lesson', code: row.code, review: false })}
              >
                {label}
                <ArrowRight size={16} />
              </button>
            </div>
          </section>
        );
      })}
      {linked && (
        <>
          <h3>{t('My targets and renewals')}</h3>
          {!targets.length && (
            <p className="lean-muted">{t('Your supervisor has not set any targets yet.')}</p>
          )}
          {targets.map((row) => {
            const lessons = targetLessons(active, row);
            const next = followUp(row, today, t);
            return (
              <div className="lean-panel lean-line" key={row.target.skill_id}>
                <div className="lean-stack tight">
                  <h4 id={'my-target-' + row.target.skill_id}>
                    {row.target.skill} · {row.level ?? '—'} / {row.target.level}
                  </h4>
                  <p>
                    {skillReasons(row, t).join(' · ')}
                    {row.assessed_on && ' ' + t('· Checked') + ' ' + row.assessed_on}
                    {row.expires_on && ' ' + t('· Expires') + ' ' + row.expires_on}
                    {!!row.gaps.length &&
                      row.target.due_on &&
                      ' ' + t('· Due') + ' ' + row.target.due_on}
                  </p>
                  {row.target.procedure_id && (
                    <small>
                      {row.target.procedure_id}
                      {row.assessed_revision &&
                        ' ' + t('· Checked on revision') + ' ' + row.assessed_revision}
                      {row.current_revision &&
                        ' ' + t('· Current revision') + ' ' + row.current_revision}
                    </small>
                  )}
                  {next && <strong className="lean-alert">{next}</strong>}
                </div>
                {lessons.length > 0 && (
                  <div className="lean-actions">
                    {lessons.map(({ row: course, route }) => (
                      <button
                        type="button"
                        key={course.code}
                        aria-describedby={'my-target-' + row.target.skill_id}
                        onClick={() => go(route)}
                      >
                        <span>
                          {t('Open')} <bdi>{course.title}</bdi>
                          {lessons.length > 1 && (
                            <small>
                              {course.course_id} {t('· Revision')} {course.revision} · TR/
                              {course.code}
                            </small>
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {ordered.some((a) => !pending(a)) && (
            <>
              <h3>{t('Past courses')}</h3>
              {ordered
                .filter((a) => !pending(a))
                .map((a) => (
                  <div key={a.code} className="lean-line lean-panel">
                    <span id={'my-course-' + a.code}>
                      {!a.cancelled && !a.archived && a.done === a.total && (
                        <CheckCircle2 size={16} aria-hidden />
                      )}{' '}
                      {a.title} · {taskStatus(a, today, t)} · {a.done}/{a.total} {t('items')}
                    </span>
                    <button
                      type="button"
                      aria-describedby={'my-course-' + a.code}
                      onClick={() => go({ view: 'lesson', code: a.code, review: false })}
                    >
                      {t('View record')}
                    </button>
                  </div>
                ))}
            </>
          )}
        </>
      )}
    </>
  );
}

export function SkillsQueue({ owner, go, route }: TrainingProps & { route: Destination<'queue'> }) {
  const t = useUiText();
  const view = useLeanData(owner, training.queue, {
    course_id: route.course,
    employee_id: route.employee,
  });
  const [search, find] = useLeanDraft(['queue-search', route.course, route.employee], '');
  const [status, filter] = useLeanDraft(['queue-status', route.course, route.employee], 'current');
  const [layout, switchView] = useLeanDraft<QueueView>(
    ['queue-view', route.course, route.employee],
    { by: 'list' },
  );
  const [ids, select] = useState<string[]>([]);
  const [delivery, deliver] = useState<SkillsAssignment>();
  const statusPicker = useRef<HTMLSelectElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  if (!view.data) return <LeanLoading {...view} />;
  const { assignments, today } = view.data;
  const shown = assignments.filter(
    (a) =>
      inFocus(a, layout) &&
      [a.employee_id, a.employee, a.station, a.shift, a.title, a.course_id, a.code, ...a.skill_ids]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const filters: Record<string, (a: SkillsAssignment) => boolean> = {
    current: (a) => !a.archived && !a.cancelled,
    open: pending,
    planned: (a) => pending(a) && !!a.planned_on,
    review: (a) => pending(a) && !!a.waiting,
    locked: (a) => pending(a) && !!a.locked,
    notices: (a) => pending(a) && !!a.failure_notice,
    late: (a) => pending(a) && !!a.due_on && a.due_on < today,
    done: (a) => a.done === a.total && !a.archived && !a.cancelled,
    history: (a) => a.archived || a.cancelled,
  };
  const rows = shown.filter(filters[status]).sort(byUrgency);
  // A final pass can empty Needs coaching while the supervisor is in a lesson.
  // Keep the same search and group. Never include these other rows in a print job.
  const current = rows.length ? [] : shown.filter(filters.current);
  const printable = rows.filter((a) => !a.cancelled && !a.archived);
  const print = printable.filter((a) => ids.includes(a.code)).map((a) => a.code);
  function changeStatus(value: string) {
    filter(value);
    select([]);
  }
  function changeLayout(next: QueueView) {
    select([]);
    deliver(undefined);
    switchView(next);
  }
  return (
    <>
      <div className="lean-line">
        <Progress rows={rows} />
        <ScanTraining
          go={(next) => go(next.view === 'lesson' ? { ...next, returnTo: route } : next)}
          review
        />
      </div>
      <StationSetup owner={owner} />
      {delivery && owner.supervise && (
        <PersonalLink
          key={delivery.code}
          owner={owner}
          learner={delivery}
          close={() => deliver(undefined)}
        />
      )}
      {(route.course || route.employee) && (
        <div className="lean-actions">
          <strong>
            {t('Showing')} {route.course ?? route.employee}
          </strong>
          {route.course && (
            <button
              type="button"
              onClick={() => go({ view: 'replacement', course: route.course! })}
            >
              {t('Affected learners')}
            </button>
          )}
          <button type="button" onClick={() => go({ view: 'queue' })}>
            {t('All assignments')}
          </button>
        </div>
      )}
      <ProgressLayout layout={layout} change={changeLayout} />
      <div className="lean-toolbar">
        <label className="lean-grow">
          {t('Person, course, skill ID, station or shift')}
          <input
            type="search"
            ref={searchBox}
            value={search}
            onChange={(e) => {
              find(e.target.value);
              select([]);
            }}
          />
        </label>
        <label>
          {t('Show')}
          <select ref={statusPicker} value={status} onChange={(e) => changeStatus(e.target.value)}>
            <option value="current">{t('Current and complete')}</option>
            <option value="open">{t('Unfinished')}</option>
            <option value="planned">{t('Planned sessions')}</option>
            <option value="review">{t('Trainer checks')}</option>
            <option value="locked">{t('Needs coaching')}</option>
            <option value="notices">{t('Quiz alerts for me')}</option>
            <option value="late">{t('Overdue')}</option>
            <option value="done">{t('Complete')}</option>
            <option value="history">{t('Archived or cancelled')}</option>
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            select([]);
            view.reload();
          }}
        >
          {t('Refresh')}
        </button>
      </div>
      <div className="lean-actions">
        {(
          [
            ['review', 'Trainer checks'],
            ['locked', 'Needs coaching'],
            ['late', 'Overdue'],
          ] as const
        ).map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-pressed={status === key}
            onClick={() => changeStatus(key === status ? 'current' : key)}
          >
            {t(label)} · {shown.filter(filters[key]).length}
          </button>
        ))}
        {shown.some(filters.notices) && (
          <button
            type="button"
            aria-pressed={status === 'notices'}
            onClick={() => changeStatus(status === 'notices' ? 'current' : 'notices')}
          >
            {t('Quiz alerts for me')} · {shown.filter(filters.notices).length}
          </button>
        )}
        {(layout.by === 'list' || !!layout.id) && !!printable.length && (
          <button
            type="button"
            disabled={!print.length || print.length > 100}
            onClick={() => go({ view: 'slips', codes: print })}
          >
            <Printer size={16} />
            {t('Print selected (')}
            {print.length})
          </button>
        )}
      </div>
      {!rows.length ? (
        <div className="lean-panel lean-stack tight">
          {shown.length > 0 ? (
            <div className="lean-line">
              <div role="status" className="lean-stack tight">
                {current.length ? (
                  <>
                    <strong>{t('Current and complete')}</strong>
                    <Progress rows={current} />
                  </>
                ) : (
                  <strong>{t('Archived or cancelled')}</strong>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  changeStatus(current.length ? 'current' : 'history');
                  statusPicker.current?.focus();
                }}
              >
                {t('View assignments')} <ArrowRight size={16} aria-hidden />
              </button>
            </div>
          ) : (
            <>
              <p role="status">
                {assignments.length
                  ? t('No assignments match. Change the filters.')
                  : t('Choose Assign course to set a deadline and give people their training.')}
              </p>
              {search.trim() && (
                <div className="lean-actions">
                  <button
                    type="button"
                    onClick={() => {
                      find('');
                      select([]);
                      searchBox.current?.focus();
                    }}
                  >
                    {t('Clear search')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      ) : layout.by !== 'list' && !layout.id ? (
        <ProgressGroups
          rows={rows}
          by={layout.by}
          history={status === 'history'}
          change={changeLayout}
        />
      ) : (
        <div className="lean-scroll">
          <table className="lean-table skills-list" aria-label={t('Course assignments')}>
            <thead>
              <tr>
                <th>
                  {!!printable.length && (
                    <input
                      type="checkbox"
                      aria-label={t('Select up to 100 slips')}
                      checked={print.length === Math.min(100, printable.length)}
                      onChange={(e) =>
                        select(e.target.checked ? printable.slice(0, 100).map((a) => a.code) : [])
                      }
                    />
                  )}
                </th>
                <th>{t('Employee')}</th>
                <th>{t('Course')}</th>
                <th>{t('Progress')}</th>
                <th>{t('Deadline')}</th>
                <th>{t('Action')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.code}>
                  <td>
                    {!a.archived && !a.cancelled && (
                      <input
                        type="checkbox"
                        aria-label={t('Print') + ' ' + a.employee + ' ' + a.title}
                        checked={ids.includes(a.code)}
                        disabled={print.length >= 100 && !ids.includes(a.code)}
                        onChange={(e) =>
                          select(
                            e.target.checked ? [...ids, a.code] : ids.filter((id) => id !== a.code),
                          )
                        }
                      />
                    )}
                  </td>
                  <th scope="row">
                    {a.employee}
                    <small>
                      {a.employee_id} · {a.station} / {a.shift}
                    </small>
                  </th>
                  <td>
                    {a.title}
                    <small>
                      {a.course_id} {t('· Revision')} {a.revision}
                    </small>
                  </td>
                  <td>
                    <strong className={a.done === a.total ? 'lean-good' : ''}>
                      {a.done} / {a.total}
                    </strong>
                    <small>{taskStatus(a, today, t)}</small>
                    {a.failure_notice && <small className="lean-alert">{t('Missed quiz')}</small>}
                  </td>
                  <td className={pending(a) && a.due_on && a.due_on < today ? 'lean-alert' : ''}>
                    {a.due_on ?? '—'}
                    {pending(a) && a.planned_on && (
                      <small>
                        {t('Session ·')} {a.planned_on}
                      </small>
                    )}
                  </td>
                  <td>
                    <div className="lean-actions">
                      <button
                        type="button"
                        onClick={() =>
                          go({ view: 'lesson', code: a.code, review: true, returnTo: route })
                        }
                      >
                        {pending(a) && (a.waiting || a.locked) ? t('Check work') : t('Open')}
                      </button>
                      {owner.supervise && pending(a) && (
                        <button type="button" onClick={() => deliver(a)}>
                          {t('Course link')}
                        </button>
                      )}
                      {!pending(a) && !a.archived && (
                        <button
                          type="button"
                          onClick={() =>
                            go({ view: 'assign', course: a.course_id, employee: a.employee_id })
                          }
                        >
                          {t('Reassign')}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
