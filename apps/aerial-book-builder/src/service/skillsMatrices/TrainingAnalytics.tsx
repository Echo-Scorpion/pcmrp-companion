import { useUiText } from '../interfaceLanguage';
import { LeanProblem, LeanLoading } from '../LeanShared';
import ExcelExport from '../ExcelExport';
import { training } from '../skillsClient';
import { useLeanData } from '../leanHooks';
import { leanDateTime } from '../leanValues';
import type { TrainingProps } from '../SkillsTraining';
import { analyticsRows, analyticsWorkbook } from './analytics';

export function TrainingAnalytics({ owner, go, close }: TrainingProps & { close: () => void }) {
  const t = useUiText();
  const view = useLeanData(owner, training.matrices, { analytics: true }, owner.supervise);
  if (!owner.supervise) return null;
  const data = view.data;
  let rows;
  if (data) {
    try {
      rows = analyticsRows(data, t);
    } catch {
      rows = undefined;
    }
  }
  return (
    <>
      <div className="lean-line">
        <h3>{t('Training analytics')}</h3>
        <div className="lean-actions">
          <button type="button" onClick={close}>
            {t('Back to matrices')}
          </button>
          <button type="button" onClick={view.reload}>
            {t('Refresh totals')}
          </button>
        </div>
      </div>
      <p>
        {t(
          'All Skills records in this service, including skills outside a named matrix. People in multiple matrices count once. Matrix filters do not apply here.',
        )}
      </p>
      {!data ? (
        <LeanLoading {...view} />
      ) : !rows ? (
        <LeanProblem
          message={t('The totals are incomplete. Refresh totals before reviewing activity.')}
        />
      ) : (
        <>
          <div className="lean-line">
            <p>
              {t('Checked')} {leanDateTime(data.checked_at)} {t('· Service day')} {data.today}
            </p>
            <ExcelExport
              source={data}
              title={t('Export training activity and dates')}
              workbook={async (signal) => {
                const result = await training.matrices(owner, { analytics: true }, signal);
                signal.throwIfAborted();
                if (!owner.valid() || !owner.supervise || result.today !== data.today)
                  throw new Error(t('Refresh training analytics before exporting.'));
                return analyticsWorkbook(result);
              }}
            />
          </div>
          <div className="lean-scroll">
            <table className="lean-table" aria-label={t('Training activity')}>
              <thead>
                <tr>
                  <th>{t('Measure')}</th>
                  <th>{t('Count')}</th>
                  <th>{t('What it includes')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([label, count, detail]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td>
                      <strong>{count}</strong>
                    </td>
                    <td>{detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {t(
              'Open Coverage & history to find planned checks, renewals and individual results. Open Assignments to review courses waiting for a trainer.',
            )}
          </p>
          <div className="lean-actions">
            <button type="button" onClick={() => go({ view: 'report' })}>
              {t('Review coverage and history')}
            </button>
            <button type="button" onClick={() => go({ view: 'queue' })}>
              {t('Review assignments')}
            </button>
          </div>
        </>
      )}
    </>
  );
}
