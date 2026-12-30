import { useState } from 'react';
import { useUiText } from '../interfaceLanguage';
import type { SopReaderTags, SopSite } from '../generated/types.gen';

export function ReaderLimits({
  site,
  readers,
  change,
}: {
  site: SopSite;
  readers: ReadonlyMap<string, string>;
  change: (value: SopReaderTags[]) => void;
}) {
  const t = useUiText();
  const [selected, pick] = useState('');
  const limits = site.reader_tags ?? [];
  const people = site.members ?? [];
  if (!people.length || (!site.tags?.length && !limits.length)) return null;
  const sid = people.includes(selected) ? selected : (limits[0]?.sid ?? people[0]);
  const current = limits.find((x) => x.sid === sid);
  const tags = site.tags ?? [];
  const stale = current?.tags.filter((tag) => !tags.includes(tag)) ?? [];
  const update = (next?: string[]) => {
    const rest = limits.filter((x) => x.sid !== sid);
    change(next ? [...rest, { sid, tags: next }] : rest);
  };
  return (
    <details className="rule-info">
      <summary>
        {t('Reader limits')} · {limits.length}
      </summary>
      <p>{t('Select a reader to limit which instructions they see at this site.')}</p>
      <label>
        {t('Site readers')}
        <select aria-label={t('Reader limits')} value={sid} onChange={(e) => pick(e.target.value)}>
          {people.map((id) => (
            <option key={id} value={id}>
              {readers.get(id) ?? id}
              {limits.some((row) => row.sid === id) ? ' · ' + t('Tagged instructions only') : ''}
            </option>
          ))}
        </select>
      </label>
      <p>
        {current
          ? t('Choose at least one tag. Other access rules still apply.')
          : t('All permitted tags')}
      </p>
      <div className="lean-actions">
        {[...tags, ...stale].map((tag) => (
          <label key={tag} className={stale.includes(tag) ? 'text-warning' : ''}>
            <input
              type="checkbox"
              checked={current?.tags.includes(tag) ?? false}
              onChange={(event) => {
                const before = current?.tags ?? [];
                update(
                  event.target.checked ? [...before, tag] : before.filter((value) => value !== tag),
                );
              }}
            />
            <bdi>{tag}</bdi>
          </label>
        ))}
      </div>
      {current && (
        <button type="button" onClick={() => update()}>
          {t('Clear tag limit')}
        </button>
      )}
    </details>
  );
}
