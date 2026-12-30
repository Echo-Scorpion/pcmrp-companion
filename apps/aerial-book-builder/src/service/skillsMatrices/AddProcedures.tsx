import { useMemo, useState } from 'react';
import type { SkillsMatrices, SkillsMatrixRequirement } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { LeanLoading } from '../LeanShared';
import type { LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { readCatalog } from '../procedureLibrary/libraryClient';
import { approvedChoices, filterChoices, selectedRequirements } from './procedureChoices';

type Props = {
  owner: LeanOwner;
  choices: SkillsMatrices['choices'];
  selected: SkillsMatrixRequirement[];
  finish: (items: SkillsMatrixRequirement[]) => void;
};

export function AddProcedures({ owner, choices, selected, finish }: Props) {
  const t = useUiText();
  const view = useLeanData(
    owner,
    readCatalog,
    { search: '', complete: true },
    owner.supervise && owner.procedures,
  );
  const [tag, filter] = useState('');
  const [text, search] = useState('');
  const [count, show] = useState(50);
  const [keys, select] = useState<string[]>([]);
  const rows = useMemo(
    () => approvedChoices(view.data?.rows ?? [], choices, selected),
    [view.data, choices, selected],
  );
  const tags = useMemo(() => {
    const names = new Map<string, string>();
    for (const { row } of rows)
      for (const label of row.tags ?? []) names.set(label.toLowerCase(), label);
    return Array.from(names.values()).sort((a, b) => a.localeCompare(b));
  }, [rows]);
  const matches = filterChoices(rows, tag, text);
  const available = 30 - selected.length;
  const additions = selectedRequirements(rows, keys);
  const more = matches
    .filter(({ row, requirement }) => requirement && !keys.includes(row.procedure_id))
    .map(({ row }) => row.procedure_id);
  const over = more.length + additions.length > available;
  const remove = (id: string) => select(keys.filter((key) => key !== id));
  if (!owner.supervise || !owner.procedures) return null;
  return (
    <section className="lean-panel lean-stack" aria-label={t('Choose procedures by tag')}>
      <div className="lean-line">
        <h3>{t('Choose procedures by tag')}</h3>
        <button type="button" onClick={() => finish([])}>
          {t('Back to matrix editor')}
        </button>
      </div>
      <p>
        {t(
          'Only current approvals you can read appear here. Select one procedure or all matches for a tag.',
        )}
      </p>
      {!view.data ? (
        <LeanLoading {...view} />
      ) : (
        <>
          <div className="lean-fields">
            <label>
              {t('Procedure tag')}
              <select
                value={tag}
                onChange={(e) => {
                  filter(e.target.value);
                  show(50);
                }}
              >
                <option value="">{t('All procedure tags')}</option>
                {tags.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Find by title, ID, station or tag')}
              <input
                type="search"
                value={text}
                onChange={(e) => {
                  search(e.target.value);
                  show(50);
                }}
              />
            </label>
          </div>
          <div className="lean-actions">
            <button
              type="button"
              disabled={over || !more.length}
              onClick={() => select([...keys, ...more])}
            >
              {t('Select all matches')} ({more.length})
            </button>
            <button type="button" disabled={!keys.length} onClick={() => select([])}>
              {t('Clear procedure selection')}
            </button>
            <button
              type="button"
              onClick={() => {
                select([]);
                filter('');
                view.reload();
              }}
            >
              {t('Reload approved procedures')}
            </button>
          </div>
          {over && (
            <small>
              {t(
                'Select fewer procedures or remove skills in the matrix editor to stay within 30.',
              )}
            </small>
          )}
          <div className="sm-choices" role="group" aria-label={t('Approved procedures to include')}>
            {matches.slice(0, count).map(({ row, requirement, selected: included }) => {
              const id = row.procedure_id;
              const pending = keys.includes(id);
              return (
                <label className="lean-check" key={id}>
                  <input
                    type="checkbox"
                    checked={pending || included}
                    disabled={!requirement || (!pending && additions.length >= available)}
                    onChange={() => (pending ? remove(id) : select([...keys, id]))}
                  />
                  <span>
                    {row.title} · {id} · {t('Version')} {row.revision}
                    <small>{[row.station, ...(row.tags ?? [])].filter(Boolean).join(' · ')}</small>
                    {requirement && requirement.skill_id !== id && (
                      <small>
                        {requirement.skill_id} · {requirement.skill}
                      </small>
                    )}
                    {!requirement && (
                      <small>
                        {included
                          ? t('Already in this matrix')
                          : t(
                              'Check the skill code or choose the matching skill in the matrix editor.',
                            )}
                      </small>
                    )}
                  </span>
                </label>
              );
            })}
            {matches.length === 0 && <p>{t('No approved procedures match these filters.')}</p>}
            {matches.length > count && (
              <button type="button" onClick={() => show(count + 50)}>
                {t('Show more procedures')}
              </button>
            )}
          </div>
          <div className="lean-actions">
            {additions.map((item) => (
              <button type="button" key={item.skill_id} onClick={() => remove(item.procedure_id!)}>
                {t('Remove')} {item.procedure_id} · {item.skill}
              </button>
            ))}
          </div>
          <small>
            {t('New skills start at level 3. Check each level in the matrix before saving.')}
          </small>
          <div className="lean-line">
            <strong role="status">
              {available - additions.length} {t('spaces available')}
            </strong>
            <button
              className="lean-primary"
              type="button"
              disabled={
                !additions.length ||
                additions.length > available ||
                additions.length !== keys.length
              }
              onClick={() => finish(additions)}
            >
              {t('Add selected procedures')} ({additions.length})
            </button>
          </div>
        </>
      )}
    </section>
  );
}
