import { useUiText } from '../interfaceLanguage';
import { useMemo, useState } from 'react';
import type { SkillCoverage, SkillTarget, SkillsMatrices } from '../generated/types.gen';
import { LeanProblem } from '../LeanShared';
import { LevelMark, type LevelDisplay } from '../SkillGrid';
import { Portrait } from '../skillsEvidence/FileControls';
import type { LeanOwner } from '../leanClient';
import { plannedOn } from '../skillsTools';
import { matrixCoverage, type MatrixCell } from './matrixCoverage';
import { sameSkill } from './matrixDraft';
import { ProcedureHeading, type OpenProcedure } from './ProcedureHeading';

export type RecordActions = {
  openProcedure?: OpenProcedure;
  openTarget: (row: SkillCoverage) => void;
  createTarget: (seed: SkillTarget) => void;
};

function Result({
  cell,
  who,
  openTarget,
  createTarget,
  display,
}: RecordActions & { cell: MatrixCell; who: string; display: LevelDisplay }) {
  const t = useUiText();
  const { requirement, record, create, label, qualified, soon } = cell;
  if (!record && !create) return <span className="lean-muted">{label}</span>;
  const levels = (record?.level ?? '—') + ' / ' + requirement.level;
  const planned = record && plannedOn(record);
  const expired = record?.gaps.includes('expired');
  const status = expired ? 'expired' : qualified ? (soon ? 'expiring' : 'qualified') : 'gap';
  return (
    <button
      type="button"
      className="skills-cell sm-result"
      data-status={status}
      aria-label={[who, requirement.skill, levels, label, record ? t('Open training record') : null]
        .filter(Boolean)
        .join(' · ')}
      onClick={() => {
        if (record) {
          // The individual editor changes the shared date. A matrix-only date is not a course session.
          openTarget(
            record.matrix_plans ? { ...record, planned_on: record.target.planned_on } : record,
          );
        } else if (create) createTarget(create);
      }}
    >
      <strong>
        {display === 'levels' ? (
          levels
        ) : (
          <>
            <LevelMark value={record?.level ?? null} display={display} /> /{' '}
            <LevelMark value={requirement.level} display={display} />
          </>
        )}
      </strong>
      <span>{label}</span>
      {record?.expires_on && soon && (
        <small>
          {t('Expires')} {record.expires_on}
        </small>
      )}
      {record?.expires_on && expired && (
        <small className="lean-alert">
          {t('Expired')} {record.expires_on}
        </small>
      )}
      {record && record.target.level !== requirement.level && (
        <small>
          {t('Individual target')} {record.target.level}
        </small>
      )}
      {planned && (
        <small>
          <b aria-hidden="true">P</b> {t('· Training planned')} {planned}
        </small>
      )}
    </button>
  );
}

export function CoverageGrid({
  data,
  owner,
  ...actions
}: RecordActions & { data: SkillsMatrices; owner?: LeanOwner }) {
  const t = useUiText();
  const [search, find] = useState('');
  const [filter, show] = useState('all');
  const [skill, choose] = useState('');
  const saved = data.selected?.definition.display;
  const [display, format] = useState<LevelDisplay>(
    saved === 'quadrants' ? 'circles' : saved === 'percent' ? 'percent' : 'levels',
  );
  const grid = useMemo(() => {
    try {
      return matrixCoverage(data, t);
    } catch {
      return null;
    }
  }, [data, t]);
  if (!grid || !data.selected)
    return (
      <LeanProblem
        message={t('Coverage is incomplete. Refresh the matrix before making a staffing decision.')}
      />
    );
  const { skills, employees } = data.selected.definition;
  const columns = skills
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !skill || skill === item.skill_id);
  const rows = grid.rows.filter(
    ({ id, person, cells }) =>
      !!person &&
      [
        id,
        person.employee,
        person.station,
        person.shift,
        person.details?.clock_number,
        person.details?.department,
        ...(person.details?.tags ?? []),
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()) &&
      columns.some(
        ({ index }) =>
          filter === 'all' ||
          (filter === 'gaps' && !cells[index].qualified) ||
          (filter === 'planned' && !!cells[index].record && !!plannedOn(cells[index].record!)) ||
          (filter === 'expired' && cells[index].record?.gaps.includes('expired')) ||
          (filter === 'expires' && cells[index].soon),
      ),
  );
  return (
    <>
      <section className="lean-panel lean-stack tight" aria-label={t('Whole matrix coverage')}>
        <div className="lean-line">
          <strong>
            {grid.met} {t('of')} {grid.total} {t('expectations met')}
          </strong>
          <span>
            {grid.total - grid.met} {t('unmet ·')} {grid.missing} {t('need a target ·')}{' '}
            {grid.expiring} {t('expire within 30 days')}
          </span>
        </div>
        <progress aria-label={t('Expectations met')} value={grid.met} max={grid.total} />
        <p>
          {grid.planned} {t('planned ·')} {grid.overdue} {t('past plan ·')} {grid.expired}{' '}
          {t('expired ·')} {grid.shortage} {t('short of staffing minimums')}
        </p>
        {!!grid.unavailable && (
          <p className="lean-caution" role="status">
            {grid.unavailable}{' '}
            {t('unavailable. Edit the matrix to check people or skills that changed.')}
          </p>
        )}
        <p>
          {t(
            'Achieved / required for this team. Select a result to review the personal record. A higher individual target can still be open.',
          )}
        </p>
      </section>
      <div className="lean-toolbar">
        <label className="lean-grow">
          {t('Find a person, station or shift')}
          <input type="search" value={search} onChange={(e) => find(e.target.value)} />
        </label>
        <label>
          {t('Show levels as')}
          <select value={display} onChange={(e) => format(e.target.value as LevelDisplay)}>
            <option value="levels">{t('Numbers')}</option>
            <option value="circles">{t('Quarter circles')}</option>
            <option value="percent">{t('Percent of level 4')}</option>
          </select>
        </label>
        <label>
          {t('Skill')}
          <select value={skill} onChange={(e) => choose(e.target.value)}>
            <option value="">{t('All skills')}</option>
            {skills.map((item) => (
              <option key={item.skill_id} value={item.skill_id}>
                {item.skill} · {item.skill_id}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Show people')}
          <select value={filter} onChange={(e) => show(e.target.value)}>
            <option value="all">{t('Everyone')}</option>
            <option value="gaps">{t('With gaps')}</option>
            <option value="planned">{t('Training planned')}</option>
            <option value="expired">{t('Expired')}</option>
            <option value="expires">{t('Expiring within 30 days')}</option>
          </select>
        </label>
      </div>
      <small>
        {t('Showing')} {rows.length} {t('of')} {employees.length}{' '}
        {t('people. Totals include the whole matrix.')}
      </small>
      {!rows.length ? (
        <p className="lean-note">{t('No people match these filters.')}</p>
      ) : (
        <div
          className="lean-scroll sm-grid"
          tabIndex={0}
          role="region"
          aria-label={t('Scroll matrix results')}
        >
          <table className="lean-table skills-table" aria-label={t('Team level coverage')}>
            <thead>
              <tr>
                <th scope="col">
                  {t('Person')}
                  <small>{t('Station / shift')}</small>
                </th>
                {columns.map(({ item, index }) => (
                  <th key={item.skill_id} scope="col">
                    <ProcedureHeading
                      owner={owner}
                      label={item.skill}
                      id={data.choices.find((choice) => sameSkill(item, choice))?.procedure_id}
                      open={actions.openProcedure}
                    />
                    <small>
                      {item.skill_id} {t('· Level')} {item.level}
                    </small>
                    <small>
                      {grid.counts[index]} {t('of')} {employees.length} {t('qualified')}
                    </small>
                    <small>
                      {t('Minimum')} {item.minimum ?? employees.length} ·{' '}
                      {Math.max(0, (item.minimum ?? employees.length) - grid.counts[index])}{' '}
                      {t('short')}
                    </small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ id, person, cells }) => (
                <tr key={id}>
                  <th scope="row">
                    {person?.employee ?? t('Person unavailable')}
                    <small>{id}</small>
                    {person?.details && (
                      <small>
                        {[
                          person.details.clock_number && 'Clock ' + person.details.clock_number,
                          person.details.department,
                          ...(person.details.tags ?? []),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    )}
                    {person?.has_photo && person.version && owner && (
                      <Portrait
                        key={person.version}
                        owner={owner}
                        employee={id}
                        name={person.employee}
                        version={person.version}
                      />
                    )}
                    {person && (
                      <small>
                        {person.station} / {person.shift}
                      </small>
                    )}
                  </th>
                  {columns.map(({ item, index }) => (
                    <td key={item.skill_id}>
                      <Result
                        {...actions}
                        display={display}
                        cell={cells[index]}
                        who={(person?.employee ?? '') + ' ' + id}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
