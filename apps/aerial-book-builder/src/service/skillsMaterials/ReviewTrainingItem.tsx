import { useState } from 'react';
import { controlledClient } from '../controlledClient';
import type { SkillsItemLink, SkillsItemPreview, SkillsTrainingItem } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { LeanLoading, LeanPager, LeanProblem } from '../LeanShared';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { training } from '../skillsClient';
import { ManagedOriginal } from './ManagedOriginal';
import { bindItem, currentManual, reviewed, sameManual } from './reference';

type Props = { owner: LeanOwner; item: SkillsTrainingItem; cancel: () => void; saved: () => void };
type Kind = 'procedure' | 'manual';
type Option = { kind: Kind; id: string; revision: string; title: string };
type Selected = { link: SkillsItemLink; title: string };

async function options(
  owner: LeanOwner,
  query: { kind: Kind; search: string; offset: number },
  signal: AbortSignal,
) {
  const { kind, search, offset } = query;
  if (kind === 'procedure') {
    const list = await lean.procedures(owner, { search, offset, show: 'approved' }, signal);
    return {
      next: list.next_offset,
      items: list.items
        .filter((p) => p.status === 'approved')
        .map((p) => ({ kind, id: p.procedure_id, revision: p.revision, title: p.title })),
    };
  }
  const docs = controlledClient('documents', owner.context, owner.lost);
  const list = await docs.list({ search, offset, view: 'catalog', state: 'current' }, signal);
  return {
    next: list.next_offset,
    items: list.items
      .map((r) => r.publication)
      .filter((p) => p.status === 'current' && !p.withdrawn && p.latest_revision === p.revision)
      .map((p) => ({ kind, id: p.code, revision: p.revision, title: p.title })),
  };
}

function SelectMaterial({
  owner,
  item,
  choose,
}: {
  owner: LeanOwner;
  item: SkillsTrainingItem;
  choose: (selected: Selected) => void;
}) {
  const t = useUiText();
  const [kind, select] = useState<Kind>(
    owner.documents && (item.manual || !owner.procedures) ? 'manual' : 'procedure',
  );
  const [search, find] = useState('');
  const [offset, page] = useState(0);
  const task = useLeanTask();
  const allowed = owner.supervise && (kind === 'manual' ? !!owner.documents : owner.procedures);
  const list = useLeanData(owner, options, { kind, search, offset }, allowed);
  function review({ id, revision, title }: Option) {
    if (!allowed || !owner.valid()) return;
    if (kind === 'procedure') {
      choose({ title, link: bindItem(item, { procedure: { procedure_id: id, revision } }) });
      return;
    }
    void task.run(async (signal) => {
      const detail = await controlledClient('documents', owner.context, owner.lost).read(
        { code: id, revision },
        signal,
      );
      const manual = currentManual(detail);
      if (!owner.valid() || sameManual(manual, item.manual))
        throw Error(t('This item already uses that revision.'));
      return { title: detail.publication.title, link: bindItem(item, { manual }) };
    }, choose);
  }
  return (
    <fieldset className="lean-stack tight" disabled={task.busy}>
      <legend>{t('Choose a new source')}</legend>
      <div className="lean-fields">
        <label>
          {t('Training material')}
          <select
            value={kind}
            onChange={(e) => {
              select(e.target.value as Kind);
              page(0);
              find('');
              task.clearError();
            }}
          >
            {owner.procedures && <option value="procedure">{t('Approved procedure')}</option>}
            {owner.documents && <option value="manual">{t('Managed document')}</option>}
          </select>
        </label>
        <label className="lean-grow">
          {kind === 'manual' ? t('Find an approved document') : t('Find an approved procedure')}
          <input
            type="search"
            maxLength={96}
            value={search}
            onChange={(e) => {
              find(e.target.value);
              page(0);
              task.clearError();
            }}
          />
        </label>
      </div>
      <LeanProblem message={task.error} />
      {!list.data ? (
        <LeanLoading {...list} />
      ) : (
        <>
          {!list.data.items.length && (
            <p>
              {kind === 'manual'
                ? t('No current files match. Use Documents to approve a file first.')
                : t('No procedures match.')}
            </p>
          )}
          {list.data.items.map((option) => {
            const same =
              option.kind === 'manual'
                ? item.manual?.code === option.id && item.manual.revision === option.revision
                : item.procedure_id === option.id &&
                  (!item.course_id || item.procedure_revision === option.revision);
            return (
              <div className="lean-line" key={option.id}>
                <div>
                  <strong>{option.title}</strong> · {option.id} · {t('Rev')} {option.revision}
                </div>
                {same ? (
                  <small>{t('This item already uses that revision.')}</small>
                ) : (
                  <button type="button" onClick={() => review(option)}>
                    {t('Review changes')}
                  </button>
                )}
              </div>
            );
          })}
          <LeanPager
            offset={offset}
            next={list.data.next}
            size={30}
            onPage={(n) => {
              page(n);
              task.clearError();
            }}
          />
        </>
      )}
    </fieldset>
  );
}

export function Effects({ report }: { report: SkillsItemPreview }) {
  const t = useUiText();
  return (
    <>
      <div className="lean-fields">
        <div>
          {t('Active targets changing')} <strong>{report.targets}</strong>
        </div>
        <div>
          {t('With previous assessments')} <strong>{report.assessed}</strong>
        </div>
        <div>
          {t('Open assignments')} <strong>{report.open_assignments}</strong>
        </div>
      </div>
      {!!report.courses.length && (
        <div>
          <strong>
            {t('New course editions')} · {report.courses.length}
          </strong>
          <ul>
            {report.courses.map((course) => (
              <li key={course.course_id}>
                {course.title} · {course.course_id} · {t('Rev')} {course.revision} →{' '}
                {String(BigInt(course.revision) + 1n)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {report.open_assignments > 0 ? (
        <p role="alert" className="lean-caution">
          {t('Finish or cancel open assignments before changing this item.')}
        </p>
      ) : (
        <p className="lean-note">
          {t(
            'The original levels, signatures, certificates and assigned course editions stay in history. A changed target needs a fresh assessment.',
          )}
        </p>
      )}
      <small>
        {t('Only matching items you can access are listed. No course will be assigned.')}
      </small>
    </>
  );
}

function Apply({
  owner,
  selected,
  again,
  saved,
  cancel,
}: {
  owner: LeanOwner;
  selected: Selected;
  again: () => void;
  saved: () => void;
  cancel: () => void;
}) {
  const t = useUiText();
  const { link, title } = selected;
  const task = useLeanTask();
  const proposal = useLeanData(owner, training.matrices, { link_preview: link }, owner.supervise);
  const report = proposal.data?.link_preview;
  const ready = reviewed(report, link) && !report.open_assignments;
  function apply() {
    if (!ready || !owner.valid() || !owner.supervise || !report) return;
    void task.run(
      (signal) => training.saveItem(owner, { link, preview: report.preview }, signal),
      saved,
    );
  }
  return (
    <fieldset className="lean-stack" disabled={task.busy}>
      <legend>{t('Review training material')}</legend>
      <p>
        {t('New material')} · <strong>{title}</strong>
        {link.procedure && (
          <>
            {' '}
            · {link.procedure.procedure_id} · {t('Rev')} {link.procedure.revision}
          </>
        )}
      </p>
      {link.manual && <ManagedOriginal owner={owner} manual={link.manual} />}
      {!proposal.data ? (
        <LeanLoading {...proposal} />
      ) : !reviewed(report, link) ? (
        <p role="alert">
          {t('This review no longer matches the selected material. Choose it again.')}
        </p>
      ) : (
        <Effects report={report} />
      )}
      <LeanProblem message={task.error} />
      <div className="lean-actions">
        {ready && (
          <button type="button" className="lean-primary" onClick={apply}>
            {t('Link approved material')}
          </button>
        )}
        <button type="button" onClick={again}>
          {t('Choose again')}
        </button>
        <button type="button" onClick={cancel}>
          {t('Cancel')}
        </button>
      </div>
    </fieldset>
  );
}

export function ReviewTrainingItem({ owner, item, cancel, saved }: Props) {
  const t = useUiText();
  const [selected, choose] = useState<Selected>();
  if (!owner.supervise || !(owner.procedures || owner.documents)) return null;
  return (
    <section className="lean-stack lean-panel" aria-label={t('Training material')}>
      <h3>
        {item.skill} · {item.skill_id}
      </h3>
      <p>
        {t('Current material')} ·{' '}
        {item.manual
          ? item.manual.code + ' · ' + t('Rev') + ' ' + item.manual.revision
          : item.procedure_id || t('Text only')}
      </p>
      {selected ? (
        <Apply
          owner={owner}
          selected={selected}
          again={() => choose(undefined)}
          saved={saved}
          cancel={cancel}
        />
      ) : (
        <>
          <p>
            {t(
              'Choose an approved procedure or a current file in Documents. This changes matching active courses and targets.',
            )}
          </p>
          <SelectMaterial owner={owner} item={item} choose={choose} />
          <div className="lean-actions">
            <button type="button" onClick={cancel}>
              {t('Cancel')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
