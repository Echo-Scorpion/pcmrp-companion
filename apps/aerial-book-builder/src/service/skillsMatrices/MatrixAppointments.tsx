import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import type { SkillsMatrices } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import type { LeanOwner } from '../leanClient';
import { useLeanTask } from '../leanHooks';
import { LeanProblem } from '../LeanShared';
import { training } from '../skillsClient';
import { plannedOn } from '../skillsTools';
import { reviewAppointment, type Reviewed } from './reviewAppointment';

type Props = { owner: LeanOwner; data: SkillsMatrices; refresh: () => void };

export function MatrixAppointments({ owner, data, refresh }: Props) {
  const t = useUiText();
  const task = useLeanTask();
  const [editing, show] = useState(false);
  const [person, choose] = useState('');
  const [skill, pick] = useState('');
  const [date, setDate] = useState<string>();
  const [reviewed, review] = useState<Reviewed>();
  const { selected } = data;
  if (
    !owner.supervise ||
    !selected ||
    selected.definition.archived ||
    selected.version !== selected.latest_version
  )
    return null;
  const targets = data.targets.filter(
    (row) =>
      !row.target.archived &&
      !row.target.manual &&
      (!row.planned_on || !!row.target.planned_on || !!row.matrix_plans),
  );
  const members = new Set(targets.map((r) => r.target.employee_id));
  const people = data.people.filter((p) => members.has(p.employee_id));
  if (!people.length) return null;
  const employee = people.find((p) => p.employee_id === person) ?? people[0];
  const choices = targets.filter((r) => r.target.employee_id === employee.employee_id);
  const row = choices.find((r) => r.target.skill_id === skill) ?? choices[0];
  const prior = plannedOn(row) ?? '';
  const day = date ?? prior;
  const checked =
    reviewed &&
    reviewed.change.employee_id === employee.employee_id &&
    reviewed.change.skill_id === row.target.skill_id &&
    reviewed.change.expected_version === row.version &&
    reviewed.change.matrix_id === selected.matrix_id &&
    (reviewed.change.planned_on ?? '') === day
      ? reviewed
      : undefined;
  function reset() {
    task.clearError();
    review(undefined);
    setDate(undefined);
  }
  if (!editing)
    return (
      <div className="lean-actions">
        <button type="button" onClick={() => show(true)}>
          <CalendarDays size={16} aria-hidden />
          {t('Plan for this matrix')}
        </button>
      </div>
    );
  return (
    <section className="lean-panel lean-stack tight" aria-label={t('Plan for this matrix')}>
      <strong>
        {t('Plan for this matrix')} · {selected.definition.name}
      </strong>
      <small>{t('Other matrices keep their dates.')}</small>
      <fieldset disabled={task.busy || !!checked} className="lean-toolbar">
        <label>
          {t('Employee')}
          <select
            value={employee.employee_id}
            onChange={(event) => {
              reset();
              choose(event.target.value);
              pick('');
            }}
          >
            {people.map((p) => (
              <option value={p.employee_id} key={p.employee_id}>
                {p.employee} · {p.employee_id}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Skill')}
          <select
            value={row.target.skill_id}
            onChange={(event) => {
              reset();
              pick(event.target.value);
            }}
          >
            {choices.map(({ target }) => (
              <option value={target.skill_id} key={target.skill_id}>
                {target.skill} · {target.skill_id}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Training planned')}
          <input
            type="date"
            value={day}
            min={data.today}
            max={row.target.due_on || undefined}
            onChange={(event) => {
              task.clearError();
              setDate(event.target.value);
            }}
          />
        </label>
        {prior && (
          <button type="button" onClick={() => setDate('')}>
            {t('Clear')}
          </button>
        )}
      </fieldset>
      {task.error && <LeanProblem message={task.error} />}
      <div className="lean-actions">
        {checked ? (
          <>
            <strong>
              {prior || '—'} → {day || t('Clear')}
            </strong>
            <button
              type="button"
              className="lean-primary"
              disabled={task.busy}
              onClick={() =>
                void task.run(
                  (signal) => training.appointment(owner, checked, signal),
                  () => {
                    reset();
                    show(false);
                    refresh();
                  },
                )
              }
            >
              {t('Save')}
            </button>
            <button type="button" disabled={task.busy} onClick={() => review(undefined)}>
              {t('Back')}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="lean-primary"
            disabled={
              task.busy ||
              prior === day ||
              (!!day && (day < data.today || (!!row.target.due_on && day > row.target.due_on)))
            }
            onClick={() =>
              void task.run(
                (signal) => reviewAppointment(owner, selected, row, day, signal),
                review,
              )
            }
          >
            {t('Review changes')}
          </button>
        )}
        <button
          type="button"
          disabled={task.busy}
          onClick={() => {
            reset();
            show(false);
          }}
        >
          {t('Cancel')}
        </button>
      </div>
    </section>
  );
}
