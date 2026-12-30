import { useUiText } from '../interfaceLanguage';
import type { SkillsPlan, SkillsPreview } from '../skillsClient';

export function DateChanges({
  preview,
  plan,
  approved,
  approve,
}: {
  preview: SkillsPreview;
  plan: SkillsPlan;
  approved?: SkillsPreview;
  approve: (value?: SkillsPreview) => void;
}) {
  const t = useUiText();
  const changed = preview.targets.filter((row) => row.previous_planned_on);
  if (!changed.length) return null;
  return (
    <div className="lean-caution lean-stack tight">
      <strong>
        {t('Check')}{' '}
        {changed.length === 1
          ? t('one individual training date')
          : changed.length + ' ' + t('individual training dates')}
      </strong>
      <p>
        {t(
          'These practical sessions will leave the schedule. Past bookings stay in each training history. Check any separate calendar before continuing.',
        )}
      </p>
      <div className="lean-scroll skills-preview-targets">
        <table className="lean-table" aria-label={t('Individual dates to replace')}>
          <thead>
            <tr>
              <th>{t('Employee')}</th>
              <th>{t('Skill')}</th>
              <th>{t('Individual date')}</th>
              <th>{t('New course date')}</th>
            </tr>
          </thead>
          <tbody>
            {changed.map(({ target, previous_planned_on }) => (
              <tr key={target.employee_id + '/' + target.skill_id}>
                <th scope="row">
                  {target.employee} · {target.employee_id}
                </th>
                <td>
                  {target.skill} · {target.skill_id}
                </td>
                <td>{previous_planned_on}</td>
                <td>{plan.planned_on || t('No session date')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label className="lean-check">
        <input
          type="checkbox"
          checked={approved === preview}
          onChange={(event) => approve(event.target.checked ? preview : undefined)}
        />
        {plan.planned_on
          ? t('Replace the listed dates with the course date.')
          : t('Clear the listed dates without booking a new session.')}
      </label>
    </div>
  );
}
