import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { PartRule, ScheduleRun, WorkCalendar } from './generated/types.gen';
import { calendarDraft, lineName, updateRule, type PlanningEditor } from './planningDraft';
import {
  calendarLoad,
  capacityWindow,
  closedOn,
  dependencyProblem,
  plusDays,
} from './planningCapacity';

const week = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function CalendarLoad({ run }: { run: ScheduleRun }) {
  const first = run.draft.start_on ?? run.projection.business_date;
  const [start, setStart] = useState(first);
  const { loads: load, selectedDays } = useMemo(() => calendarLoad(run), [run]);
  if (!load.size) return null;
  const { days, previous, next, includesWork } = capacityWindow(start, selectedDays);
  return (
    <section className="pp-section">
      <h3>Daily capacity</h3>
      <p>
        Each cell shows jobs scheduled out of available slots. Firm jobs already reserve capacity.
      </p>
      <div className="pp-row pp-spread">
        <strong role="status">
          {start} – {days.at(-1)}
          {!includesWork && ' · No selected jobs this week'}
        </strong>
        <div className="pp-row">
          {previous && (
            <button className="pp-link" type="button" onClick={() => setStart(previous)}>
              Previous scheduled work
            </button>
          )}
          {next && (
            <button className="pp-link" type="button" onClick={() => setStart(next)}>
              Next scheduled work · {next}
            </button>
          )}
        </div>
      </div>
      <div className="pp-fields">
        <button
          type="button"
          className="settings-button"
          disabled={!plusDays(start, -7)}
          onClick={() => setStart(plusDays(start, -7))}
        >
          Previous week
        </button>
        <label>
          Week starting
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={start}
            onChange={(e) => {
              const value = e.target.value;
              if (!value || plusDays(value, 0)) setStart(value || first);
            }}
          />
        </label>
        <button
          type="button"
          className="settings-button"
          disabled={!plusDays(start, 7)}
          onClick={() => setStart(plusDays(start, 7))}
        >
          Next week
        </button>
        <button
          className="pp-link"
          type="button"
          disabled={start === first}
          onClick={() => setStart(first)}
        >
          Back to plan start
        </button>
      </div>
      <div
        className="pp-table pp-load"
        tabIndex={0}
        role="region"
        aria-label="Daily work center load"
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Center</th>
              {days.map((day) => (
                <th key={day} scope="col">
                  {week[(new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7]}
                  <small>{day.slice(5)}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {run.draft.calendars
              ?.filter((c) => load.has(c.name))
              .map((center) => (
                <tr key={center.name}>
                  <th scope="row">{center.name}</th>
                  {days.map((day) => {
                    const { firm, selected } = load.get(center.name)?.get(day) ?? {
                      firm: 0,
                      selected: 0,
                    };
                    const used = firm + selected;
                    const closed = closedOn(center, day);
                    const over = used > (closed ? 0 : center.capacity);
                    const label =
                      day + ' · ' + center.name + ' · ' + firm + ' firm, ' + selected + ' selected';
                    return (
                      <td
                        key={day}
                        title={label}
                        data-load={
                          over ? 'over' : !closed && used === center.capacity ? 'full' : undefined
                        }
                        aria-label={
                          label +
                          (closed ? ' · Closed' : ' of ' + center.capacity) +
                          (over ? ' · Over capacity' : '')
                        }
                      >
                        {closed ? (
                          <span>Closed</span>
                        ) : (
                          <>
                            {used} / {center.capacity}
                            <meter
                              min={0}
                              max={center.capacity}
                              value={Math.min(used, center.capacity)}
                              aria-label={label}
                            />
                          </>
                        )}
                        {over && <strong className="pp-caution">Over capacity</strong>}
                        {!!firm && <small>{firm} firm</small>}
                      </td>
                    );
                  })}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CenterForm({
  draft,
  run,
  update,
  previous,
  finish,
  nameField,
}: PlanningEditor & {
  previous?: WorkCalendar;
  finish: () => void;
  nameField: RefObject<HTMLInputElement | null>;
}) {
  const [closed, setClosed] = useState(previous?.closed ?? []);
  const [day, setDay] = useState('');
  const [issue, setIssue] = useState('');
  const days = previous?.weekdays ?? [1, 2, 3, 4, 5];
  return (
    <form
      className="pp-section"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const name = String(data.get('name')).trim();
        const owner = String(data.get('owner')).trim();
        const weekdays = data.getAll('weekdays').map(Number);
        if (!name || !owner || !weekdays.length)
          return setIssue('Enter a center, an owner and at least one working day.');
        if (
          draft.calendars?.some(
            (row) => row !== previous && row.name.toLowerCase() === name.toLowerCase(),
          )
        )
          return setIssue('Choose a unique center name.');
        const calendar = { name, owner, weekdays, capacity: Number(data.get('capacity')), closed };
        const lines = data.has('assign') ? (run.projection.lines ?? []) : [];
        const next = calendarDraft(draft, calendar, lines, previous?.name ?? name);
        if (next.rules.length > 300)
          return setIssue(
            'This would exceed 300 part rules. Clear “Assign all” or select fewer orders.',
          );
        update(next);
        finish();
      }}
    >
      <h3>{previous ? 'Edit work center' : 'New work center'}</h3>
      <div className="pp-fields">
        <label>
          Center name
          <input
            ref={nameField}
            name="name"
            defaultValue={previous?.name}
            maxLength={256}
            required
          />
        </label>
        <label>
          Owner or team
          <input name="owner" defaultValue={previous?.owner} maxLength={256} required />
        </label>
        <label>
          Jobs per day
          <input
            name="capacity"
            aria-describedby="planning-capacity-hint"
            type="number"
            min={1}
            max={100}
            step={1}
            required
            defaultValue={previous?.capacity ?? 1}
          />
        </label>
      </div>
      <small id="planning-capacity-hint">
        Enter how many jobs can run at once. For one machine that handles one job at a time, enter
        1.
      </small>
      <fieldset className="pp-row">
        <legend>Working days</legend>
        {week.map((name, i) => (
          <label className="pp-check" key={name}>
            <input
              type="checkbox"
              name="weekdays"
              value={i + 1}
              defaultChecked={days.includes(i + 1)}
            />
            {name}
          </label>
        ))}
      </fieldset>
      <div className="pp-fields">
        <label>
          Closed on
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="settings-button"
          disabled={!day || !plusDays(day, 0) || closed.includes(day) || closed.length >= 366}
          onClick={() => {
            setClosed([...closed, day].sort());
            setDay('');
          }}
        >
          Add closure
        </button>
        {closed.map((value) => (
          <button
            type="button"
            key={value}
            className="pp-link"
            aria-label={'Remove closure ' + value}
            onClick={() => setClosed(closed.filter((d) => d !== value))}
          >
            {value} ×
          </button>
        ))}
      </div>
      <label className="pp-check">
        <input name="assign" type="checkbox" defaultChecked={!draft.calendars?.length} /> Assign all
        unassigned jobs to this center
      </label>
      {issue && (
        <p role="alert" className="pp-caution">
          {issue}
        </p>
      )}
      <div className="pp-row">
        <button className="settings-button">
          {previous ? 'Apply changes' : 'Add work center'}
        </button>
        <button type="button" className="pp-link" onClick={finish}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function JobTable({ run, draft, update, inspect }: PlanningEditor) {
  const lines = run.projection.lines ?? [];
  const jobs = lines.filter((line) => line.action === 'make' || line.action === 'job');
  const [filter, setFilter] = useState('all');
  const rules = new Map(draft.rules?.map((rule) => [rule.part_number, rule]));
  const missing = jobs.filter((line) => !rules.get(line.part_number)?.center);
  const queued = jobs.filter((line) => line.timing.capacity_wait > 0);
  const late = jobs.filter((line) => !!line.timing.days_late);
  const visible =
    filter === 'unassigned'
      ? missing
      : filter === 'waiting'
        ? queued
        : filter === 'late'
          ? late
          : jobs;
  if (!jobs.length) return <p>No jobs need work center capacity in this comparison.</p>;
  return (
    <section className="pp-section">
      <div className="pp-row pp-spread">
        <h3>Jobs and load</h3>
        <label>
          Show jobs
          <select value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="all">All ({jobs.length})</option>
            <option value="unassigned">Unassigned ({missing.length})</option>
            <option value="waiting">Waiting for a slot ({queued.length})</option>
            <option value="late">Finishing late ({late.length})</option>
          </select>
        </label>
      </div>
      <small>
        Assigning a part changes every job for that part. Choose Run comparison to update the dates
        and waits.
      </small>
      {rules.size >= 300 && (
        <p className="pp-caution">
          This plan has 300 part rules. Clear a rule to assign another part.
        </p>
      )}
      {!visible.length ? (
        <p role="status">
          No jobs match this filter.{' '}
          <button type="button" className="pp-link" onClick={() => setFilter('all')}>
            Show all jobs
          </button>
        </p>
      ) : (
        <div className="pp-table pp-job-grid" role="region" aria-label="Jobs and load" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">Job / operation</th>
                <th scope="col">Assign by part</th>
                <th scope="col">Finite dates</th>
                <th scope="col">Waiting days</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((line) => {
                const rule: PartRule = rules.get(line.part_number) ?? {
                  part_number: line.part_number,
                };
                const { timing } = line;
                const name = lineName(lines, line.line_id);
                return (
                  <tr key={line.line_id}>
                    <th scope="row">
                      <button className="pp-link" onClick={() => inspect(line.line_id)}>
                        {name}
                      </button>
                      <small>
                        {line.shortage} {line.unit} · {line.lead_days} working days
                      </small>
                    </th>
                    <td>
                      <select
                        aria-label={'Work center for ' + name}
                        disabled={!rules.has(line.part_number) && rules.size >= 300}
                        value={rule.center ?? ''}
                        onChange={(e) =>
                          update(
                            updateRule(draft, { ...rule, center: e.target.value || undefined }),
                          )
                        }
                      >
                        <option value="">Unassigned</option>
                        {draft.calendars?.map((c) => (
                          <option key={c.name}>{c.name}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {timing.finite_start ?? 'Unknown'} – {timing.finite_finish ?? 'unknown'}
                      {!!timing.days_late && (
                        <small className="pp-caution">
                          {timing.days_late} {timing.days_late === 1 ? 'day' : 'days'} late
                        </small>
                      )}
                      {!!timing.booked.length && (
                        <details>
                          <summary>
                            {timing.booked.length} slots · {line.center}
                          </summary>
                          {timing.booked.join(', ')}
                        </details>
                      )}
                    </td>
                    <td>
                      <span className={timing.capacity_wait ? 'pp-caution' : ''}>
                        {timing.capacity_wait} waiting for a slot · {timing.calendar_wait} closed
                      </span>
                      {!!timing.conflicts.length && (
                        <small>
                          Conflicts with{' '}
                          {timing.conflicts.map((id) => lineName(lines, id)).join(', ')}
                        </small>
                      )}
                      {timing.limiting && (
                        <small>Waiting on {lineName(lines, timing.limiting)}</small>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Dependencies({ run, draft, update }: PlanningEditor) {
  const lines = run.projection.lines ?? [];
  const [issue, setIssue] = useState('');
  const dependencies = draft.dependencies ?? [];
  function options() {
    return lines.map((row, index) => (
      <option key={row.line_id} value={row.line_id}>
        #{index + 1} {row.part_number} · {row.demand_id}
      </option>
    ));
  }
  return (
    <section className="pp-section">
      <h3>Additional dependencies</h3>
      <p>
        The component tree already sets material dependencies. Add a finish-to-start link between
        two occurrences to test another sequence.
      </p>
      {lines.length > 1 && (
        <form
          className="pp-fields"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const before = String(data.get('before')),
              after = String(data.get('after'));
            const problem = dependencyProblem(lines, dependencies, before, after);
            if (problem) return setIssue(problem);
            setIssue('');
            update({ ...draft, dependencies: [...dependencies, { before, after }] });
          }}
        >
          <label>
            Finish first
            <select name="before" required defaultValue="" onChange={() => setIssue('')}>
              <option value="">Choose an operation</option>
              {options()}
            </select>
          </label>
          <label>
            Then start
            <select name="after" required defaultValue="" onChange={() => setIssue('')}>
              <option value="">Choose an operation</option>
              {options()}
            </select>
          </label>
          <button className="settings-button" disabled={dependencies.length >= 80}>
            Add link
          </button>
        </form>
      )}
      {issue && (
        <p role="alert" className="pp-caution">
          {issue}
        </p>
      )}
      {dependencies.map((edge) => (
        <div key={JSON.stringify([edge.before, edge.after])} className="pp-row">
          {lineName(lines, edge.before)} → {lineName(lines, edge.after)}
          <button
            type="button"
            className="pp-link"
            aria-label={
              'Remove link from ' +
              lineName(lines, edge.before) +
              ' to ' +
              lineName(lines, edge.after)
            }
            onClick={() => {
              setIssue('');
              update({ ...draft, dependencies: dependencies.filter((d) => d !== edge) });
            }}
          >
            Remove link
          </button>
        </div>
      ))}
    </section>
  );
}

export function PlanningCenters(editor: PlanningEditor) {
  const { draft, update } = editor;
  const centers = draft.calendars ?? [];
  const [editing, setEditing] = useState<string | undefined>(() =>
    centers.length ? undefined : '',
  );
  const previous = centers.find((c) => c.name === editing);
  const field = useRef<HTMLInputElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const focusAfterEdit = useRef(false);
  const actions = useRef(new Map<string, HTMLButtonElement>());
  const returnTo = useRef<string | undefined>(undefined);
  function edit(name: string | undefined) {
    if (name === editing) {
      field.current?.focus();
      return;
    }
    if (name !== undefined) returnTo.current = name;
    focusAfterEdit.current = true;
    setEditing(name);
  }
  useLayoutEffect(() => {
    if (!focusAfterEdit.current) return;
    focusAfterEdit.current = false;
    const target =
      editing === undefined
        ? (actions.current.get(returnTo.current ?? '') ?? add.current)
        : field.current;
    target?.focus();
  }, [editing]);
  return (
    <div className="pp-stack">
      <div className="pp-row pp-spread">
        <h3>Work center calendars</h3>
        {editing === undefined && (
          <button
            ref={add}
            className="settings-button"
            disabled={centers.length >= 40}
            onClick={() => edit('')}
          >
            New work center
          </button>
        )}
      </div>
      <p>
        Add a work center for each team or machine, assign the jobs below, then choose Run
        comparison. A job uses one slot per working day. Without a center, only the Monday to Friday
        estimate is available.
      </p>
      <small>
        Use the same center name across scenarios to account for firm pilot bookings. Capacity
        covers selected work and those bookings only.
      </small>
      {centers.map((center) => (
        <div className="pp-row pp-spread pp-notes" key={center.name}>
          <div>
            <strong>
              {center.name} · {center.owner}
            </strong>
            <small>
              {center.capacity} slots ·{' '}
              {(center.weekdays ?? [1, 2, 3, 4, 5]).map((d) => week[d - 1]).join(', ')}
            </small>
            {!!center.closed?.length && <small>Closed {center.closed.join(', ')}</small>}
          </div>
          <div className="pp-row">
            <button
              type="button"
              ref={(button) => {
                if (button) actions.current.set(center.name, button);
                else actions.current.delete(center.name);
              }}
              aria-label={'Edit calendar for ' + center.name}
              className="settings-button"
              onClick={() => edit(center.name)}
            >
              Edit calendar
            </button>
            <button
              type="button"
              className="pp-link"
              aria-label={'Remove center ' + center.name}
              onClick={() => {
                update(calendarDraft(draft, null, [], center.name));
                if (editing === center.name) edit(undefined);
                else if (editing === undefined) add.current?.focus();
              }}
            >
              Remove center
            </button>
          </div>
        </div>
      ))}
      {editing !== undefined && (
        <CenterForm
          key={editing}
          {...editor}
          previous={previous}
          nameField={field}
          finish={() => edit(undefined)}
        />
      )}
      <JobTable {...editor} />
      <CalendarLoad run={editor.run} />
      <Dependencies {...editor} />
    </div>
  );
}
