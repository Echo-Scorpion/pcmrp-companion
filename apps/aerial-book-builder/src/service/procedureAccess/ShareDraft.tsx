import { useUiText } from '../interfaceLanguage';
import type { Handover } from './handoff';

export default function ShareDraft({
  value,
  change,
  names,
  reviewers,
}: {
  value: Handover;
  change: (value: Handover) => void;
  names: ReadonlyMap<string, string>;
  reviewers: string[];
}) {
  const t = useUiText();
  const ids = value.contributors;
  function setIds(contributors: string[]) {
    change({ ...value, contributors, note: contributors.length ? value.note : '' });
  }
  const people = Array.from(names);
  return (
    <>
      {reviewers.length === 2 && (
        <div className="lean-stack tight">
          <label className="lean-check">
            <input
              type="checkbox"
              checked={value.ordered}
              onChange={(e) => change({ ...value, ordered: e.target.checked })}
            />{' '}
            {t('Review in order')}
          </label>
          {value.ordered && (
            <small>
              {names.get(reviewers[0]) || t('Reviewer 1')} {t('signs first. Then')}{' '}
              {names.get(reviewers[1]) || t('Reviewer 2')} {t('can approve or return this draft.')}
            </small>
          )}
        </div>
      )}
      <div className="lean-stack tight">
        <label className="lean-check">
          <input
            type="checkbox"
            checked={!!ids.length}
            onChange={(e) => setIds(e.target.checked ? [''] : [])}
          />{' '}
          {t('Share a draft')}
        </label>
        {!!ids.length && (
          <>
            <p>
              {t('Choose who can help. After you save, they’ll find the draft in')}{' '}
              <b>{t('Shared with me')}</b>.
            </p>
            {ids.map((sid, i) => (
              <div key={i} className="lean-actions" style={{ alignItems: 'end' }}>
                <label style={{ minWidth: 0, flex: '0 1 28rem', maxWidth: '100%' }}>
                  {t('Colleague')} {i + 1}
                  <select
                    required
                    value={sid}
                    onChange={(e) => setIds(ids.map((v, n) => (n === i ? e.target.value : v)))}
                  >
                    <option value="">{t('Choose a supervisor')}</option>
                    {sid && !names.has(sid) && (
                      <option disabled value={sid}>
                        {t('Unavailable · choose another person')}
                      </option>
                    )}
                    {people
                      .filter(([key]) => key === sid || !ids.includes(key))
                      .map(([key, name]) => (
                        <option key={key} value={key}>
                          {name}
                        </option>
                      ))}
                  </select>
                </label>
                <button
                  type="button"
                  aria-label={t('Remove colleague') + ' ' + (i + 1)}
                  onClick={() => setIds(ids.filter((_, n) => n !== i))}
                >
                  {t('Remove')}
                </button>
              </div>
            ))}
            {!names.size && (
              <small>{t('Ask an administrator to check Procedures supervisor access.')}</small>
            )}
            {ids.length < Math.min(names.size, 8) && ids.every(Boolean) && (
              <div className="lean-actions">
                <button type="button" onClick={() => setIds([...ids, ''])}>
                  {t('Add another colleague')}
                </button>
              </div>
            )}
            <label>
              {t('Handover note (optional)')}
              <textarea
                value={value.note}
                rows={2}
                maxLength={1200}
                placeholder={t('Check the warning in step 2 against the new photo.')}
                onChange={(e) => change({ ...value, note: e.target.value })}
              />
            </label>
            <small>
              {t(
                'All Procedures supervisors can read this note. Put any directions for operators in the steps.',
              )}
            </small>
          </>
        )}
      </div>
    </>
  );
}
