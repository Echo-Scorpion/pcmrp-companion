import { useUiText } from '../interfaceLanguage';
import { useId, useState } from 'react';
import { CalendarPlus } from 'lucide-react';
import type { LeanOwner } from '../leanClient';
import { useLeanDraft } from '../leanDrafts';
import { useLeanData, useLeanTask, type ProcedureLink } from '../leanHooks';
import { LeanLoading, LeanPager, LeanProblem } from '../LeanShared';
import {
  tasks,
  type Assignment,
  type TaskKey,
  type TaskOptions,
  type TaskPerson,
  type TaskProcedure,
  type TaskSchedule,
} from './taskClient';
import {
  cadence,
  defaultSchedule,
  earlierToday,
  firstDeadline,
  formatDate,
  localDay,
  nextDate,
  previewDates,
  repeatNames,
  scheduleProblem,
  taskTimestamp,
  zones,
} from './taskDisplay';
import { employeeLabels, lastTaskDay } from './taskFilters';

type Props = {
  owner: LeanOwner;
  link: ProcedureLink;
  initial?: TaskProcedure;
  saved: (key: TaskKey) => void;
  close: () => void;
};
type Draft = Assignment & { selected?: TaskProcedure };

function newDraft(now: string, initial: TaskProcedure | undefined, link: ProcedureLink): Draft {
  return {
    selected: initial,
    procedure_id: initial?.procedure_id ?? '',
    revision: initial?.revision ?? '',
    station: initial?.station ?? '',
    worker_sid: '',
    schedule: defaultSchedule(now),
    job: link.job ?? null,
    operation: link.operation ?? initial?.operation ?? null,
    operation_id: link.operationId ?? null,
    serial: link.serial ?? null,
    instruction: null,
  };
}

export function EmployeeChoices({ people, omit }: { people: TaskPerson[]; omit?: string }) {
  return Array.from(employeeLabels(people))
    .filter(([sid]) => sid !== omit)
    .map(([sid, label]) => (
      <option key={sid} value={sid}>
        {label}
      </option>
    ));
}

function ScheduleFields({
  schedule,
  now,
  change,
}: {
  schedule: TaskSchedule;
  now: string;
  change: (next: TaskSchedule) => void;
}) {
  const t = useUiText();
  const s = schedule;
  const problem = scheduleProblem(s, now, t);
  const days = problem ? [] : previewDates(s);
  const repeating = s.repeat !== 'once';
  const today = localDay(now, Object.hasOwn(zones, s.zone) ? s.zone : 'America/Chicago');
  const endOn = (days: number) => {
    const date = nextDate(s.first_on || today, days);
    return date && date < lastTaskDay ? date : lastTaskDay;
  };
  const previewId = useId();
  return (
    <section className="lean-panel lean-stack">
      <h3>{t('When is it due?')}</h3>
      <div className="lean-fields">
        <label>
          {t('Repeat')}
          <select
            value={s.repeat}
            onChange={(e) => {
              const repeat = e.target.value as TaskSchedule['repeat'];
              change({
                ...s,
                repeat,
                every: 1,
                through: repeat === 'once' ? null : s.through || endOn(364),
              });
            }}
          >
            {Object.entries(repeatNames).map(([id, label]) => (
              <option key={id} value={id}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        {repeating && s.repeat !== 'weekdays' && (
          <label>
            {t('Every how many')}{' '}
            {s.repeat === 'daily' ? t('days') : s.repeat === 'weekly' ? t('weeks') : t('months')}?
            <input
              type="number"
              min={1}
              max={52}
              step={1}
              required
              value={s.every || ''}
              onChange={(e) => change({ ...s, every: Number(e.target.value) })}
            />
          </label>
        )}
        <label>
          {repeating ? t('First due date') : t('Due date')}
          <input
            type="date"
            required
            min={today}
            max={lastTaskDay}
            value={s.first_on}
            onChange={(e) => change({ ...s, first_on: e.target.value })}
          />
        </label>
        {repeating && (
          <label>
            {t('Repeat through')}
            <input
              type="date"
              required
              min={s.first_on}
              max={endOn(1827)}
              value={s.through ?? ''}
              onChange={(e) => change({ ...s, through: e.target.value })}
            />
          </label>
        )}
        <label>
          {t('Due time')}
          <input
            type="time"
            required
            aria-describedby={previewId}
            value={s.due_time}
            onChange={(e) => change({ ...s, due_time: e.target.value })}
          />
        </label>
        <label>
          {t('Time zone')}
          <select
            value={s.zone}
            aria-describedby={previewId}
            onChange={(e) => change({ ...s, zone: e.target.value })}
          >
            {Object.entries(zones).map(([id, label]) => (
              <option key={id} value={id}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Show “Due soon” on this board')}
          <select
            value={s.remind_minutes}
            onChange={(e) => change({ ...s, remind_minutes: Number(e.target.value) })}
          >
            <option value={0}>{t('At the deadline')}</option>
            <option value={15}>{t('15 minutes before')}</option>
            <option value={30}>{t('30 minutes before')}</option>
            <option value={60}>{t('1 hour before')}</option>
            <option value={120}>{t('2 hours before')}</option>
          </select>
        </label>
      </div>
      {problem ? (
        <div id={previewId} className="lean-line">
          <LeanProblem message={problem} />
          <button
            type="button"
            onClick={() =>
              change(defaultSchedule(now, Object.hasOwn(zones, s.zone) ? s.zone : undefined))
            }
          >
            {t('Reset')} · {t('When is it due?')}
          </button>
        </div>
      ) : (
        <div className="task-schedule-note" aria-live="polite" id={previewId}>
          <strong>
            {days.length} {days.length === 1 ? t('check') : t('checks')} · {cadence(s, t)} {t('at')}{' '}
            {s.due_time} · {s.zone}
          </strong>
          <p>
            {taskTimestamp(firstDeadline(s), s.zone)}
            {days
              .slice(1, 3)
              .map((day) => ' · ' + formatDate(day))
              .join('')}
            {days.length > 3 && ' … ' + t('last on') + ' ' + formatDate(days[days.length - 1])}
          </p>
          {earlierToday(s, now) && (
            <p className="lean-caution">
              {t('This time has arrived in')} {s.zone}
              {t('. The first check may already be missed when you assign it.')}
            </p>
          )}
          {s.repeat === 'monthly' && (
            <small>
              {t('Short months use the last day, then return to the original day number.')}
            </small>
          )}
          {repeating && (
            <small>
              {t('Checks stop after the last date shown. Missed checks stay on the board.')}
            </small>
          )}
          {s.zone !== 'UTC' && (
            <small>{t('A skipped hour moves forward. A repeated hour uses the first time.')}</small>
          )}
        </div>
      )}
    </section>
  );
}

function Form({ owner, initial, link, saved, close, options }: Props & { options: TaskOptions }) {
  const t = useUiText();
  const now = options.now;
  const [draft, setDraft, discard, restored] = useLeanDraft<Draft>(
    ['task-assign', initial?.procedure_id, initial?.revision],
    () => newDraft(now, initial, link),
  );
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const filtering = !!(search.trim() || offset);
  const filtered = useLeanData(owner, tasks.options, { search: search.trim(), offset }, filtering);
  const view = filtering ? filtered : { ...filtered, data: options };
  const task = useLeanTask();
  const { selected, quick_complete, ...assignment } = draft;
  const available = view.data?.procedures ?? [];
  const changedRevision =
    selected &&
    available.some(
      (entry) =>
        entry.procedure_id === selected.procedure_id && entry.revision !== selected.revision,
    );
  const quickAllowed =
    !changedRevision &&
    selected?.quick_allowed === true &&
    options.procedures.some((p) => typeof p.quick_allowed === 'boolean');
  const people = view.data?.employees ?? options.employees;
  const employee = people.find((person) => person.sid === draft.worker_sid);
  const released = !!draft.job && /^WO-[0-9A-F]{16}$/i.test(draft.job.trim());
  const pinned = link.operationId !== undefined;
  const ready =
    !!view.data &&
    !!selected &&
    !changedRevision &&
    !!employee &&
    draft.station.trim() &&
    !scheduleProblem(draft.schedule, now) &&
    (!released || (draft.operation_id && draft.operation?.trim()));
  function patch(changes: Partial<Draft>) {
    task.clearError();
    setDraft((before) => ({ ...before, ...changes }));
  }
  function choose(id: string) {
    const next = available.find((p) => p.procedure_id === id);
    patch({
      selected: next,
      quick_complete: undefined,
      procedure_id: next?.procedure_id ?? '',
      revision: next?.revision ?? '',
      station: next?.station ?? '',
      operation: link.operation ?? next?.operation ?? null,
    });
  }
  function save() {
    if (!ready || task.busy) return;
    const body: Assignment = {
      ...assignment,
      ...(quickAllowed && quick_complete ? { quick_complete: true } : {}),
      job: draft.job?.trim() || null,
      operation: draft.operation?.trim() || null,
      operation_id: released ? draft.operation_id : null,
      serial: draft.serial?.trim() || null,
      instruction: draft.instruction?.trim() || null,
    };
    void task.run(
      (signal) => tasks.assign(owner, body, signal, discard),
      (receipt) => {
        discard();
        saved({ task_id: receipt.reference, due_on: body.schedule.first_on });
      },
    );
  }
  return (
    <form
      className="lean-body task-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <fieldset disabled={task.busy} className="lean-stack">
        {restored && (
          <p className="lean-note">
            {t('Your unfinished assignment is back. Check the dates and employee before saving.')}
          </p>
        )}
        <section className="lean-panel lean-stack">
          <h3>{t('Who will do the check?')}</h3>
          {!initial && (
            <label>
              {t('Find an approved procedure')}
              <input
                type="search"
                maxLength={96}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setOffset(0);
                }}
                placeholder={t('Try Inspect, Bay 4 or INS-10')}
              />
            </label>
          )}
          {!view.data ? (
            <LeanLoading {...view} />
          ) : (
            !initial &&
            !available.length && (
              <p className="lean-note">
                {search
                  ? t('No match. Try a different title or ID.')
                  : t(
                      'Approve a procedure before assigning a check. Go back to Procedures to review a draft.',
                    )}
              </p>
            )
          )}
          {initial ? (
            <p>
              <strong>{initial.title}</strong> · {initial.procedure_id} {t('· Revision')}{' '}
              {initial.revision}
            </p>
          ) : (
            <>
              <label>
                {t('Approved procedure')}
                <select
                  required
                  value={changedRevision ? '' : draft.procedure_id}
                  aria-invalid={!!changedRevision}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value="">{t('Choose a procedure')}</option>
                  {selected && !available.some((p) => p.procedure_id === selected.procedure_id) && (
                    <option value={selected.procedure_id}>
                      {selected.title} · {selected.procedure_id} {t('· Revision')}{' '}
                      {selected.revision}
                    </option>
                  )}
                  {available.map((p) => (
                    <option value={p.procedure_id} key={p.procedure_id}>
                      {p.title} · {p.procedure_id} {t('· Revision')} {p.revision}
                    </option>
                  ))}
                </select>
              </label>
              <LeanPager
                size={20}
                offset={offset}
                next={view.data?.next_offset ?? null}
                onPage={setOffset}
              />
            </>
          )}
          {changedRevision && (
            <LeanProblem
              message={
                initial
                  ? t('Refresh and select this revision again.')
                  : t('Version changed. Select again.')
              }
            />
          )}
          <div className="lean-fields">
            <label>
              {t('Employee')}
              <select
                required
                value={employee ? draft.worker_sid : ''}
                aria-invalid={!!draft.worker_sid && !employee}
                onChange={(e) => patch({ worker_sid: e.target.value })}
              >
                <option value="">{t('Choose an employee')}</option>
                <EmployeeChoices people={people} />
              </select>
            </label>
            <label>
              {t('Station')}
              <input
                required
                maxLength={96}
                value={draft.station}
                onChange={(e) => patch({ station: e.target.value })}
                placeholder={t('Bay 4')}
              />
            </label>
          </div>
          {draft.worker_sid && !employee && (
            <LeanProblem message={t('Check employee access or step')} />
          )}
          <small>
            {t(
              'Only employees with Procedures access appear here. A supervisor can hand off a single date later.',
            )}
          </small>
          <label>
            {t('What to check on the card (optional)')}
            <input
              maxLength={96}
              value={draft.instruction ?? ''}
              onChange={(e) => patch({ instruction: e.target.value })}
              placeholder={t('Check the first clip before packing.')}
            />
          </label>
          {quickAllowed && (
            <>
              <label className="lean-check">
                <input
                  type="checkbox"
                  checked={quick_complete === true}
                  onChange={(e) => patch({ quick_complete: e.target.checked })}
                />
                {t('Allow quick completion')}
              </label>
              <small>
                {t(
                  'The employee can confirm on time without a note or photo. Use Start check to record details.',
                )}
              </small>
            </>
          )}
        </section>
        <ScheduleFields
          schedule={draft.schedule}
          now={now}
          change={(schedule) => patch({ schedule })}
        />
        <section className="lean-panel lean-stack">
          <h3>{t('Link the work')}</h3>
          <div className="lean-fields">
            <label>
              {t('Job (optional)')}
              <input
                maxLength={96}
                readOnly={!!link.job}
                value={draft.job ?? ''}
                placeholder={t('Example J-55')}
                onChange={(e) => patch({ job: e.target.value, operation_id: null })}
              />
            </label>
            <label>
              {t('Operation')}
              {!released && ' ' + t('(optional)')}
              <input
                maxLength={256}
                readOnly={!!(selected?.operation || link.operation)}
                required={released}
                value={draft.operation ?? ''}
                onChange={(e) => patch({ operation: e.target.value })}
                placeholder={t('Inspect')}
              />
            </label>
            {released && (
              <label>
                {t('Released step number')}
                <input
                  type="number"
                  min={1}
                  max={40}
                  required
                  readOnly={pinned}
                  value={draft.operation_id ?? ''}
                  onChange={(e) => patch({ operation_id: Number(e.target.value) || null })}
                />
              </label>
            )}
            <label>
              {t('Serial or batch (optional)')}
              <input
                maxLength={96}
                readOnly={!!link.serial}
                value={draft.serial ?? ''}
                onChange={(e) => patch({ serial: e.target.value })}
              />
            </label>
          </div>
          <small>
            {released
              ? t(
                  'Use the number from My Work. The selected employee must be assigned to that step.',
                )
              : t(
                  'For a station check, leave the job blank. Companion gives it an audit number. A blank operation uses the station name.',
                )}
          </small>
        </section>
        <LeanProblem message={task.error} />
        {view.data && (
          <div className="task-summary" role="status">
            <strong>
              {!selected || changedRevision ? t('Choose a procedure') : selected.title}
            </strong>
            <span>{employeeLabels(people).get(draft.worker_sid) ?? t('Choose an employee')}</span>
            {draft.station.trim() && <span>{draft.station}</span>}
            <span>{cadence(draft.schedule, t)}</span>
          </div>
        )}
        <div className="lean-line">
          <button
            type="button"
            onClick={() => {
              discard();
              close();
            }}
          >
            {t('Discard assignment')}
          </button>
          <button type="submit" disabled={!ready || task.busy} className="lean-primary">
            <CalendarPlus size={16} />
            {task.busy ? t('Assigning…') : t('Assign task')}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export default function TaskAssignment(props: Props) {
  const view = useLeanData(props.owner, tasks.options, {});
  if (!view.data) return <LeanLoading {...view} />;
  return <Form {...props} options={view.data} />;
}
