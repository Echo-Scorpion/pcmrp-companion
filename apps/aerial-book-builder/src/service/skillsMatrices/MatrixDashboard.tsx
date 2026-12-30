import { useUiText } from '../interfaceLanguage';
import type { SkillsMatrices } from '../generated/types.gen';
import { leanDateTime } from '../leanValues';
import { LeanProblem } from '../LeanShared';
import { matrixDashboard } from './matrixReport';

export function MatrixDashboard({
  data,
  open,
}: {
  data: SkillsMatrices;
  open: (id: string) => void;
}) {
  const t = useUiText();
  let rows;
  try {
    rows = matrixDashboard(data);
  } catch {
    return (
      <LeanProblem
        message={t('Coverage is incomplete. Refresh the list or narrow the matrix search.')}
      />
    );
  }
  return (
    <section className="lean-stack tight">
      <p>
        {t('Checked')} {leanDateTime(data.checked_at)}
        {t(
          '. Each row counts its own people and skills. The same employee can appear in several matrices.',
        )}
      </p>
      <div className="lean-scroll">
        <table className="lean-table sm-library" aria-label={t('Training dashboard by matrix')}>
          <thead>
            <tr>
              <th>{t('Matrix')}</th>
              <th>{t('Expectations met')}</th>
              <th>{t('Staffing gaps')}</th>
              <th>{t('Planned')}</th>
              <th>{t('Past plan')}</th>
              <th>{t('Expires in 30 days')}</th>
              <th>{t('Expired')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ summary, grid }) => (
              <tr key={summary.matrix_id}>
                <th scope="row">
                  <button
                    type="button"
                    className="lean-link"
                    onClick={() => open(summary.matrix_id)}
                  >
                    {summary.name}
                  </button>
                  <small>{summary.supervisor_name ?? t('Supervisor unavailable')}</small>
                  {summary.second_supervisor_active != null && (
                    <small>
                      {summary.second_supervisor_name ?? t('Supervisor unavailable')}
                      {!summary.second_supervisor_active && ' · ' + t('Reassignment needed')}
                    </small>
                  )}
                </th>
                <td>
                  {grid.met} {t('of')} {grid.total}
                  <progress
                    value={grid.met}
                    max={grid.total}
                    aria-label={summary.name + ' · ' + t('expectations met')}
                  />
                  {!!grid.unavailable && (
                    <small className="lean-alert">
                      {grid.unavailable} {t('unavailable')}
                    </small>
                  )}
                </td>
                <td className={grid.shortage ? 'lean-alert' : ''}>{grid.shortage}</td>
                <td>{grid.planned}</td>
                <td>{grid.overdue}</td>
                <td>{grid.expiring}</td>
                <td className={grid.expired ? 'lean-alert' : ''}>{grid.expired}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>
        {t(
          'Staffing gaps add up how many more qualified people each skill needs. Open a matrix to review the specific records.',
        )}
      </small>
    </section>
  );
}
