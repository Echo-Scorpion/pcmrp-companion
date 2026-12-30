import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useLayoutEffect, useRef, useState } from 'react';
import { LeanProblem } from './LeanShared';
import { useLeanTask } from './leanHooks';
import { useLeanDraft } from './leanDrafts';
import { training } from './skillsClient';
import { skillLevels } from './skillCoverage';
import type { TrainingProps } from './SkillsTraining';
import type { SkillsTeam } from './skillsTools';

type ChangeGoal = TrainingProps & { saved: (message: string) => void };

function Minimum({
  owner,
  team,
  saved,
  close,
}: ChangeGoal & { team: SkillsTeam; close: () => void }) {
  const t = useUiText();
  const { station, shift, skill_id, goal } = team;
  const [edit, change, discard] = useLeanDraft(
    ['skills-goal', station, shift, skill_id, goal?.revision],
    {
      level: goal?.level ?? 3,
      minimum: String(goal?.minimum || 1),
    },
  );
  const task = useLeanTask();
  const first = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    first.current?.focus();
  }, []);
  const minimum = Number(edit.minimum);
  const removal = !!goal?.minimum && minimum === 0;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (
          !edit.minimum ||
          !Number.isInteger(minimum) ||
          minimum > 9999 ||
          (minimum < 1 && !removal)
        )
          return;
        void task.run(
          (signal) =>
            training.goal(
              owner,
              {
                station,
                shift,
                skill_id,
                level: edit.level,
                minimum,
                expected_version: goal?.revision ?? '0',
              },
              signal,
              discard,
            ),
          () => {
            discard();
            saved(
              (removal ? t('Minimum removed') : t('Minimum saved')) +
                ' · ' +
                station +
                ' / ' +
                shift +
                ' · ' +
                team.skill,
            );
          },
        );
      }}
    >
      <fieldset disabled={task.busy} className="lean-panel lean-stack">
        <h3>
          {team.skill} · {station} / {shift}
        </h3>
        <p>
          {t(
            'How many people need to do this job on this shift? For example, choose 2 people at level 3 so either can work independently.',
          )}
        </p>
        <div className="lean-toolbar">
          <label>
            {t('People needed')}
            <input
              ref={first}
              type="number"
              min={goal?.minimum ? 0 : 1}
              max={team.required ? 9999 : 0}
              step="1"
              required
              value={edit.minimum}
              onChange={(e) => change({ ...edit, minimum: e.target.value })}
            />
          </label>
          <label>
            {t('Minimum level')}
            <select
              value={edit.level}
              onChange={(e) => change({ ...edit, level: Number(e.target.value) })}
            >
              {skillLevels.slice(1).map((name, n) => (
                <option key={name} value={n + 1}>
                  {n + 1} · {t(name)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {goal?.minimum ? (
          <small>
            {t('Enter 0 to remove this minimum. Individual targets and evidence stay on file.')}
          </small>
        ) : null}
        {minimum > team.required && (
          <p className="lean-note">
            {t('Only')} {team.required} {t('people have this target.')}{' '}
            {team.required
              ? t('Assign the skill to more people to cover this shift.')
              : t('Add an active target or enter 0 to remove the minimum.')}
          </p>
        )}
        <div className="lean-actions">
          <button type="submit" className="lean-primary">
            {removal ? t('Remove minimum') : t('Save minimum')}
          </button>
          <button
            type="button"
            onClick={() => {
              discard();
              close();
            }}
          >
            {t('Cancel')}
          </button>
        </div>
        <LeanProblem message={task.error} />
      </fieldset>
    </form>
  );
}

export function SkillsTeams({
  rows,
  whole,
  ...props
}: ChangeGoal & { rows: SkillsTeam[]; whole: boolean }) {
  const t = useUiText();
  const [selected, select] = useState<SkillsTeam>();
  return (
    <div className="lean-stack">
      <p>
        {whole
          ? t(
              'A minimum counts active people with a current level at or above the one you choose. Individual targets may be higher. People with expired, unavailable or changed credentials do not count.',
            )
          : t(
              'Clear the employee and procedure filters to see and set minimum staffing for a full shift.',
            )}
      </p>
      {selected && (
        <Minimum
          {...props}
          team={selected}
          key={JSON.stringify([selected.station, selected.shift, selected.skill_id])}
          close={() => select(undefined)}
        />
      )}
      <table className="lean-table skills-list" aria-label={t('Station coverage')}>
        <thead>
          <tr>
            <th>{t('Station / shift')}</th>
            <th>{t('Skill')}</th>
            <th>{t('Personal targets met')}</th>
            {whole && <th>{t('Shift minimum')}</th>}
            <th>{t('Planned')}</th>
            <th>{t('Expires soon')}</th>
            <th>{t('Overdue')}</th>
            <th>{t('Action')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => (
            <tr key={JSON.stringify([g.station, g.shift, g.skill_id])}>
              <th scope="row">
                {g.station} / {g.shift}
              </th>
              <td>
                {g.skill}
                <small>{g.skill_id}</small>
              </td>
              <td>
                {g.met} / {g.required}
              </td>
              {whole && (
                <td>
                  {g.goal?.minimum ? (
                    <>
                      <strong>
                        {g.qualified} {t('of')} {g.goal.minimum} {t('at level')} {g.goal.level}+
                      </strong>
                      <small className={g.shortage ? 'lean-alert' : 'lean-good'}>
                        {g.shortage
                          ? formatUi(t('{count} more needed'), { count: g.shortage })
                          : t('Minimum met')}
                      </small>
                    </>
                  ) : (
                    t('None set')
                  )}
                </td>
              )}
              <td>{g.scheduled}</td>
              <td>{g.expiring}</td>
              <td>{g.overdue}</td>
              <td>
                <div className="lean-actions">
                  {whole && (
                    <button type="button" onClick={() => select(g)}>
                      {g.goal?.minimum ? t('Edit minimum') : t('Set minimum')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      props.go({
                        view: 'assign',
                        station: g.station,
                        shift: g.shift,
                        skill: g.skill_id,
                      })
                    }
                  >
                    {t('Choose people')}
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
