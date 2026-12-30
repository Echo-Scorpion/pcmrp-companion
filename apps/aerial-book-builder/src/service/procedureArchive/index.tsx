import { Archive, ArchiveRestore, CheckCircle2, RefreshCw, Search } from 'lucide-react';
import { useState } from 'react';
import type { SopLifecycleItem } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import type { LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { leanDateTime } from '../leanValues';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import { archiveView, changeArchive, instructions } from './client';
import { ApprovalPdf } from '../procedureApprovals';
import './archive.css';

type Reference = { id: string; revision: string };
type Choice = Reference & { version?: string; archived: boolean };
type Props = {
  owner: LeanOwner;
  target?: Reference;
  back: () => void;
  home: () => void;
  open: (value: Reference) => void;
};

function Previous({ item }: { item: SopLifecycleItem }) {
  const t = useUiText();
  if (!item.decided_at) return null;
  return (
    <span className="sop-archive-record">
      <span>
        {item.archived ? t('Archived by') : t('Restored by')} {item.decided_by} ·{' '}
        {leanDateTime(item.decided_at)}
      </span>
      <span>{item.reason}</span>
    </span>
  );
}

function Review({ owner, choice, back, home, open }: Props & { choice: Choice }) {
  const t = useUiText();
  const view = useLeanData(owner, archiveView, { procedure_id: choice.id });
  const task = useLeanTask();
  const [reason, describe] = useState('');
  const [done, confirm] = useState(false);
  const restoring = choice.archived;
  const heading = restoring ? t('Review restore') : t('Review archive');
  const item = view.data?.items[0];
  const changed =
    item &&
    (item.revision !== choice.revision ||
      item.archived !== restoring ||
      (choice.version !== undefined && choice.version !== item.version));
  const canConfirm = !!item && !changed && !task.busy && !item.blockers.length && !!reason.trim();
  function decide() {
    if (!item || !canConfirm) return;
    const body = {
      procedure_id: choice.id,
      revision: choice.revision,
      archived: !restoring,
      expected_version: item.version,
      reason: reason.trim(),
    };
    void task.run(
      (signal) => changeArchive(owner, body, signal, () => confirm(true)),
      () => confirm(true),
    );
  }
  if (done)
    return (
      <>
        <LeanHeading title={heading} />
        <div className="lean-body lean-stack">
          <section className="lean-panel lean-stack sop-archive-review">
            <p role="status">
              <CheckCircle2 size={18} /> <strong>{choice.id}</strong> ·{' '}
              {restoring
                ? t('Restored to its approved revision.')
                : t('Archived. The reference and records are reserved.')}
            </p>
            <div className="lean-actions">
              {restoring && (
                <button type="button" className="lean-primary" onClick={() => open(choice)}>
                  {t('Open restored procedure')}
                </button>
              )}
              <button type="button" onClick={home}>
                {t('Back to Procedures')}
              </button>
            </div>
          </section>
        </div>
      </>
    );
  return (
    <>
      <LeanHeading title={heading} back={task.busy ? undefined : back}>
        <button
          type="button"
          disabled={task.busy}
          onClick={() => {
            task.clearError();
            view.reload();
          }}
        >
          <RefreshCw size={15} />
          {t('Check dependencies again')}
        </button>
      </LeanHeading>
      <div className="lean-body lean-stack">
        {!item ? (
          <LeanLoading {...view} />
        ) : changed ? (
          <LeanProblem message={t('Open the current version before deciding.')} />
        ) : (
          <section className="lean-panel lean-stack sop-archive-review">
            <div>
              <strong>
                {item.procedure_id} {t('· Rev')} {item.revision} · {item.station}
              </strong>
              <h3>{item.title}</h3>
            </div>
            <Previous item={item} />
            <p>
              {restoring
                ? t(
                    'Restoring makes this approval available to staff and station scans. Previously withdrawn paper copies and visitor links stay withdrawn.',
                  )
                : t(
                    'You can restore the same approved revision later. Archiving hides this procedure from operators, new jobs and label scans. Its number and records stay on file.',
                  )}
            </p>
            {item.blockers.length > 0 && (
              <div className="lean-caution">
                <strong>{t('Before you continue')}</strong>
                <ul>
                  {item.blockers.map((code) => (
                    <li key={code}>{t(instructions[code])}</li>
                  ))}
                </ul>
              </div>
            )}
            <label>
              {restoring ? t('Reason for restoring') : t('Reason for archiving')}
              <textarea
                value={reason}
                maxLength={160}
                disabled={task.busy}
                rows={3}
                onChange={(e) => describe(e.currentTarget.value)}
              />
            </label>
            <LeanProblem message={task.error} />
            <div className="lean-actions">
              <button
                type="button"
                className={restoring ? 'lean-primary' : ''}
                onClick={decide}
                disabled={!canConfirm}
              >
                {restoring ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                {restoring ? t('Confirm restore') : t('Confirm archive')}
              </button>
              <button type="button" disabled={task.busy} onClick={back}>
                {t('Cancel')}
              </button>
            </div>
          </section>
        )}
      </div>
    </>
  );
}

export default function ProcedureArchive(props: Props) {
  const t = useUiText();
  const [choice, choose] = useState<Choice | undefined>(
    props.target ? { ...props.target, archived: false } : undefined,
  );
  const [search, find] = useState('');
  const [offset, move] = useState(0);
  const view = useLeanData(props.owner, archiveView, { search: search.trim(), offset }, !choice);
  if (choice)
    return (
      <Review
        {...props}
        choice={choice}
        back={
          props.target
            ? props.back
            : () => {
                view.reload();
                choose(undefined);
              }
        }
      />
    );
  return (
    <>
      <LeanHeading title={t('Archived procedures')} back={props.back}>
        <button type="button" onClick={view.reload}>
          <RefreshCw size={16} />
          {t('Refresh')}
        </button>
      </LeanHeading>
      <div className="lean-body lean-stack">
        <p>
          {t('Select a procedure to check where it is used and restore its approved revision.')}
        </p>
        <label className="sop-archive-search">
          <Search size={16} />
          {t('Search archived procedures')}
          <input
            type="search"
            value={search}
            maxLength={96}
            onChange={(e) => {
              move(0);
              find(e.currentTarget.value);
            }}
          />
        </label>
        {!view.data ? (
          <LeanLoading {...view} />
        ) : (
          <>
            {!view.data.items.length && <p role="status">{t('No archived procedures match.')}</p>}
            <div className="sop-archived-list">
              {view.data.items.map((item) => (
                <div key={item.procedure_id} className="sop-archived-entry">
                  <button
                    type="button"
                    onClick={() =>
                      choose({
                        id: item.procedure_id,
                        revision: item.revision,
                        archived: true,
                        version: item.version,
                      })
                    }
                  >
                    <span>
                      <strong>{item.procedure_id}</strong> {t('· Rev')} {item.revision} ·{' '}
                      {item.station}
                    </span>
                    <strong>{item.title}</strong>
                    <Previous item={item} />
                    <span>
                      <ArchiveRestore size={16} /> {t('Review restore')}
                    </span>
                  </button>
                  <ApprovalPdf
                    owner={props.owner}
                    procedureId={item.procedure_id}
                    revision={item.revision}
                  />
                </div>
              ))}
            </div>
            <div className="lean-actions">
              {offset > 0 && (
                <button type="button" onClick={() => move(offset - 30)}>
                  {t('Earlier archived procedures')}
                </button>
              )}
              {view.data.next_offset != null && (
                <button type="button" onClick={() => move(view.data!.next_offset!)}>
                  {t('More archived procedures')}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
