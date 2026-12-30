import { useUiText } from '../interfaceLanguage';
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { ArrowRight, CalendarPlus, RefreshCw, X } from 'lucide-react';
import { StationScan } from '../stationScan';
import ExcelExport from '../ExcelExport';
import type { LeanOwner } from '../leanClient';
import { useLeanDraft } from '../leanDrafts';
import { useLeanData, type ProcedureLink } from '../leanHooks';
import { LeanHeading, LeanLoading, LeanPager, LeanProblem } from '../LeanShared';
import { operationText } from '../procedureWork';
import TaskAssignment, { EmployeeChoices } from './TaskAssignment';
import TaskView from './TaskView';
import { TaskAlerts } from './TaskAlerts';
import {
  tasks,
  taskKey,
  type TaskKey,
  type TaskItem,
  type TaskProcedure,
  type TaskQuery,
} from './taskClient';
import {
  cadence,
  dueLabel,
  parseTaskCode,
  stateLabel,
  taskAction,
  taskCode,
  views,
  type TaskScan,
} from './taskDisplay';
import { exportTasks } from './taskExcel';
import {
  activeTaskFilters,
  employeeLabels,
  firstTaskDay,
  lastTaskDay,
  lastTaskOffset,
  resetTaskFilters,
  taskDateProblem,
  updateTaskFilters,
} from './taskFilters';
import './tasks.css';

type Props = {
  owner: LeanOwner;
  link: ProcedureLink;
  assign?: TaskProcedure;
  scan?: TaskScan;
  openFeedback?: () => void;
  close: () => void;
};
type Mode =
  | { page: 'board' }
  | { page: 'alerts' }
  | { page: 'assign'; initial?: TaskProcedure }
  | { page: 'detail'; key: TaskKey };

function Row({
  item,
  owner,
  open,
}: {
  item: TaskItem;
  owner: LeanOwner;
  open: (value: TaskKey) => void;
}) {
  const t = useUiText();
  const id = useId();
  const status = stateLabel(item);
  const closed = item.status === 'done' || item.status === 'cancelled';
  const danger =
    !closed &&
    (item.missed ||
      item.operation_held ||
      item.status === 'held' ||
      item.status === 'recheck' ||
      !item.worker_enabled);
  return (
    <li className="task-row" data-state={danger ? 'alert' : item.status}>
      <div id={id + '-who'}>
        <b>{item.title}</b>
        <small>
          {item.station} · {item.worker.name}
        </small>
        <small>
          {item.procedure_id} {t('· Revision')} {item.revision}
          {item.current !== item.revision && ' · ' + t('Now') + ' ' + item.current}
        </small>
      </div>
      <div id={id + '-when'}>
        <strong
          className={danger ? 'lean-alert' : item.status === 'done' ? 'lean-good' : undefined}
        >
          {t(status)}
        </strong>
        {item.missed && !closed && status !== 'Missed' && (
          <strong className="lean-alert"> {t('· Missed deadline')}</strong>
        )}
        <p>{dueLabel(item)}</p>
        <small>
          {cadence(item.schedule, t)}
          {item.today && ' ' + t('· Today')}
          {item.failed_count > 0 && item.status !== 'held' && ' ' + t('· Previously failed')}
        </small>
      </div>
      <div id={id + '-job'}>
        <p>{item.job}</p>
        <small>
          {operationText(item.operation, item.operation_id)}
          {item.serial && ' · ' + item.serial}
        </small>
        {!closed && !item.worker_enabled && (
          <strong className="lean-alert">{t('Check employee access or step')}</strong>
        )}
      </div>
      <button
        type="button"
        data-check={taskCode(item, false)}
        aria-describedby={id + '-who ' + id + '-when ' + id + '-job'}
        className={
          !closed &&
          item.worker.sid === owner.context.actor_sid &&
          item.worker_enabled &&
          item.status !== 'planned' &&
          item.status !== 'held' &&
          !item.operation_held
            ? 'lean-primary'
            : ''
        }
        onClick={() => open(taskKey(item))}
      >
        {t(taskAction(item, owner.context.actor_sid))}
      </button>
    </li>
  );
}

function List({
  owner,
  close,
  query,
  setQuery,
  go,
  returnToRef,
}: Pick<Props, 'owner' | 'close'> & {
  query: TaskQuery;
  setQuery: (value: TaskQuery) => void;
  go: (mode: Mode) => void;
  returnToRef: RefObject<string | null>;
}) {
  const t = useUiText();
  const board = useRef<HTMLElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const filterId = useId();
  const scanId = useId();
  const [scan, setScan] = useState('');
  const [problem, setProblem] = useState('');
  const [showFilters, setFilters] = useState(
    !!(query.from_on || query.to_on || query.worker_sid || query.station),
  );
  const people = useLeanData(
    owner,
    tasks.options,
    {},
    owner.supervise && !query.mine && (showFilters || !!query.worker_sid),
  );
  const employee = employeeLabels(people.data?.employees ?? []).get(query.worker_sid ?? '');
  const employeeText =
    employee ?? (people.data || people.error ? t('Check employee access or step') : t('Loading…'));
  const applied = activeTaskFilters(query, employeeText, t);
  const invalid = taskDateProblem(query, t);
  const view = useLeanData(owner, tasks.board, query, !invalid);
  const counts = view.data?.counts;
  function filter(update: Partial<TaskQuery>) {
    setQuery(updateTaskFilters(query, update));
  }
  function open(key: TaskKey) {
    go({ page: 'detail', key });
  }
  const refresh = useEffectEvent(() => {
    // A reload replaces the rows. Restore only a focused check, never a
    // filter, scanner or a control the user moved to during the request.
    returnToRef.current =
      board.current?.querySelector<HTMLButtonElement>('button[data-check]:focus')?.dataset.check ??
      null;
    view.reload();
  });
  useEffect(() => {
    if (!view.data) return;
    const timer = window.setTimeout(() => refresh(), 60_000);
    return () => window.clearTimeout(timer);
  }, [view.data]);
  useLayoutEffect(() => {
    if (!view.data || !board.current) return;
    const last = lastTaskOffset(view.data.counts[query.view]);
    if ((query.offset ?? 0) > last) {
      setQuery({ ...query, offset: last });
      return;
    }
    const target = returnToRef.current;
    returnToRef.current = null;
    if (
      !target ||
      (document.activeElement !== document.body &&
        document.activeElement !== board.current.closest('.task-area'))
    )
      return;
    const check = Array.from(
      board.current.querySelectorAll<HTMLButtonElement>('button[data-check]'),
    ).find((button) => button.dataset.check === target);
    (
      check ?? board.current.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    )?.focus();
  }, [view.data, query, setQuery, returnToRef]);
  return (
    <>
      <LeanHeading
        title={t('Track tasks')}
        back={close}
        help={t(
          'To do shows upcoming reminders, checks due today and earlier work that still needs a pass. Scan a task card or open a row, then start the check. A scan never records work.',
        )}
      >
        <button type="button" onClick={view.reload}>
          <RefreshCw size={16} /> {t('Refresh')}
        </button>
        <button type="button" onClick={() => go({ page: 'alerts' })}>
          {t('Private alerts')}
        </button>
        {owner.supervise && (
          <button type="button" className="lean-primary" onClick={() => go({ page: 'assign' })}>
            <CalendarPlus size={16} /> {t('Assign task')}
          </button>
        )}
      </LeanHeading>
      <section className="lean-body lean-stack task-list" ref={board} aria-label={t('Task board')}>
        <form
          className="lean-toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            const next = parseTaskCode(scan);
            if (!next) {
              setProblem(t('Scan a task card or type the task ID printed below the code.'));
              return;
            }
            setProblem('');
            setScan('');
            if (next.due_on) open({ task_id: next.task_id, due_on: next.due_on });
            else setQuery({ view: 'all', task_id: next.task_id });
          }}
        >
          <label className="lean-grow">
            {t('Scan a task card or type its ID')}
            <input
              autoComplete="off"
              aria-invalid={!!problem}
              aria-describedby={problem ? scanId : undefined}
              maxLength={40}
              value={scan}
              placeholder="TASK/…"
              onChange={(e) => {
                setScan(e.target.value);
                setProblem('');
              }}
            />
          </label>
          <StationScan
            target="tasks"
            onCode={(value) => {
              setScan(value);
              setProblem('');
            }}
          />
          <button type="submit" disabled={!scan.trim()}>
            <ArrowRight size={16} /> {t('Find task')}
          </button>
          {owner.supervise && (
            <label>
              {t('Show')}
              <select
                value={query.mine ? 'mine' : 'team'}
                onChange={(e) => filter({ mine: e.target.value === 'mine', worker_sid: undefined })}
              >
                <option value="team">{t('Team tasks')}</option>
                <option value="mine">{t('My tasks')}</option>
              </select>
            </label>
          )}
        </form>
        {problem && (
          <div id={scanId}>
            <LeanProblem message={problem} />
          </div>
        )}
        {query.task_id && (
          <div className="lean-line lean-note">
            <p>
              {t('Card')} {query.task_id} {t('· Check the date before you start.')}
            </p>
            <button type="button" onClick={() => setQuery(resetTaskFilters(query))}>
              {t('Show all tasks')}
            </button>
          </div>
        )}
        <div className="task-filters" role="group" aria-label={t('Task status')}>
          {(Object.keys(views) as Array<keyof typeof views>).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={query.view === key}
              onClick={() => filter({ view: key })}
            >
              {t(views[key])} <span>{counts?.[key] ?? '…'}</span>
            </button>
          ))}
        </div>
        <div className="lean-toolbar">
          <label className="lean-grow">
            {t('Find work')}
            <input
              type="search"
              placeholder={t('Procedure, job, station or serial')}
              maxLength={96}
              value={query.search ?? ''}
              onChange={(e) => filter({ search: e.target.value || undefined })}
            />
          </label>
          {query.view === 'work' && (
            <label>
              {t('Sort by')}
              <select
                value={query.prioritize_missed ? 'missed' : 'today'}
                onChange={(e) => filter({ prioritize_missed: e.target.value === 'missed' })}
              >
                <option value="today">{t('Today')}</option>
                <option value="missed">
                  {t('Missed')} · {t('On hold')}
                </option>
              </select>
            </label>
          )}
          <button
            ref={more}
            type="button"
            aria-expanded={showFilters}
            aria-controls={showFilters ? filterId : undefined}
            onClick={() => setFilters(!showFilters)}
          >
            {showFilters ? t('Hide filters') : t('More filters')}
          </button>
          <button
            type="button"
            onClick={() => {
              setQuery(resetTaskFilters(query));
              setFilters(false);
              setScan('');
              setProblem('');
            }}
          >
            {t('Reset')}
          </button>
          <ExcelExport
            source={JSON.stringify(query)}
            disabled={!view.data?.items.length}
            title={t('Save all matching dates, activity and recorded checks')}
            workbook={(signal, progress) => exportTasks(owner, query, signal, progress)}
          />
        </div>
        {showFilters && (
          <div className="lean-fields" role="group" aria-label={t('Filters')} id={filterId}>
            <label>
              {t('Station')}
              <input
                type="search"
                maxLength={96}
                value={query.station ?? ''}
                onChange={(e) => filter({ station: e.target.value || undefined })}
              />
            </label>
            {owner.supervise && !query.mine && (
              <label>
                {t('Employee')}
                <select
                  value={query.worker_sid ?? ''}
                  onChange={(e) => filter({ worker_sid: e.target.value || undefined })}
                >
                  <option value="">{t('All employees')}</option>
                  {query.worker_sid && !employee && (
                    <option value={query.worker_sid} disabled>
                      {employeeText}
                    </option>
                  )}
                  <EmployeeChoices people={people.data?.employees ?? []} />
                </select>
              </label>
            )}
            <label>
              {t('Due from')}
              <input
                type="date"
                min={firstTaskDay}
                max={lastTaskDay}
                aria-invalid={!!invalid && !!query.from_on}
                aria-describedby={invalid ? filterId + '-problem' : undefined}
                value={query.from_on ?? ''}
                onChange={(e) => filter({ from_on: e.target.value || undefined })}
              />
            </label>
            <label>
              {t('Due through')}
              <input
                type="date"
                min={firstTaskDay}
                max={lastTaskDay}
                aria-invalid={!!invalid && !!query.to_on}
                aria-describedby={invalid ? filterId + '-problem' : undefined}
                value={query.to_on ?? ''}
                onChange={(e) => filter({ to_on: e.target.value || undefined })}
              />
            </label>
            {people.error && <LeanLoading {...people} />}
          </div>
        )}
        {!showFilters && applied.length > 0 && (
          <div className="task-filters task-applied" role="group" aria-label={t('Filters')}>
            {applied.map(({ key, text }) => (
              <button
                type="button"
                key={key}
                aria-label={t('Remove') + ' · ' + text}
                onClick={() => {
                  more.current?.focus();
                  filter({ [key]: undefined });
                }}
              >
                <span>{text}</span>
                <X size={15} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
        <div className="lean-line">
          <small>
            {query.view === 'work'
              ? t('Upcoming reminders, checks due today and earlier work still waiting for a pass.')
              : query.view === 'missed'
                ? t('Includes checks that passed after the deadline.')
                : query.view === 'failed'
                  ? t('Includes past failures, even after a passing recheck.')
                  : t('Dates and times use each task’s time zone.')}
          </small>
          {view.data && (
            <small>
              {t('Checked at')}{' '}
              {new Date(view.data.now).toLocaleTimeString(undefined, {
                hour: 'numeric',
                minute: '2-digit',
              })}{' '}
              {t('· Updates each minute')}
            </small>
          )}
        </div>
        {invalid ? (
          <div id={filterId + '-problem'}>
            <LeanProblem message={invalid} />
          </div>
        ) : !view.data ? (
          <LeanLoading {...view} />
        ) : (
          <>
            {view.data.items.length ? (
              <ul className="task-rows" aria-label={t(views[query.view])}>
                {view.data.items.map((item) => (
                  <Row
                    owner={owner}
                    key={item.task_id + '/' + item.due_on}
                    item={item}
                    open={(key) => {
                      returnToRef.current = taskCode(key, false);
                      open(key);
                    }}
                  />
                ))}
              </ul>
            ) : (
              <div className="lean-panel">
                <h3>
                  {query.task_id
                    ? t('No matching dates on this card')
                    : query.view === 'work'
                      ? t('No open checks in this view')
                      : t('No matching checks')}
                </h3>
                <p>
                  {query.task_id
                    ? t('Check the ID, filters and your assignment.')
                    : owner.supervise && !counts?.all
                      ? t(
                          'Choose Assign task to schedule an approved procedure, or reset the filters.',
                        )
                      : t('Check Planned for upcoming work or reset the filters.')}
                </p>
              </div>
            )}
            <LeanPager
              size={20}
              offset={query.offset ?? 0}
              next={view.data.next_offset}
              onPage={(offset) => setQuery({ ...query, offset })}
            />
          </>
        )}
      </section>
    </>
  );
}

function Detail({
  owner,
  identity,
  back,
  notice,
}: {
  owner: LeanOwner;
  identity: TaskKey;
  back: () => void;
  notice: string;
}) {
  const t = useUiText();
  const [message, setMessage] = useState(notice);
  const view = useLeanData(owner, tasks.detail, identity);
  const item = view.data?.item;
  return (
    <>
      <LeanHeading title={t('Task details')} back={back}>
        <button
          type="button"
          onClick={() => {
            setMessage('');
            view.reload();
          }}
        >
          <RefreshCw size={16} /> {t('Refresh')}
        </button>
      </LeanHeading>
      <div className="lean-body lean-stack task-detail">
        {message && (
          <p role="status" className={item?.operation_held ? 'lean-caution' : 'lean-confirm'}>
            {message}
          </p>
        )}
        {!view.data ? (
          <LeanLoading {...view} />
        ) : item?.task_id !== identity.task_id || item.due_on !== identity.due_on ? (
          <LeanProblem message={t('The returned task or date changed. Scan the card again.')} />
        ) : (
          <TaskView
            owner={owner}
            detail={view.data}
            saved={(text) => {
              setMessage(text);
              view.reload();
            }}
          />
        )}
      </div>
    </>
  );
}

export default function TaskBoard({ owner, link, assign, scan, close, openFeedback }: Props) {
  const t = useUiText();
  const [mode, go, discard] = useLeanDraft<Mode>(
    ['task-page'],
    () =>
      assign && owner.supervise
        ? { page: 'assign', initial: assign }
        : scan?.due_on
          ? { page: 'detail', key: { task_id: scan.task_id, due_on: scan.due_on } }
          : { page: 'board' },
    (saved) =>
      link.task &&
      scan?.due_on &&
      link.task.task_id === scan.task_id &&
      link.task.due_on === scan.due_on
        ? { page: 'detail', key: link.task }
        : saved,
  );
  const [query, setQuery, clearQuery] = useLeanDraft<TaskQuery>(
    ['task-filters'],
    scan ? { view: 'all', task_id: scan.task_id } : { view: 'work' },
  );
  const [notice, setNotice] = useState('');
  const area = useRef<HTMLDivElement>(null);
  const returnToRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    area.current?.closest('.lean-area')?.scrollTo(0, 0);
    area.current?.focus({ preventScroll: true });
  }, [mode.page]);
  function back() {
    setNotice('');
    go({ page: 'board' });
  }
  function exit() {
    discard();
    clearQuery();
    close();
  }
  if (!owner.procedures || !owner.valid())
    return <LeanProblem message={t('Reopen Track tasks and check your access.')} />;
  return (
    <div className="task-area" ref={area} tabIndex={-1}>
      {mode.page === 'alerts' ? (
        <TaskAlerts owner={owner} back={back} openFeedback={openFeedback} />
      ) : mode.page === 'assign' && owner.supervise ? (
        <>
          <LeanHeading title={t('Assign a task')} back={mode.initial ? exit : back} />
          <TaskAssignment
            owner={owner}
            initial={mode.initial}
            link={link}
            close={mode.initial ? exit : back}
            saved={(key) => {
              setQuery({ view: 'all', task_id: key.task_id });
              setNotice(t('Task assigned. Print a card or go back to see the scheduled dates.'));
              go({ page: 'detail', key });
            }}
          />
        </>
      ) : mode.page === 'detail' ? (
        <Detail owner={owner} identity={mode.key} notice={notice} back={back} />
      ) : (
        <List
          owner={owner}
          close={exit}
          go={go}
          query={owner.supervise ? query : { ...query, worker_sid: undefined }}
          setQuery={setQuery}
          returnToRef={returnToRef}
        />
      )}
    </div>
  );
}
