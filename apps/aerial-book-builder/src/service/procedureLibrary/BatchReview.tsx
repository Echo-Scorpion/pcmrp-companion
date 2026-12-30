import { useUiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { useContext, useRef, useState } from 'react';
import { ListChecks, Undo2 } from 'lucide-react';
import type { ProcedureSummary } from '../generated/types.gen';
import { LeanProblem } from '../LeanShared';
import { lean, type LeanOwner } from '../leanClient';
import { LeanDraftContext, useLeanDraft } from '../leanDrafts';
import { useLeanTask } from '../leanHooks';
import { emptyChange, proposedChanges, selectionKey, type Change } from './catalog';
import { BatchResults } from './BatchResults';
import { GroupTags, RevisionFields } from './RevisionFields';
import { BatchOwner } from '../procedureAccess/OwnerField';
import { beginGroup, choicesSlot, finishGroup, type Choices, type Group } from './groupProgress';
import {
  inspectBatch,
  submitBatch,
  type BatchChecks,
  type BatchResult,
  type BatchRow,
} from './batch';

type Props = {
  owner: LeanOwner;
  selected: ProcedureSummary[];
  destination?: string;
  moving?: boolean;
  resume?: Group;
  close: (done: boolean) => void;
};

export default function BatchReview({
  owner,
  selected,
  destination,
  moving,
  resume,
  close,
}: Props) {
  const t = useUiText();
  const book = useContext(LeanDraftContext);
  const keys = resume?.keys ?? selected.map(selectionKey);
  const [{ input, note, outcomes: previous }, change] = useLeanDraft<Choices>(
    choicesSlot(keys, destination),
    {
      input:
        destination === undefined
          ? emptyChange
          : {
              ...emptyChange,
              folderAction: moving || destination ? 'set' : 'remove',
              folder: destination,
            },
      note: '',
    },
  );
  const [preview, setPreview] = useState<BatchRow[]>();
  const [outcomes, report] = useState<BatchResult[]>(previous ?? []);
  const task = useLeanTask();
  const [progress, tell] = useState<
    | { kind: 'checking'; current: number }
    | { kind: 'preparing' }
    | { kind: 'sending'; current: number; total: number; id: string }
  >();
  const focus = useRef<HTMLHeadingElement>(null);
  const stop = useRef(false);
  const checking = useRef<AbortController | null>(null);
  const [stopping, setStopping] = useState(false);
  const settled = new Map(outcomes.map((row) => [row.id, row]));
  const ready = preview?.filter((item) => item.ready && !settled.has(item.row.procedure_id)) ?? [];
  const submitted = outcomes.filter((o) => o.submitted).length;

  function patch(fields: Partial<Change>) {
    change({ note, input: { ...input, ...fields } });
    task.clearError();
  }
  function finish() {
    finishGroup(book, { keys, destination, eligible: [] });
    close(submitted > 0);
  }
  function show() {
    requestAnimationFrame(() => {
      focus.current?.focus();
      focus.current?.scrollIntoView({ block: 'start' });
    });
  }
  function checks(signal: AbortSignal): BatchChecks {
    return {
      t,
      author: owner.context.actor_sid,
      read: (row) =>
        lean.procedure(
          owner,
          {
            procedure_id: row.procedure_id,
            revision: row.revision,
            check_library_holds: true,
          },
          signal,
        ),
      reviewers: (scope) => lean.sopReviewers(owner, { scope }, signal),
    };
  }
  function inspect() {
    if (!owner.supervise || task.busy || !selected.length) return;
    void task.run(
      async (signal) => {
        const plan = proposedChanges(selected, input, t);
        if (
          !plan.some(
            (item) => item.changes.length || item.problem || item.details || item.ownership,
          )
        )
          throw new Error(
            t('Nothing would change. Choose a different field or setting before previewing.'),
          );
        const controller = new AbortController();
        checking.current = controller;
        const active = AbortSignal.any([controller.signal, signal]);
        tell({ kind: 'checking', current: 0 });
        try {
          return await inspectBatch(plan, checks(active), active, (count) =>
            tell({ kind: 'checking', current: count }),
          );
        } catch (error) {
          if (controller.signal.aborted) return undefined;
          throw error;
        } finally {
          checking.current = null;
        }
      },
      (rows) => {
        tell(undefined);
        if (!rows) return;
        setPreview(rows);
        show();
      },
    );
  }
  function submit() {
    if (!owner.supervise || !ready.length || task.busy) return;
    stop.current = false;
    setStopping(false);
    tell({ kind: 'preparing' });
    void task.run(
      async (signal) => {
        let completed = 0;
        const settle = beginGroup(
          book,
          resume ?? { keys, destination, eligible: ready.map((item) => selectionKey(item.row)) },
          { input, note, outcomes },
        );
        for (const row of ready) {
          if (stop.current) break;
          tell({
            kind: 'sending',
            current: completed + 1,
            total: ready.length,
            id: row.row.procedure_id,
          });
          await submitBatch(
            [row],
            note,
            checks(signal),
            (draft, replay) => lean.saveProcedure(owner, draft, signal, replay),
            (result) => {
              const history = settle(result);
              if (history) report(history);
            },
            signal,
          );
          completed++;
        }
      },
      () => {
        tell(undefined);
        setStopping(false);
        show();
      },
    );
  }

  if (!owner.supervise) return null;
  return (
    <div className="lean-body lean-stack pl-batch">
      <section className="lean-panel lean-stack">
        <div className="lean-line">
          <h3 tabIndex={-1} ref={focus}>
            {preview
              ? t('Check each revision')
              : formatUi(
                  selected.length === 1
                    ? t('Revise {count} approved procedure')
                    : t('Revise {count} approved procedures'),
                  { count: selected.length },
                )}
          </h3>
          {(resume || outcomes.length > 0) && (!preview || ready.length > 0) ? (
            <button type="button" onClick={() => close(true)} disabled={task.busy}>
              {t('Pause group review')}
            </button>
          ) : (
            <button type="button" onClick={finish} disabled={task.busy}>
              {outcomes.length || resume ? t('Done') : t('Cancel')}
            </button>
          )}
        </div>
        <p>
          {t(
            'Check who will review each change. Approval rules can follow earlier folders and tags. The shop keeps using the current revision until the new one is approved.',
          )}
        </p>
        {resume && !preview ? (
          <div className="lean-stack">
            <p>{t('Review the current approvals again before sending more drafts.')}</p>
            <button type="button" className="lean-primary" disabled={task.busy} onClick={inspect}>
              <ListChecks size={16} />
              {t('Preview changes')}
            </button>
          </div>
        ) : !preview ? (
          <fieldset className="lean-stack" disabled={task.busy}>
            <div className="lean-fields">
              <label>
                {t('Folder')}
                <select
                  value={input.folderAction}
                  onChange={(e) =>
                    patch({ folderAction: e.target.value as Change['folderAction'] })
                  }
                >
                  <option value="keep">{t('Keep each folder')}</option>
                  <option value="set">{t('Move to folder')}</option>
                  <option value="remove">{t('Move to Unfiled')}</option>
                </select>
              </label>
              {input.folderAction === 'set' && (
                <label>
                  {t('New folder')}
                  <input
                    maxLength={96}
                    placeholder={t('Production / Weld')}
                    value={input.folder}
                    onChange={(e) => patch({ folder: e.target.value })}
                  />
                </label>
              )}
              <label>
                {t('Review date')}
                <select
                  value={input.dateAction}
                  onChange={(e) => patch({ dateAction: e.target.value as Change['dateAction'] })}
                >
                  <option value="keep">{t('Keep each date')}</option>
                  <option value="set">{t('Set a date')}</option>
                  <option value="remove">{t('Remove the date')}</option>
                </select>
              </label>
              {input.dateAction === 'set' && (
                <label>
                  {t('Review by')}
                  <input
                    type="date"
                    min="1900-01-01"
                    value={input.date}
                    onChange={(e) => patch({ date: e.target.value })}
                  />
                </label>
              )}
              <label>
                {t('Add tags')}
                <input
                  maxLength={780}
                  placeholder={t('Setup, Night shift')}
                  value={input.addTags}
                  onChange={(e) => patch({ addTags: e.target.value })}
                />
              </label>
              <label>
                {t('Remove tags')}
                <input
                  maxLength={780}
                  value={input.removeTags}
                  placeholder={t('Old line')}
                  onChange={(e) => patch({ removeTags: e.target.value })}
                />
              </label>
            </div>
            <p>
              {t(
                'Separate tags with commas. Each procedure can have eight. Use / to put a folder inside another one.',
              )}
            </p>
            <GroupTags owner={owner} value={input.addTags} edit={(addTags) => patch({ addTags })} />
            <BatchOwner
              owner={owner}
              value={input.ownership}
              choose={(ownership) => patch({ ownership })}
            />
            <RevisionFields
              rows={selected}
              details={input.details}
              edit={(details) => patch({ details })}
            />
            <div className="lean-actions">
              <button type="button" className="lean-primary" onClick={inspect}>
                <ListChecks size={16} />
                {t('Preview changes')}
              </button>
            </div>
          </fieldset>
        ) : (
          <>
            <p role="status" className="pl-review-count">
              <strong>
                {submitted} {t('sent for review')}
              </strong>{' '}
              · {ready.length} {t('ready ·')} {keys.length - ready.length - submitted}{' '}
              {t('skipped')}
            </p>
            <p>
              {preview.some((item) => item.ready && item.training)
                ? t(
                    'Title and station changes require training reassessment. Other edits keep existing training qualifications.',
                  )
                : t('These edits keep existing training qualifications.')}{' '}
              {t('Changing folders or tags can change who can read a procedure.')}
              {ready.length > 0 && ' ' + t('Only ready revisions will be sent.')}
            </p>
            {ready.length > 0 && (
              <label>
                {t('Reason for these revisions')}
                <textarea
                  placeholder={t('Move fixture checks to the new weld cell.')}
                  rows={2}
                  maxLength={1200}
                  value={note}
                  disabled={task.busy || submitted > 0 || !!resume}
                  onChange={(e) => change({ input, note: e.target.value })}
                />
              </label>
            )}
            <div className="lean-actions">
              {!outcomes.length && !resume && (
                <button
                  type="button"
                  disabled={task.busy}
                  onClick={() => {
                    setPreview(undefined);
                    task.clearError();
                    show();
                  }}
                >
                  <Undo2 size={15} />
                  {t('Edit changes')}
                </button>
              )}
              {ready.length > 0 && !task.busy && (
                <button
                  type="button"
                  className="lean-primary"
                  disabled={!note.trim()}
                  onClick={submit}
                >
                  {t('Send')} {ready.length} {t('for review')}
                </button>
              )}
              {task.busy && (
                <button
                  type="button"
                  disabled={stopping}
                  onClick={() => {
                    stop.current = true;
                    setStopping(true);
                  }}
                >
                  {stopping ? t('Stopping…') : t('Stop after this draft')}
                </button>
              )}
            </div>
          </>
        )}
        {task.busy && (
          <p role="status">
            {progress?.kind === 'preparing'
              ? t('Preparing the first draft…')
              : progress?.kind === 'sending'
                ? formatUi(t('Sending {current} of {total}'), progress) + ' · ' + progress.id
                : progress?.kind === 'checking'
                  ? formatUi(t('Checking {current} of {total}'), {
                      current: progress.current,
                      total: selected.length,
                    })
                  : t('Checking the approved revisions…')}
          </p>
        )}
        {task.busy && progress?.kind === 'checking' && (
          <button type="button" onClick={() => checking.current?.abort()}>
            {t('Cancel preview')}
          </button>
        )}
        {task.error && <LeanProblem message={task.error} />}
      </section>
      {preview && <BatchResults preview={preview} outcomes={settled} />}
    </div>
  );
}
