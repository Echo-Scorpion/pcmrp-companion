import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { ArrowRight, CalendarClock, GraduationCap, RefreshCw } from 'lucide-react';
import type { CompanyTarget } from '../companyLinks';
import type { InventorySession } from '../inventorySession';
import type { LeanOwner } from '../leanClient';
import { LeanGate } from '../LeanShared';
import { training, type SkillsAssignment } from '../skillsClient';
import { taskStatus } from '../skillsTools';
import { tasks, taskKey, type TaskPage, type TaskQuery } from '../tasks/taskClient';
import { dueLabel, taskAction } from '../tasks/taskDisplay';
import { checkStatus, learningDue, learningList, nextCheck } from './reminders';
import './reminders.css';

type Common = {
  open: boolean;
  pinned: boolean;
  changePin: (value: boolean) => void;
  go: (to: CompanyTarget) => void;
  count: (area: 'checks' | 'courses', value?: number) => void;
};
type Options = Common & { owner: LeanOwner; refresh: number };

type Refresh<T> = { items?: T; count?: number; error?: boolean; at?: Date };
type Read<T> = (owner: LeanOwner, signal: AbortSignal) => Promise<{ items: T; count: number }>;

// Never keep work details or an active request on a hidden page. The optional
// indicator keeps a number, and only until the next read, access change or blur to tray.
function useReminders<T>(area: 'checks' | 'courses', options: Options, read: Read<T>) {
  const { owner, count, open, pinned, refresh } = options;
  const delay = nextCheck(open, pinned);
  const [result, setResult] = useState<Refresh<T>>({});
  useLayoutEffect(() => {
    if (delay === null) return;
    let sequence = 0;
    let active: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function stop(reset = true) {
      sequence++;
      clearTimeout(timer);
      active?.abort();
      if (reset) count(area);
    }
    function refreshNow(automatic = false) {
      stop(!automatic);
      if (!automatic) setResult({});
      if (document.hidden || !owner.valid()) return;
      const token = sequence;
      active = new AbortController();
      const controller = active;
      const timeout = setTimeout(() => controller.abort(), 30_000);
      void read(owner, controller.signal)
        .then((page) => {
          if (sequence !== token || !owner.valid()) return;
          controller.signal.throwIfAborted();
          if (pinned) count(area, page.count);
          if (open) setResult({ ...page, at: new Date() });
        })
        .catch(() => {
          if (sequence === token) {
            if (open) setResult({ error: true });
            if (pinned) count(area, -1);
          }
        })
        .finally(() => {
          clearTimeout(timeout);
          if (sequence === token && delay !== null && owner.valid())
            timer = setTimeout(() => refreshNow(true), delay);
        });
    }
    const visible = () => refreshNow();
    document.addEventListener('visibilitychange', visible);
    refreshNow();
    return () => {
      document.removeEventListener('visibilitychange', visible);
      stop();
    };
  }, [area, count, delay, open, owner, pinned, read, refresh]);
  return result;
}

function Freshness({ data }: { data: Refresh<unknown> }) {
  if (data.error)
    return <p role="alert">Updates paused. Check your connection or refresh to try again.</p>;
  if (!data.at) return <p role="status">Checking…</p>;
  return (
    <span className="reminder-time">
      Checked{' '}
      <time dateTime={data.at.toISOString()}>
        {data.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
      </time>
    </span>
  );
}

function CheckList(options: Options) {
  const { owner, open, go } = options;
  const [team, setTeam] = useState(false);
  const [offset, setOffset] = useState(0);
  const position = open ? offset : 0;
  const read = useCallback(
    async (actor: LeanOwner, signal: AbortSignal) => {
      const query: TaskQuery = {
        view: 'work',
        mine: !team,
        prioritize_missed: true,
        offset: position,
      };
      const page = await tasks.board(actor, query, signal);
      return { items: page, count: page.counts.work };
    },
    [position, team],
  );
  const view = useReminders<TaskPage>('checks', options, read);
  const page = view.items;
  if (!open) return null;
  return (
    <section aria-labelledby="due-checks">
      <div className="reminder-line">
        <h3 id="due-checks">
          <CalendarClock size={17} aria-hidden />
          Scheduled checks {view.count !== undefined && <span>{view.count}</span>}
        </h3>
        {owner.supervise && (
          <label>
            <input
              type="checkbox"
              checked={team}
              onChange={(e) => {
                setTeam(e.target.checked);
                setOffset(0);
              }}
            />{' '}
            Include my team
          </label>
        )}
      </div>
      <Freshness data={view} />
      {page && (
        <>
          {!page.counts.work ? (
            <p>No checks due or overdue. Completed checks stay in task history.</p>
          ) : (
            <>
              <p>
                Unfinished checks through today and upcoming reminders. Times follow each station.
              </p>
              <ul>
                {page.items.map((item) => (
                  <li key={item.task_id + '/' + item.due_on}>
                    <button
                      type="button"
                      onClick={() => go({ page: 'procedures', task: taskKey(item) })}
                    >
                      <span>
                        <strong>{item.title}</strong>
                        <span>
                          {[item.station, item.job, item.serial, team && item.worker.name]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        <span>{dueLabel(item)}</span>
                      </span>
                      <span>
                        <b
                          data-urgent={
                            item.missed || item.operation_held || item.status === 'recheck'
                          }
                        >
                          {checkStatus(item)}
                        </b>
                        <span className="reminder-link">
                          {taskAction(item, owner.context.actor_sid)}{' '}
                          <ArrowRight size={14} aria-hidden />
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {(position > 0 || page.next_offset !== null) && (
            <div className="reminder-line">
              <button
                type="button"
                className="settings-button"
                disabled={!position}
                onClick={() => setOffset(Math.max(position - 20, 0))}
              >
                Previous checks
              </button>
              <span>
                {page.items.length
                  ? position + 1 + '–' + (position + page.items.length) + ' of ' + page.counts.work
                  : 'List changed'}
              </span>
              <button
                type="button"
                className="settings-button"
                disabled={page.next_offset === null}
                onClick={() => setOffset(page.next_offset ?? 0)}
              >
                More checks
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

type Learning = { rows: SkillsAssignment[]; today: string; linked: boolean };
async function myLessons(owner: LeanOwner, signal: AbortSignal) {
  const { assignments, today, linked } = await training.mine(owner, {}, signal);
  const rows = linked ? learningList(assignments) : [];
  return { items: { rows, today, linked }, count: rows.length };
}

function Lessons(options: Options) {
  const view = useReminders<Learning>('courses', options, myLessons);
  const page = view.items;
  if (!options.open) return null;
  return (
    <section aria-labelledby="due-courses">
      <div className="reminder-line">
        <h3 id="due-courses">
          <GraduationCap size={18} aria-hidden />
          My training {view.count !== undefined && <span>{view.count}</span>}
        </h3>
        <Freshness data={view} />
      </div>
      {page &&
        (!page.linked ? (
          <p>Ask a Skills supervisor to link your account to your employee record.</p>
        ) : !page.rows.length ? (
          <p>You have no unfinished lessons.</p>
        ) : (
          <ul>
            {page.rows.map((row) => (
              <li key={row.code}>
                <button
                  type="button"
                  onClick={() => options.go({ page: 'skills', lessonCode: row.code })}
                >
                  <span>
                    <strong>{row.title}</strong>
                    <span>
                      {row.done} of {row.total} passed · {learningDue(row, page.today)}
                    </span>
                  </span>
                  <span>
                    <b data-urgent={!!row.due_on && row.due_on < page.today}>
                      {taskStatus(row, page.today)}
                    </b>
                    <span className="reminder-link">
                      Open lesson <ArrowRight size={14} aria-hidden />
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}

export default function ShopReminders(
  props: Common & { session: InventorySession; checks: boolean; courses: boolean },
) {
  const [refresh, setRefresh] = useState(0);
  const { open, count } = props;
  useEffect(() => {
    if (open) return;
    const clear = () => {
      count('checks');
      count('courses');
    };
    window.addEventListener('pagehide', clear);
    return () => window.removeEventListener('pagehide', clear);
  }, [open, count]);
  return (
    <div hidden={!props.open} className="shop-reminders">
      <div className="reminder-line">
        <label>
          <input
            type="checkbox"
            checked={props.pinned}
            onChange={(e) => props.changePin(e.target.checked)}
          />{' '}
          Show count on Review my work this session
        </label>
        <button type="button" className="settings-button" onClick={() => setRefresh((n) => n + 1)}>
          <RefreshCw size={14} aria-hidden />
          Refresh reminders
        </button>
      </div>
      <p>
        Checks every minute here
        {props.pinned ? ' and every five minutes while you use other pages' : ''}. Pauses when
        Companion is hidden.
      </p>
      {props.checks && (
        <LeanGate system="procedures" session={props.session} active scope="reminders">
          {(owner) => <CheckList {...props} owner={owner} refresh={refresh} />}
        </LeanGate>
      )}
      {props.courses && (
        <LeanGate system="skills" session={props.session} active scope="reminders">
          {(owner) => <Lessons {...props} owner={owner} refresh={refresh} />}
        </LeanGate>
      )}
    </div>
  );
}
