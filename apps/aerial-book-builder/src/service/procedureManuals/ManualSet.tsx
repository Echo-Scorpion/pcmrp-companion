import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { ControlledBatch } from '../controlledBatch/ControlledBatch';
import type { Row } from '../controlledBatch/queue';
import { controlledClient } from '../controlledClient';
import type { LeanOwner } from '../leanClient';
import { useLeanTask } from '../leanHooks';
import { LeanHeading } from '../LeanShared';
import { useSessionWork } from '../sessionWork';
import { approvedGroup, groupSize, prepareGroup, type ApprovedEntry, type Plan } from './migration';
import DraftReview from './DraftReview';
import SelectManuals from './SelectManuals';
import { BrandStart, MarkPreview } from '../procedurePaper/CompanyMark';
import { applyBrand } from '../procedurePaper/companyBrand';
import '../controlled.css';

export default function ManualSet({ owner, close }: { owner: LeanOwner; close: () => void }) {
  const t = useUiText();
  const [client] = useState(() => controlledClient('documents', owner.context, owner.lost));
  const [plans, setPlans] = useState<Plan[]>([]);
  const [offset, page] = useState(0);
  const [files, stage] = useState<Row[]>();
  const [approved, review] = useState<ApprovedEntry[]>();
  const [saved, record] = useState<string[]>([]);
  const [dirty, mark] = useState(false);
  const [locked, lock] = useState(false);
  const [leaving, leave] = useState(false);
  const task = useLeanTask();
  const remaining = plans.length - offset;
  const group = plans.slice(offset, offset + groupSize);
  useSessionWork('procedures', locked ? 'pending' : remaining || dirty ? 'draft' : null);
  if (!owner.supervise || !owner.documents || !owner.superviseDocuments) return null;

  function exit() {
    if (remaining) leave(true);
    else close();
  }
  function next(done: string[]) {
    record((current) => [...current, ...done]);
    page(offset + group.length);
    review(undefined);
    stage(undefined);
    mark(false);
    lock(false);
  }
  return (
    <>
      <LeanHeading
        title={t('Import manuals')}
        back={task.busy || files || approved ? undefined : exit}
      />
      <div className="lean-body lean-stack">
        {leaving && (
          <section className="lean-caution lean-stack tight" role="alert">
            <p>
              {t(
                'Leave this import? The local queue will clear. Approved originals and saved drafts remain on file. Check revision history before resuming any interrupted approval.',
              )}
            </p>
            <div className="lean-actions">
              <button type="button" onClick={() => leave(false)}>
                {t('Stay here')}
              </button>
              <button type="button" onClick={close}>
                {t('Leave and clear queue')}
              </button>
            </div>
          </section>
        )}
        {!plans.length ? (
          <BrandStart owner={owner} close={close}>
            {(brand) => (
              <>
                {brand && <MarkPreview brand={brand} />}
                <SelectManuals
                  accept={(items) =>
                    setPlans(
                      items.map((item) => ({ ...item, content: applyBrand(item.content, brand) })),
                    )
                  }
                />
              </>
            )}
          </BrandStart>
        ) : (
          <>
            <p role="status">
              {offset} {t('of')} {plans.length} {t('files processed ·')} {saved.length}{' '}
              {t('drafts sent for review')}
            </p>
            {!!offset && (
              <details>
                <summary>{t('Review saved and skipped IDs')}</summary>
                <ul>
                  {plans.slice(0, offset).map(({ draft }) => (
                    <li key={draft.code}>
                      {draft.code} ·{' '}
                      {saved.includes(draft.code)
                        ? t('Draft revision 1 sent for review')
                        : t('No draft sent in this import')}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <fieldset className="lean-stack" disabled={leaving} inert={leaving}>
              {!remaining ? (
                <>
                  <p>
                    {t(
                      'Check submitted drafts in Procedures. Your reviewers must approve them before readers can open the manuals from the current station code.',
                    )}
                  </p>
                  <div className="lean-actions">
                    <button type="button" onClick={close}>
                      {t('Back to library')}
                    </button>
                  </div>
                </>
              ) : approved ? (
                <DraftReview owner={owner} entries={approved} total={group.length} finish={next} />
              ) : files ? (
                <div className="cd-workspace">
                  {files.some((row) => row.invalid) && (
                    <p role="alert" className="lean-caution">
                      {t(
                        'Unreadable originals are excluded. Correct these files and import them separately.',
                      )}{' '}
                      {files
                        .filter((row) => row.invalid)
                        .map((row) => row.id)
                        .join(', ')}
                    </p>
                  )}
                  <p>
                    {t(
                      'Check every page, then review and approve the originals in Documents. To skip a file, clear its checkbox. A matching current approval can be reused. Continue to the separate draft review when this group is complete.',
                    )}
                  </p>
                  <ControlledBatch
                    key={offset}
                    client={client}
                    editBom={false}
                    setDirty={mark}
                    setLocked={lock}
                    close={exit}
                    manuals={{
                      files,
                      continueWith: (rows) => {
                        review(approvedGroup(group, rows));
                        stage(undefined);
                        mark(false);
                        lock(false);
                      },
                    }}
                  />
                </div>
              ) : (
                <>
                  <h3>
                    {t('File matches ·')} {offset + 1}–{offset + group.length}
                  </h3>
                  <p>
                    {t(
                      'Review up to eight files at a time. Each document and procedure uses the same ID. To fix the matches, update the spreadsheet and start a new import.',
                    )}
                  </p>
                  <ol start={offset + 1}>
                    {group.map(({ draft, file, content }) => (
                      <li key={draft.code}>
                        <strong>{file.name}</strong> → {draft.code} {t('· Rev')} {draft.label} ·{' '}
                        {draft.title} · {content.station} · {content.language}
                      </li>
                    ))}
                  </ol>
                  <div className="lean-actions">
                    <button
                      type="button"
                      className="lean-primary"
                      disabled={task.busy}
                      onClick={() =>
                        void task.run((signal) => prepareGroup(plans, offset, signal, t), stage)
                      }
                    >
                      {task.busy ? t('Reading originals…') : t('Prepare this group')}
                    </button>
                    {!!task.error && (
                      <button
                        type="button"
                        onClick={() => {
                          task.clearError();
                          next([]);
                        }}
                      >
                        {t('Skip this group')}
                      </button>
                    )}
                  </div>
                  {task.error && (
                    <p role="alert" className="lean-problem">
                      {task.error}
                    </p>
                  )}
                </>
              )}
            </fieldset>
          </>
        )}
      </div>
    </>
  );
}
