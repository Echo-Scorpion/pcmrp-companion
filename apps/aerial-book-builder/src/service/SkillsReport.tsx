import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import type { SkillCoverage } from './generated/types.gen';
import { LeanLoading, LeanPager } from './LeanShared';
import { useLeanData } from './leanHooks';
import { leanCode, leanDateTime } from './leanValues';
import ExcelExport from './ExcelExport';
import { HistoryActor } from './HistoryActor';
import { training, type SkillsFilter, type SkillsReport } from './skillsClient';
import { skillReasons } from './skillCoverage';
import { addDays, expiring, taskStatus, overdueTarget, plannedOn, teams } from './skillsTools';
import { skillsWorkbook } from './skillsWorkbook';
import { SkillsTeams } from './SkillsTeams';
import { RecordCertificate } from './skillsEvidence/FileControls';
import type { TrainingProps } from './SkillsTraining';

type ReportProps = TrainingProps & {
  openTarget: (row: SkillCoverage) => void;
  initial?: SkillsFilter;
  courseRecordsAt?: number;
};
const pageSize = 50;

function Coverage({
  data,
  owner,
  go,
  openTarget,
  initial,
  courseRecordsAt,
  saved,
  team,
}: ReportProps & { data: SkillsReport; saved: (message: string) => void; team: boolean }) {
  const t = useUiText();
  const [mode, choose] = useState(
    team
      ? 'team'
      : courseRecordsAt !== undefined
        ? 'courses'
        : initial?.employee_id
          ? 'history'
          : 'gaps',
  );
  const [offset, page] = useState(
    !team && courseRecordsAt !== undefined && courseRecordsAt < data.assignments.length
      ? courseRecordsAt
      : 0,
  );
  const { targets, today, assignments, history } = data;
  const active = targets.filter((r) => !r.target.archived);
  const lists: Record<string, SkillCoverage[]> = {
    gaps: active.filter((r) => r.gaps.length),
    planned: active.filter(plannedOn),
    due: active.filter((r) => overdueTarget(r, today)),
    expiring: active.filter((r) => expiring(r, today)),
    expired: active.filter((r) => r.gaps.includes('expired')),
    recheck: active.filter((r) => r.gaps.includes('reverify')),
    active,
    archived: targets.filter((r) => r.target.archived),
  };
  const rows = lists[mode] ?? [];
  const groups = teams(active, today, data.goals);
  const shortage = groups.filter((g) => g.shortage).length;
  const count =
    mode === 'history'
      ? history.length
      : mode === 'courses'
        ? assignments.length
        : mode === 'team'
          ? groups.length
          : rows.length;
  function navigate(next: string) {
    choose(next);
    page(0);
  }
  function slice<T>(items: T[]) {
    return items.slice(offset, offset + pageSize);
  }
  return (
    <>
      <div className="lean-line">
        <div className="skills-progress">
          <strong>
            {active.length - lists.gaps.length} {t('of')} {active.length} {t('active targets met')}
          </strong>
          <progress
            aria-label={t('Targets met')}
            value={active.length - lists.gaps.length}
            max={active.length || 1}
          />
        </div>
        <small>
          {t('As of')} {today} {t('· Training does not release anyone to work.')}
        </small>
      </div>
      <div className="lean-actions" aria-label={t('Coverage results')} role="group">
        {Object.entries({
          gaps: 'Gaps',
          planned: 'Planned',
          due: 'Overdue',
          expiring: 'Expires in 30 days',
          expired: 'Expired',
          recheck: 'Check new revision',
          active: 'Active',
          archived: 'Archived',
        } as const).map(([key, label]) => (
          <button type="button" key={key} aria-pressed={mode === key} onClick={() => navigate(key)}>
            {t(label)} · {lists[key].length}
          </button>
        ))}
        <button type="button" aria-pressed={mode === 'team'} onClick={() => navigate('team')}>
          {t('By station & shift')}
          {shortage ? ' · ' + shortage + ' ' + t('short') : ''}
        </button>
        <button type="button" aria-pressed={mode === 'history'} onClick={() => navigate('history')}>
          {t('Matrix history ·')} {history.length}
        </button>
        <button type="button" aria-pressed={mode === 'courses'} onClick={() => navigate('courses')}>
          {t('Course records ·')} {assignments.length}
        </button>
      </div>
      {mode === 'expiring' && (
        <p>
          {t('Renew before the date shown. Includes expiries today through')} {addDays(today, 30)}.
        </p>
      )}
      {!count ? (
        <p className="lean-panel">
          {mode === 'gaps' && active.length
            ? t('All selected active targets are met. Check upcoming expiries.')
            : t('No records match this view. Try Active or clear a filter.')}
        </p>
      ) : (
        <div className="lean-scroll">
          {mode === 'team' ? (
            <SkillsTeams
              rows={slice(groups)}
              owner={owner}
              go={go}
              saved={saved}
              whole={!initial?.employee_id && !initial?.procedure_id}
            />
          ) : mode === 'history' ? (
            <table className="lean-table skills-list" aria-label={t('Matrix changes')}>
              <thead>
                <tr>
                  <th>{t('When')}</th>
                  <th>{t('Employee')}</th>
                  <th>{t('Skill')}</th>
                  <th>{t('Target / result')}</th>
                  <th>{t('Evidence')}</th>
                  <th>{t('Recorded by')}</th>
                </tr>
              </thead>
              <tbody>
                {slice(history).map(({ target, assessment: a, ...r }) => (
                  <tr key={[target.employee_id, target.skill_id, r.version].join('/')}>
                    <td>{leanDateTime(r.recorded_at)}</td>
                    <th scope="row">
                      {target.employee}
                      <small>{target.employee_id}</small>
                    </th>
                    <td>
                      {target.skill}
                      <small>
                        {target.skill_id} {target.procedure_id}{' '}
                        {target.manual && (
                          <>
                            {target.manual.code} · {t('Rev')} {target.manual.revision}
                          </>
                        )}
                        {a?.procedure_revision && '· ' + t('Rev') + ' ' + a.procedure_revision}
                      </small>
                    </td>
                    <td>
                      {target.level} / {a?.level ?? '—'}
                      <small>{a?.expires_on && t('Expires') + ' ' + a.expires_on}</small>
                    </td>
                    <td className="skills-evidence">
                      {a?.evidence ?? (target.archived ? t('Archived') : t('Target set'))}
                      {target.planned_on && (
                        <small>
                          {t('Individual training planned ·')} {target.planned_on}
                        </small>
                      )}
                      {a?.trainer && (
                        <small>
                          {t('Trainer ·')} {a.trainer}
                        </small>
                      )}
                      {r.has_signatures && <small>{t('Trainer and operator signed')}</small>}
                      {a && (
                        <RecordCertificate
                          compact
                          owner={owner}
                          file={a.certificate}
                          addendum={r.certificate_addendum}
                          link={{
                            employee_id: target.employee_id,
                            skill_id: target.skill_id,
                            version: r.version,
                          }}
                        />
                      )}
                    </td>
                    <td>
                      <HistoryActor id={r.recorded_by} name={r.recorded_by_name} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : mode === 'courses' ? (
            <table className="lean-table skills-list" aria-label={t('Course records')}>
              <thead>
                <tr>
                  <th>{t('Employee')}</th>
                  <th>{t('Course')}</th>
                  <th>{t('Status')}</th>
                  <th>{t('Due date')}</th>
                  <th>{t('Record')}</th>
                </tr>
              </thead>
              <tbody>
                {slice(assignments).map((a) => (
                  <tr key={a.code}>
                    <th scope="row">
                      {a.employee}
                      <small>{a.employee_id}</small>
                    </th>
                    <td>
                      {a.title}
                      <small>
                        {t('Revision')} {a.revision}
                      </small>
                    </td>
                    <td>
                      {taskStatus(a, today, t)} · {a.done}/{a.total}
                    </td>
                    <td>{a.due_on ?? '—'}</td>
                    <td>
                      <button
                        type="button"
                        onClick={() =>
                          go({
                            view: 'lesson',
                            review: true,
                            code: a.code,
                            returnTo: { view: 'report', filter: initial, courseRecordsAt: offset },
                          })
                        }
                      >
                        {t('View evidence')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="lean-table skills-list" aria-label={t('Skills follow-up')}>
              <thead>
                <tr>
                  <th>{t('Employee')}</th>
                  <th>{t('Skill')}</th>
                  <th>{t('Level / target')}</th>
                  <th>{t('Deadline')}</th>
                  <th>{t('Expires')}</th>
                  <th>{t('Next step')}</th>
                </tr>
              </thead>
              <tbody>
                {slice(rows).map((row) => {
                  const target = row.target;
                  const related = assignments.find(
                    (a) =>
                      a.employee_id === target.employee_id &&
                      !a.cancelled &&
                      a.skill_ids.includes(target.skill_id),
                  );
                  return (
                    <tr key={target.employee_id + '/' + target.skill_id}>
                      <th scope="row">
                        {target.employee}
                        <small>
                          {target.employee_id} · {target.station} / {target.shift}
                        </small>
                      </th>
                      <td>
                        {target.skill}
                        <small>
                          {target.skill_id} {target.procedure_id}
                          {target.manual && (
                            <>
                              {' '}
                              · {target.manual.code} · {t('Rev')} {target.manual.revision}
                            </>
                          )}
                          {row.current_revision && ' ' + t('· Rev') + ' ' + row.current_revision}
                        </small>
                      </td>
                      <td>
                        {row.level ?? '—'} / {target.level}
                        <small>{skillReasons(row, t).join(' · ')}</small>
                      </td>
                      <td className={overdueTarget(row, today) ? 'lean-alert' : ''}>
                        {target.due_on ?? '—'}
                        {plannedOn(row) && (
                          <small>
                            {t('Planned ·')} {plannedOn(row)}
                          </small>
                        )}
                      </td>
                      <td
                        className={
                          expiring(row, today) || row.gaps.includes('expired') ? 'lean-alert' : ''
                        }
                      >
                        {row.expires_on ?? '—'}
                      </td>
                      <td>
                        <div className="lean-actions">
                          <button type="button" onClick={() => openTarget(row)}>
                            {target.archived ? t('History') : t('Assess')}
                          </button>
                          {!target.archived &&
                            (related && related.done < related.total ? (
                              <button
                                type="button"
                                onClick={() =>
                                  go({
                                    view: 'lesson',
                                    review: true,
                                    code: related.code,
                                    returnTo: { view: 'report', filter: initial },
                                  })
                                }
                              >
                                {t('Check course')}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  go({
                                    view: 'assign',
                                    course: related?.course_id,
                                    skill: target.skill_id,
                                    employee: target.employee_id,
                                  })
                                }
                              >
                                {related ? t('Renew') : t('Assign')}
                              </button>
                            ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
      <LeanPager
        offset={offset}
        next={offset + pageSize < count ? offset + pageSize : null}
        size={pageSize}
        onPage={page}
      />
    </>
  );
}

export function SkillsReportView(props: ReportProps) {
  const t = useUiText();
  const { owner, initial } = props;
  const [filters, edit] = useState<SkillsFilter>(initial ?? {});
  const [notice, tell] = useState('');
  const [query, apply] = useState<SkillsFilter>(initial ?? {});
  const view = useLeanData(owner, training.report, query);
  const changed = JSON.stringify(query) !== JSON.stringify(filters);
  return (
    <>
      <form
        className="lean-toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          tell('');
          if (changed) apply(filters);
          else view.reload();
        }}
      >
        {(
          [
            ['employee_id', 'Employee ID'],
            ['skill_id', 'Skill ID'],
            ['procedure_id', 'Procedure ID'],
            ['station', 'Station'],
            ['shift', 'Shift'],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {t(label)}
            <input
              type="search"
              maxLength={key.endsWith('_id') ? 31 : 96}
              value={filters[key] ?? ''}
              placeholder={t('All')}
              onChange={(e) =>
                edit({
                  ...filters,
                  [key]:
                    (key.endsWith('_id') ? leanCode(e.target.value) : e.target.value) || undefined,
                })
              }
            />
          </label>
        ))}
        <button type="submit" className="lean-primary">
          {changed ? t('Apply filters') : t('Refresh')}
        </button>
        <button
          type="button"
          onClick={() => {
            tell('');
            edit({});
            apply({});
          }}
        >
          {t('Clear')}
        </button>
      </form>
      <div className="lean-line">
        <small>
          {changed
            ? t('Apply filters before exporting.')
            : t(
                'Export includes all matching targets, coverage, courses and history across the views below.',
              )}
        </small>
        <ExcelExport
          disabled={!view.data || changed}
          source={view.data}
          workbook={async (signal) =>
            skillsWorkbook(await training.report(owner, query, signal), query)
          }
          title={t('Export matching training records and history')}
        />
      </div>
      {!view.data ? (
        <LeanLoading {...view} />
      ) : (
        <>
          {notice && (
            <p role="status" className="lean-confirm">
              {notice}
            </p>
          )}
          <Coverage
            {...props}
            initial={query}
            courseRecordsAt={
              JSON.stringify(query) === JSON.stringify(initial ?? {})
                ? props.courseRecordsAt
                : undefined
            }
            key={JSON.stringify(query)}
            data={view.data}
            team={!!notice}
            saved={(message) => {
              tell(message);
              view.reload();
            }}
          />
        </>
      )}
    </>
  );
}
