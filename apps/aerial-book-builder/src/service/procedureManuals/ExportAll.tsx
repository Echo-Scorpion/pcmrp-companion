import { useUiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { useRef, useState } from 'react';
import { lean, type LeanOwner } from '../leanClient';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import { useLeanData, useLeanTask } from '../leanHooks';
import { download } from '../skillsEvidence/certificate';
import { archivePort, readCatalog } from '../procedureLibrary/libraryClient';
import { exportProcedures, maxArchiveProcedures } from '../procedureLibrary/archive';
import {
  archiveMessage,
  canCancelArchive,
  type ArchiveStatus,
} from '../procedureLibrary/archiveStatus';
import { approvedCsv, approvedPdfCsv, verifyLibrary } from './indexExport';

export default function ExportAll({ owner, close }: { owner: LeanOwner; close: () => void }) {
  const t = useUiText();
  const task = useLeanTask();
  const [privateCsv, confirm] = useState(false);
  const directory = useLeanData(
    owner,
    readCatalog,
    { search: '', complete: true },
    owner.supervise,
  );
  const [progress, tell] = useState<ArchiveStatus>();
  const active = useRef<AbortController | null>(null);
  const rows = directory.data?.rows ?? [];
  const tooManyForZip = rows.length > maxArchiveProcedures;
  if (!owner.supervise) return null;

  const canInclude = !!owner.manageProcedures && owner.supervise && !directory.data?.governed;
  function save(kind: 'zip' | 'csv' | 'links') {
    if (task.busy || !rows.length || !owner.valid()) return;
    if (kind === 'zip' && tooManyForZip) return;
    if (kind === 'links' && (!canInclude || !privateCsv)) return;
    confirm(false);
    tell({ kind: 'library' });
    void task.run<ArchiveStatus>(async (outer) => {
      const controller = new AbortController();
      active.current = controller;
      const signal = AbortSignal.any([outer, controller.signal]);
      async function reread() {
        const result = await readCatalog(owner, { search: '', complete: true }, signal);
        signal.throwIfAborted();
        if (
          !owner.valid() ||
          !owner.supervise ||
          (kind === 'links' && (!owner.manageProcedures || result.governed))
        )
          throw new UiFailure('Reopen Procedures to check your access.');
        return result.rows;
      }
      try {
        const current = await reread();
        verifyLibrary(rows, current);
        if (kind === 'links') {
          const csv = await approvedPdfCsv(
            current,
            (row) => lean.sopPosts(owner, { procedure_id: row.procedure_id }, signal),
            reread,
            signal,
            () => canInclude && owner.valid(),
            (done) => tell({ kind: 'links', current: done, total: current.length }),
          );
          signal.throwIfAborted();
          if (!owner.valid() || !canInclude)
            throw new UiFailure('Reopen Procedures to check your access.');
          download(
            new Blob([csv], { type: 'text/csv;charset=utf-8' }),
            'Private_procedure_PDF_links.csv',
          );
          return { kind: 'private' };
        }
        if (kind === 'csv') {
          download(
            new Blob([approvedCsv(current)], { type: 'text/csv;charset=utf-8' }),
            'Approved_procedures.csv',
          );
          return { kind: 'csv', total: current.length };
        }
        const saved = await exportProcedures(
          current,
          archivePort(owner, signal),
          signal,
          tell,
          reread,
        );
        return saved ? { kind: 'zip', total: current.length } : { kind: 'dismissed' };
      } catch (error) {
        if (controller.signal.aborted) return { kind: 'aborted' };
        throw error;
      } finally {
        active.current = null;
      }
    }, tell);
  }

  return (
    <>
      <LeanHeading
        title={t('Export all approved procedures')}
        back={task.busy ? undefined : close}
      />
      <section className="lean-body lean-stack">
        {!directory.data ? (
          <LeanLoading {...directory} />
        ) : (
          <>
            <h3>
              {rows.length} {t('approved procedures across all folders')}
            </h3>
            <p>
              {t(
                'This includes the current approved revision of each instruction you can access. Search and folder filters do not apply. Drafts and earlier revisions stay in Companion.',
              )}
            </p>
            <p>
              {t(
                'The ZIP includes the index, revision data, media, Word copies in each language and published manuals. Manuals require Documents supervisor access and a current original. A held or unavailable manual or a change in holds stops the ZIP. Other held instructions carry a stop-work warning.',
              )}
            </p>
            <p>
              {t(
                'The CSV lists the current and revision codes you can enter in Procedures. It contains no original files.',
              )}
            </p>
            <p>
              {t(
                'Keep exports in an approved location. Check the live revision and holds before use.',
              )}
            </p>
            {tooManyForZip && (
              <p className="lean-alert" role="status">
                {t('Save complete ZIP')} · {t('Choose between one and 10,000 approved procedures.')}
              </p>
            )}
            <div className="lean-actions">
              <button
                type="button"
                className="lean-primary"
                disabled={task.busy || !rows.length || tooManyForZip}
                onClick={() => save('zip')}
              >
                {t('Save complete ZIP')}
              </button>
              <button
                type="button"
                disabled={task.busy || !rows.length}
                onClick={() => save('csv')}
              >
                {t('Download CSV index')}
              </button>
              <button
                type="button"
                disabled={task.busy}
                onClick={() => {
                  task.clearError();
                  tell(undefined);
                  confirm(false);
                  directory.reload();
                }}
              >
                {t('Refresh list')}
              </button>
            </div>
            {canInclude && (
              <details
                className="lean-panel"
                onToggle={(event) => {
                  if (!event.currentTarget.open) confirm(false);
                }}
              >
                <summary>{t('Existing visitor PDF links')}</summary>
                <p>
                  {t(
                    'Only currently shared, printable revisions can have links. A link can give a visitor access. Passwords are never included. Leave this off for a general index.',
                  )}
                </p>
                <label className="lean-check">
                  <input
                    type="checkbox"
                    disabled={task.busy}
                    checked={privateCsv}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  {t('I can keep this CSV and its visitor links private.')}
                </label>
                <button
                  type="button"
                  disabled={!privateCsv || task.busy || !rows.length}
                  onClick={() => save('links')}
                >
                  {t('Download CSV with live PDFs')}
                </button>
              </details>
            )}
            {task.error ? (
              <LeanProblem message={task.error} />
            ) : (
              progress && <p role="status">{archiveMessage(progress, t)}</p>
            )}
            {task.busy && canCancelArchive(progress) && (
              <button type="button" onClick={() => active.current?.abort()}>
                {t('Cancel export')}
              </button>
            )}
          </>
        )}
      </section>
    </>
  );
}
