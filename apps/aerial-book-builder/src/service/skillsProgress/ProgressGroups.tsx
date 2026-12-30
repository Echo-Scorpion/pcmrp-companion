import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useUiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import type { SkillsAssignment } from '../skillsClient';
import { assignmentGroups, type GroupBy, type QueueView } from './grouping';

type Controls = {
  layout: QueueView;
  change: (view: QueueView) => void;
};

export function ProgressLayout({ layout, change }: Controls) {
  const t = useUiText();
  if (layout.by !== 'list' && layout.id)
    return (
      <div className="lean-actions">
        <button type="button" onClick={() => change({ by: layout.by })}>
          <ArrowLeft size={16} aria-hidden />
          {layout.by === 'person' ? t('Back to people') : t('Back to courses')}
        </button>
        <strong>
          {t('Showing')} <bdi>{layout.id}</bdi>
        </strong>
      </div>
    );
  return (
    <div className="lean-actions" role="group" aria-label={t('View assignments by')}>
      {(
        [
          ['list', 'Assignment list'],
          ['person', 'By person'],
          ['course', 'By course'],
        ] as const
      ).map(([by, label]) => (
        <button
          type="button"
          key={by}
          aria-pressed={layout.by === by}
          onClick={() => change({ by })}
        >
          {t(label)}
        </button>
      ))}
    </div>
  );
}

export function ProgressGroups({
  rows,
  by,
  history,
  change,
}: {
  rows: SkillsAssignment[];
  by: GroupBy;
  history: boolean;
  change: Controls['change'];
}) {
  const t = useUiText();
  const groups = assignmentGroups(rows, by);
  return (
    <>
      {!history && (
        <small>{t('Each lesson counts once. Totals include all matching revisions.')}</small>
      )}
      <div className="lean-scroll">
        <table
          className="lean-table skills-list"
          aria-label={by === 'person' ? t('Progress by person') : t('Progress by course')}
        >
          <thead>
            <tr>
              <th scope="col">{by === 'person' ? t('Employee') : t('Course')}</th>
              {history ? (
                <th scope="col">{t('Archived or cancelled')}</th>
              ) : (
                <>
                  <th scope="col">{t('Finished assignments')}</th>
                  <th scope="col">{t('Finished lessons')}</th>
                  <th scope="col">{t('Lessons to do')}</th>
                  <th scope="col">{t('Lessons awaiting a trainer')}</th>
                  <th scope="col">{t('Lessons needing coaching')}</th>
                </>
              )}
              <th scope="col">{t('Action')}</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <tr key={group.id}>
                <th scope="row">
                  <bdi>{group.name}</bdi>
                  <small>{group.id}</small>
                </th>
                {history ? (
                  <td>{group.history}</td>
                ) : (
                  <>
                    <td>
                      {group.completed} / {group.assignments}
                    </td>
                    <td>
                      <strong className={group.done === group.total ? 'lean-good' : ''}>
                        {group.done} / {group.total}
                      </strong>
                      <progress
                        aria-label={formatUi(t('{title} progress'), { title: group.name })}
                        value={group.done}
                        max={group.total || 1}
                      />
                    </td>
                    <td>{group.open}</td>
                    <td>{group.waiting}</td>
                    <td>{group.locked}</td>
                  </>
                )}
                <td>
                  <button
                    type="button"
                    aria-label={formatUi(t('Open assignments for {name}'), {
                      name: group.name + ' · ' + group.id,
                    })}
                    onClick={() => change({ by, id: group.id })}
                  >
                    {t('Open')} <ArrowRight size={16} aria-hidden />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
