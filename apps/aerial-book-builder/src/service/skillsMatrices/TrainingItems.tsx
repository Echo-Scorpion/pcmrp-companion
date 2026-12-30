import { useUiText, type UiText } from '../interfaceLanguage';
import { useState } from 'react';
import type { SkillsMatricesQuery, SkillsTrainingItem } from '../generated/types.gen';
import { LeanLoading, LeanPager, LeanProblem } from '../LeanShared';
import { useLeanData } from '../leanHooks';
import { useLeanDraft } from '../leanDrafts';
import { training } from '../skillsClient';
import { itemHistory } from '../skillsMaterials/reference';
import type { GoSkills, TrainingProps } from '../SkillsTraining';
import { ReviewTrainingItem } from '../skillsMaterials/ReviewTrainingItem';

type Kind = SkillsMatricesQuery['item_kind'];
type Query = { search: string; item_kind: Kind; offset: number };

function checkName(item: SkillsTrainingItem, t: UiText) {
  if (item.check === 'trainer') return t('Trainer check');
  const label = item.check === 'quiz' ? t('Quiz') : t('Self-check');
  return label + (item.trainer_check ? ' + ' + t('trainer') : '');
}

export function TrainingItemTable({
  rows,
  go,
  edit,
}: {
  rows: SkillsTrainingItem[];
  go: GoSkills;
  edit?: (item: SkillsTrainingItem) => void;
}) {
  const t = useUiText();
  return (
    <div className="lean-scroll">
      <table className="lean-table skills-list" aria-label={t('Training items')}>
        <thead>
          <tr>
            <th>{t('Skill')}</th>
            <th>{t('Training material')}</th>
            <th>{t('Course and check')}</th>
            <th>{t('People with this target')}</th>
            <th>{t('Next step')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => {
            const course = item.course_id;
            const matrixOnly = !course && !!item.procedure_id && !item.active_targets;
            return (
              <tr
                key={JSON.stringify([
                  item.skill_id,
                  item.skill,
                  item.procedure_id,
                  item.manual,
                  course,
                ])}
              >
                <th scope="row">
                  {item.skill}
                  <small>{item.skill_id}</small>
                </th>
                <td>
                  {item.manual ? (
                    <>
                      {t('Managed document')}
                      <small>
                        {item.manual.code} · {t('Rev')} {item.manual.revision}
                      </small>
                    </>
                  ) : (
                    (item.procedure_id ?? t('Text only'))
                  )}
                  {item.procedure_revision && (
                    <small>
                      {t('Rev')} {item.procedure_revision} {t('in course')}
                    </small>
                  )}
                </td>
                <td>
                  {course ? (
                    <>
                      <button
                        className="lean-link"
                        type="button"
                        onClick={() => go({ view: 'editor', course })}
                      >
                        {item.title}
                      </button>
                      <small>
                        {course} {t('· Rev')} {item.revision}
                      </small>
                      <small>
                        {t('Level')} {item.level} · {checkName(item, t)}
                      </small>
                      <small>
                        {item.renew_days
                          ? t('Renew in') +
                            ' ' +
                            item.renew_days +
                            ' ' +
                            (item.renew_days === 1 ? t('day') : t('days'))
                          : t('No expiry')}
                      </small>
                    </>
                  ) : matrixOnly ? (
                    <>
                      {t('Matrix requirement')} {item.matrix_id && ' · ' + item.matrix_id}
                      <small>
                        {t(
                          'Open the matrix and select an empty cell in this column to set a target.',
                        )}
                      </small>
                    </>
                  ) : (
                    <>
                      {t('No course')}
                      <small>{t('Review the individual records for evidence and expiry.')}</small>
                    </>
                  )}
                </td>
                <td>{item.active_targets || t('No active targets')}</td>
                <td>
                  <div className="lean-actions">
                    {matrixOnly && (
                      <button
                        type="button"
                        onClick={() => go({ view: 'matrices', id: item.matrix_id ?? undefined })}
                      >
                        {item.matrix_id ? t('Set targets in matrix') : t('Named matrices')}
                      </button>
                    )}
                    {edit && !matrixOnly && (
                      <button type="button" onClick={() => edit(item)}>
                        {item.procedure_id || item.manual
                          ? t('Change material')
                          : t('Link material')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => go({ view: 'report', filter: itemHistory(item) })}
                    >
                      {t('Review coverage')}
                    </button>
                    {course && (
                      <button type="button" onClick={() => go({ view: 'assign', course })}>
                        {t('Assign course')}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function TrainingItems({ owner, go }: TrainingProps) {
  const t = useUiText();
  const [query, change] = useLeanDraft<Query>(['training-items-filter'], {
    search: '',
    item_kind: null,
    offset: 0,
  });
  const [search, find] = useState(query.search);
  const [editing, edit] = useState<SkillsTrainingItem>();
  const [linked, notice] = useState(false);
  const view = useLeanData(
    owner,
    training.matrices,
    { ...query, training_items: true },
    owner.supervise && !editing,
  );
  if (!owner.supervise) return null;
  const items = view.data?.training_items;
  const changed = search.trim() !== query.search;
  function apply(kind: Kind) {
    notice(false);
    if (kind === query.item_kind && !changed && !query.offset) view.reload();
    else change({ search: search.trim(), item_kind: kind, offset: 0 });
  }
  if (editing)
    return (
      <ReviewTrainingItem
        owner={owner}
        item={editing}
        cancel={() => {
          edit(undefined);
          view.reload();
        }}
        saved={() => {
          notice(true);
          find(editing.skill_id);
          change({ search: editing.skill_id, item_kind: null, offset: 0 });
          edit(undefined);
          view.reload();
        }}
      />
    );
  return (
    <>
      {linked && (
        <p className="lean-confirm" role="status">
          {t('Material linked. Review coverage to see who needs a new assessment.')}
        </p>
      )}
      <p>
        {t(
          'Search by skill, equipment name, procedure, document or course. Include approved procedures that have a matrix column but no assigned learner yet. Assign course includes every item in the course.',
        )}
      </p>
      <form
        className="lean-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          apply(query.item_kind);
        }}
      >
        <label className="lean-grow">
          {t('Find a skill, procedure or course')}
          <input
            type="search"
            value={search}
            maxLength={96}
            placeholder={t('Try a permit name or procedure ID')}
            onChange={(event) => find(event.target.value)}
          />
        </label>
        <label>
          {t('Item type')}
          <select
            value={query.item_kind ?? ''}
            onChange={(event) => apply((event.target.value || null) as Kind)}
          >
            <option value="">{t('All training items')}</option>
            <option value="linked">{t('Linked to a procedure')}</option>
            {owner.documents && <option value="manual">{t('Managed document')}</option>}
            <option value="other">{t('Unlinked training items')}</option>
          </select>
        </label>
        <button type="submit">{changed ? t('Search items') : t('Refresh items')}</button>
      </form>
      {changed ? (
        <p role="status">{t('Choose Search items to see matching records.')}</p>
      ) : !view.data ? (
        <LeanLoading {...view} />
      ) : !items ? (
        <LeanProblem
          message={t(
            'Training items are unavailable. Refresh items or ask your service administrator for help.',
          )}
        />
      ) : (
        <>
          {items.length ? (
            <>
              <p className="lean-muted">
                {t(
                  'Each active course gets a row. Courses that teach the same skill share the target count. Review coverage opens all records for the skill ID unless a procedure is linked.',
                )}
              </p>
              <TrainingItemTable
                rows={items}
                go={go}
                edit={
                  owner.procedures || owner.documents
                    ? (item) => {
                        notice(false);
                        edit(item);
                      }
                    : undefined
                }
              />
            </>
          ) : (
            <p className="lean-panel">
              {t(
                'No matching items. Check the filters or add a skill with New course or Set target on the Matrix tab.',
              )}
            </p>
          )}
          <LeanPager
            offset={query.offset}
            size={12}
            next={view.data.next_offset}
            onPage={(offset) => change({ ...query, offset })}
          />
        </>
      )}
    </>
  );
}
