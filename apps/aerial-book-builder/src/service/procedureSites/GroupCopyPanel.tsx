import { useContext, useRef, useState } from 'react';
import type { ProcedureSummary } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { lean, type LeanOwner } from '../leanClient';
import { LeanDraftContext, useLeanDraft } from '../leanDrafts';
import { useLeanTask } from '../leanHooks';
import { leanLabel } from '../leanValues';
import { LeanProblem } from '../LeanShared';
import type { BatchResult } from '../procedureLibrary/batch';
import { selectionKey } from '../procedureLibrary/catalog';
import {
  beginGroup,
  choicesSlot,
  finishGroup,
  type Choices,
  type Group,
} from '../procedureLibrary/groupProgress';
import CopyFields from './CopyFields';
import CopyTable from './CopyTable';
import { inspectCopies, type CopyInput, type CopyRow } from './groupCopy';
import { submitCopy } from './copySubmission';
import { destinationFolder } from './site';

type Props = {
  owner: LeanOwner;
  sites: string[];
  selected: ProcedureSummary[];
  resume?: Group;
  close: (done: boolean) => void;
};

export default function GroupCopy({ owner, selected, sites, resume, close }: Props) {
  const t = useUiText();
  const book = useContext(LeanDraftContext);
  const keys = resume?.keys ?? selected.map(selectionKey);
  const [{ input, note, outcomes: previous }, change] = useLeanDraft<Choices<CopyInput>>(
    choicesSlot(keys, undefined, 'copy'),
    {
      input: { site: '', subfolder: '', prefix: '', two: false, fallback: [], overrides: {} },
      note: '',
    },
  );
  const [outcomes, report] = useState<BatchResult[]>(previous ?? []);
  const [preview, show] = useState<CopyRow[]>();
  const [confirmed, confirm] = useState(false);
  const [progress, tell] = useState('');
  const [stopping, requestStop] = useState(false);
  const [interrupted, interrupt] = useState(false);
  const checking = useRef<AbortController | null>(null);
  const stop = useRef(false);
  const task = useLeanTask();
  const done = new Set(outcomes.map((result) => result.id));
  const ready = preview?.filter((item) => item.review && !done.has(item.row.procedure_id)) ?? [];
  const submitted = outcomes.filter((result) => result.submitted).length;
  const locked = !!resume || !!outcomes.length;
  const eligible =
    sites.includes(input.site) &&
    !!destinationFolder(input.site, input.subfolder) &&
    !!(input.prefix.trim() || Object.keys(input.overrides).length);

  function checkAccess() {
    if (!owner.valid() || !owner.supervise || !eligible)
      throw new UiFailure('Reopen Procedures to check your access.');
  }
  function patch(values: Partial<CopyInput>) {
    change({ input: { ...input, ...values }, note });
    task.clearError();
  }
  function override(id: string, value: string) {
    const overrides = { ...input.overrides };
    if (value) overrides[id] = value;
    else delete overrides[id];
    patch({ overrides });
  }
  function inspect() {
    if (!eligible || task.busy || !selected.length) return;
    confirm(false);
    tell('');
    void task.run(async (signal) => {
      const controller = new AbortController();
      checking.current = controller;
      const both = AbortSignal.any([signal, controller.signal]);
      try {
        checkAccess();
        return await inspectCopies(
          selected,
          input,
          {
            sites,
            author: owner.context.actor_sid,
            t,
            reviewers: (scope) => {
              checkAccess();
              return lean.sopReviewers(owner, { scope }, both);
            },
          },
          both,
          (done) =>
            tell(t('Checking the approved revisions…') + ' ' + done + ' / ' + selected.length),
        );
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        checking.current = null;
      }
    }, show);
  }
  function send() {
    if (!confirmed || !leanLabel(note, 1200) || !ready.length || interrupted || task.busy) return;
    stop.current = false;
    requestStop(false);
    confirm(false);
    void task.run(
      async (signal) => {
        checkAccess();
        const record = beginGroup(
          book,
          resume ?? {
            keys,
            mode: 'copy',
            destination: input.site,
            eligible: ready.map((item) => item.key),
          },
          { input, note, outcomes },
        );
        try {
          for (const [index, item] of ready.entries()) {
            if (stop.current) break;
            signal.throwIfAborted();
            checkAccess();
            const { procedure_id, revision } = item.row;
            tell(
              t('Creating destination drafts…') +
                ' ' +
                (index + 1) +
                ' / ' +
                ready.length +
                ' · ' +
                item.target.id,
            );
            await submitCopy(
              item,
              note,
              () =>
                lean.procedure(
                  owner,
                  { procedure_id, revision, check_library_holds: true },
                  signal,
                ),
              (draft, replay) => {
                checkAccess();
                return lean.saveProcedure(owner, draft, signal, replay);
              },
              (result) => {
                const history = record(result);
                if (history) report(history);
              },
              signal,
              t,
            );
          }
        } catch (error) {
          if (!signal.aborted) interrupt(true);
          throw error;
        }
      },
      () => requestStop(false),
    );
  }
  function finish() {
    if (interrupted) return close(true);
    finishGroup(book, { keys, mode: 'copy', eligible: [] });
    close(submitted > 0);
  }

  if (!owner.supervise) return null;
  return (
    <div className="lean-body lean-stack pl-batch">
      <section className="lean-panel lean-stack">
        <h3>
          {t('Site copies')} · {selected.length}
        </h3>
        <p>
          {t(
            'The original stays in place. The receiving site gets a separate draft and must review it before use. Training records, signatures and job history stay with the original.',
          )}
        </p>
        {!preview && !locked && (
          <fieldset className="lean-stack" disabled={task.busy}>
            <CopyFields owner={owner} input={input} rows={selected} sites={sites} patch={patch} />
          </fieldset>
        )}
        {(preview || locked) && (
          <p>
            {t('Destination site')} ·{' '}
            <strong>{destinationFolder(input.site, input.subfolder)}</strong>
          </p>
        )}
        <LeanProblem message={task.error} />
        {preview && (
          <>
            <p>
              {ready.length} {t('ready to copy')} · {preview.filter((row) => !row.review).length}{' '}
              {t('skipped')} · {submitted} {t('drafts created')}
            </p>
            {ready.length > 0 && !interrupted && (
              <>
                <label>
                  {t('Reason for these revisions')}
                  <textarea
                    maxLength={1200}
                    rows={2}
                    value={note}
                    disabled={locked || task.busy}
                    onChange={(e) => {
                      confirm(false);
                      change({ input, note: e.target.value });
                    }}
                  />
                </label>
                <label className="lean-check">
                  <input
                    type="checkbox"
                    disabled={task.busy}
                    checked={confirmed}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  {t(
                    'I checked each new ID, destination audience and independent review. Only ready copies will be sent.',
                  )}
                </label>
              </>
            )}
          </>
        )}
        {task.busy && <p role="status">{progress || t('Checking the approved revisions…')}</p>}
        <div className="lean-actions">
          {task.busy ? (
            preview ? (
              <button
                type="button"
                disabled={stopping}
                onClick={() => {
                  stop.current = true;
                  requestStop(true);
                }}
              >
                {stopping ? t('Stopping…') : t('Stop after this draft')}
              </button>
            ) : (
              <button type="button" onClick={() => checking.current?.abort()}>
                {t('Cancel preview')}
              </button>
            )
          ) : (
            <>
              {!preview && (
                <button
                  type="button"
                  className="lean-primary"
                  disabled={!eligible}
                  onClick={inspect}
                >
                  {t('Preview site copies')}
                </button>
              )}
              {preview && !interrupted && ready.length > 0 && (
                <button
                  type="button"
                  className="lean-primary"
                  disabled={!confirmed || !leanLabel(note, 1200)}
                  onClick={send}
                >
                  {t('Create destination drafts')} ({ready.length})
                </button>
              )}
              {preview && !locked && !interrupted && (
                <button
                  type="button"
                  onClick={() => {
                    show(undefined);
                    task.clearError();
                  }}
                >
                  {t('Edit changes')}
                </button>
              )}
              {locked && ready.length > 0 && !interrupted && (
                <button type="button" onClick={() => close(true)}>
                  {t('Pause group review')}
                </button>
              )}
              <button type="button" onClick={finish}>
                {interrupted
                  ? t('Resume group review')
                  : locked && (!preview || ready.length)
                    ? t('Discard remaining changes')
                    : submitted
                      ? t('Done')
                      : t('Cancel')}
              </button>
            </>
          )}
        </div>
      </section>
      <CopyTable
        key={preview ? 'review' : 'edit'}
        rows={selected}
        input={input}
        preview={preview}
        outcomes={outcomes}
        override={override}
        locked={locked || task.busy}
      />
    </div>
  );
}
