import { useUiText } from './interfaceLanguage';
import type { SkillCoverage, TrainingEvent } from './generated/types.gen';
import { HistoryActor } from './HistoryActor';
import { LeanImage } from './LeanShared';
import { leanDateTime } from './leanValues';
import { matrixRows, skillLevels, skillReasons } from './skillCoverage';
import { expiring, plannedOn, overdueTarget } from './skillsTools';

import { RecordCertificate } from './skillsEvidence/FileControls';
import { Witnesses } from './skillsEvidence/Witnesses';
import type { LeanOwner } from './leanClient';
import { ProcedureHeading, type OpenProcedure } from './skillsMatrices/ProcedureHeading';
import { commonProcedure } from './skillsMatrices/procedureChoices';

export type LevelDisplay = 'levels' | 'circles' | 'percent';

export function LevelMark({ value, display }: { value: number | null; display: LevelDisplay }) {
  if (value === null) return <>—</>;
  if (display === 'percent') return <>{value * 25}%</>;
  if (display === 'circles')
    return (
      <span className="skills-mark">
        <span
          aria-hidden
          className="skills-wheel"
          style={{ background: 'conic-gradient(currentColor ' + value * 90 + 'deg,transparent 0)' }}
        />
        {value}
      </span>
    );
  return <>{value}</>;
}

export function SkillGrid({
  rows,
  all = rows,
  owner,
  openProcedure,
  open,
  today,
  display = 'levels',
}: {
  today?: string;
  display?: LevelDisplay;
  rows: SkillCoverage[];
  all?: SkillCoverage[];
  owner?: LeanOwner;
  openProcedure?: OpenProcedure;
  open: (row: SkillCoverage) => void;
}) {
  const t = useUiText();
  const { skills, employees } = matrixRows(rows);
  return (
    <div className="lean-scroll">
      <table className="lean-table skills-table" aria-label={t('Skills by employee and station')}>
        <thead>
          <tr>
            <th scope="col">{t('Employee · Station / Shift')}</th>
            {skills.map(([id, name]) => (
              <th scope="col" key={id}>
                <ProcedureHeading
                  owner={owner}
                  label={name ?? t('Check skill name')}
                  id={
                    name
                      ? commonProcedure(all.filter((item) => item.target.skill_id === id))
                      : undefined
                  }
                  open={openProcedure}
                />
                <small>{id}</small>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {employees.map(({ key, target, entries }) => (
            <tr key={key}>
              <th scope="row">
                {target.employee}
                <small>
                  {target.employee_id} · {target.station} / {target.shift}
                </small>
              </th>
              {skills.map(([id, name]) => {
                const row = entries.get(id);
                return (
                  <td key={id}>
                    {row ? (
                      <button type="button" className="skills-cell" onClick={() => open(row)}>
                        {name === null && <span>{row.target.skill}</span>}
                        <strong>
                          <LevelMark display={display} value={row.level} /> /{' '}
                          <LevelMark display={display} value={row.target.level} />
                        </strong>
                        <span
                          className={
                            row.gaps.includes('expired')
                              ? 'skills-expired'
                              : row.gaps.length
                                ? 'lean-alert'
                                : 'lean-good'
                          }
                        >
                          {skillReasons(row, t).join(' · ')}
                        </span>
                        {plannedOn(row) && (
                          <small>
                            <b aria-hidden="true">P</b> {t('· Planned ·')} {plannedOn(row)}
                          </small>
                        )}
                        {today && overdueTarget(row, today) && (
                          <small className="lean-alert">
                            {t('Overdue')} · {row.target.due_on}
                          </small>
                        )}
                        {row.expires_on &&
                          (today && expiring(row, today) ? (
                            <small className="lean-alert">
                              {t('Renew by')} {row.expires_on}
                            </small>
                          ) : (
                            <small>
                              {t('Expires')} {row.expires_on}
                            </small>
                          ))}
                      </button>
                    ) : (
                      <span aria-label={t('No target in these results')} className="lean-muted">
                        —
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TrainingEvidence({
  events,
  owner,
}: {
  events: TrainingEvent[];
  owner?: LeanOwner;
}) {
  const t = useUiText();
  return (
    <div className="lean-stack">
      {events.map(
        ({
          version,
          recorded_at,
          recorded_by,
          recorded_by_name,
          target,
          assessment,
          certificate_addendum,
        }) => (
          <section
            key={[target.employee_id, target.skill_id, version].join('/')}
            className="lean-panel lean-stack tight"
          >
            <div className="lean-line">
              <h4>
                {assessment
                  ? t('Assessment') + ' · ' + t(assessment.kind)
                  : target.archived
                    ? t('Target archived')
                    : t('Target set')}{' '}
                · V{version}
              </h4>
              <small>{leanDateTime(recorded_at)}</small>
            </div>
            <p>
              {target.employee} · {target.skill} · {target.station} / {target.shift} · {t('Target')}{' '}
              {target.level} {t(skillLevels[target.level])}
              {target.planned_on && ' ' + t('· Training planned') + ' ' + target.planned_on}
            </p>
            {target.manual && (
              <p>
                {target.manual.code} · {target.manual.revision}
              </p>
            )}
            {target.procedure_id && (
              <p>
                {target.procedure_id}
                {assessment?.procedure_revision
                  ? ' ' + t('· Revision') + ' ' + assessment.procedure_revision
                  : ''}
              </p>
            )}
            {assessment ? (
              <div className="lean-stack tight">
                <b>
                  {assessment.level} · {t(skillLevels[assessment.level])} · {assessment.assessed_on}
                  {assessment.expires_on ? ' ' + t('· Expires') + ' ' + assessment.expires_on : ''}
                </b>
                <p className="skills-evidence">{assessment.evidence}</p>
                {owner?.supervise && (
                  <RecordCertificate
                    owner={owner}
                    file={assessment.certificate}
                    addendum={certificate_addendum}
                    link={{ employee_id: target.employee_id, skill_id: target.skill_id, version }}
                  />
                )}
                {owner?.supervise && owner.valid() && assessment.signatures && (
                  <Witnesses pair={assessment.signatures} />
                )}
                {assessment.original && (
                  <details>
                    <summary>
                      {t('Original image')} · {assessment.original.alt}
                    </summary>
                    <LeanImage photo={assessment.original} />
                  </details>
                )}
                {assessment.trainer && (
                  <span>
                    {t('Trainer')} · {assessment.trainer}
                  </span>
                )}
                <small>
                  {t('Assessed by')} <HistoryActor id={recorded_by} name={recorded_by_name} />
                </small>
              </div>
            ) : (
              <small>
                {t('Set by')} <HistoryActor id={recorded_by} name={recorded_by_name} />
                {target.due_on ? ' ' + t('· Due') + ' ' + target.due_on : ''}
              </small>
            )}
          </section>
        ),
      )}
    </div>
  );
}
