import { ArrowLeft, ArrowRight, Download, FileText, RefreshCw, X } from 'lucide-react';
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import type { PdfPreviewLabels } from '../DrawingPreview';
import type { SopApprovalPdfs, SopApprovalPdfItem } from '../generated/types.gen';
import { useUiLanguage, useUiText, type UiKey, type UiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { LeanLoading, LeanProblem } from '../LeanShared';
import type { LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { leanDateTime } from '../leanValues';
import { languageNameIn } from '../procedureWork';
import { ProtectedDownload } from '../procedureCopies/ProtectedDownload';
import { approval, preview, saveApproval } from './client';
import { choices } from './choices';
import { MediaFile, OriginalFile } from './Files';
import '../drawingLibrary.css';
import '../procedureCopies/copies.css';
import './approval.css';

const Preview = lazy(() => import('../DrawingPreview'));
type Props = { owner: LeanOwner; procedureId: string; revision: string };
type RecordProps = { owner: LeanOwner; record: SopApprovalPdfs };

function labels(t: UiText): PdfPreviewLabels {
  return {
    preview: t('PDF preview'),
    previous: t('Previous PDF page'),
    next: t('Next PDF page'),
    zoomOut: t('Zoom out'),
    zoomIn: t('Zoom in'),
    fit: t('Fit PDF to width'),
    sheet: t('PDF sheet'),
    current: (page, total) => formatUi(t('Page {page} of {total}'), { page, total }),
    page: (number) => formatUi(t('page {number}'), { number }),
    fileError: t('Could not display this PDF. Save the audit PDF to read it.'),
    pageError: t('Could not display this page. Save the audit PDF to read it.'),
  };
}

function savedFile(item: SopApprovalPdfItem) {
  return item.language + '/' + item.volume;
}

function RecordFile({
  owner,
  record,
  item,
  busy,
  run,
  error,
}: RecordProps & {
  item: SopApprovalPdfItem;
  busy: boolean;
  run: ReturnType<typeof useLeanTask>['run'];
  error: string;
}) {
  const t = useUiText();
  const language = useUiLanguage();
  const view = useLeanData(owner, preview, { record, item });
  const [message, report] = useState<UiKey>();
  function save(password?: string) {
    report(undefined);
    void run((signal) => saveApproval(owner, record, item, signal, password), report);
  }
  return (
    <>
      <div className="sop-copy-reader">
        {error ? (
          <LeanProblem message={error} />
        ) : !view.data ? (
          <LeanLoading {...view} />
        ) : (
          <Suspense fallback={<p role="status">{t('Opening PDF…')}</p>}>
            <Preview
              kind="PDF"
              encoded={view.data}
              labels={labels(t)}
              capture={null}
              filename={
                record.procedure_id +
                ' · ' +
                t('Revision') +
                ' ' +
                record.revision +
                ' · ' +
                item.language +
                ' · ' +
                item.volume +
                '.pdf'
              }
            />
          </Suspense>
        )}
      </div>
      <footer className="lean-actions">
        <span role="status">
          {message && !error
            ? t(message)
            : t('Audit only. Use the current station instruction for work.')}
        </span>
        <button
          type="button"
          className="lean-primary"
          disabled={busy || !view.data || !!error}
          onClick={() => save()}
        >
          <Download size={16} aria-hidden />
          {busy ? t('Saving audit PDF…') : t('Save audit PDF')}
        </button>
        <ProtectedDownload
          label={
            record.procedure_id +
            ' · ' +
            t('Revision') +
            ' ' +
            record.revision +
            ' · ' +
            fileLabel(record.items, item, language, t)
          }
          disabled={busy || !view.data || !!error}
          reference
          save={save}
        />
      </footer>
    </>
  );
}

function fileLabel(
  files: SopApprovalPdfItem[],
  item: SopApprovalPdfItem,
  language: string,
  t: UiText,
) {
  const name = languageNameIn(item.language, language);
  const total = files.filter((entry) => entry.language === item.language).length;
  return total === 1
    ? name
    : formatUi(t('{language} · Part {part} of {total}'), {
        language: name,
        part: item.volume,
        total,
      });
}

function HistoryDialog({
  owner,
  procedureId,
  revision: first,
  close,
}: Props & { close: () => void }) {
  const panel = useRef<HTMLDialogElement>(null);
  const language = useUiLanguage();
  const t = useUiText();
  const [revision, go] = useState(first);
  const [choice, select] = useState('');
  const [extra, inspect] = useState('');
  const view = useLeanData(owner, approval, { procedure_id: procedureId, revision });
  const task = useLeanTask();
  const record = view.data;
  const item =
    record?.items.find((file) => savedFile(file) === choice) ??
    record?.items.find((file) => file.language === language) ??
    record?.items[0];
  const entries = record ? choices(record, item?.language ?? language, !!owner.documents, t) : [];
  const attachment = entries.find((entry) => entry.key === extra);
  useLayoutEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  function visit(to: string) {
    task.clearError();
    inspect('');
    if (revision === to) view.reload();
    else go(to);
  }
  return (
    <dialog
      ref={panel}
      className="sop-copy-review sop-approval-dialog"
      aria-label={t('Approval PDF')}
      onCancel={(event) => {
        event.preventDefault();
        if (!task.busy) close();
      }}
    >
      <header className="lean-stack tight">
        <div className="lean-line">
          <h3>
            {procedureId} · {t('Revision')} {revision}
          </h3>
          <div className="lean-actions">
            <button type="button" onClick={() => visit(revision)} disabled={task.busy}>
              <RefreshCw size={16} aria-hidden />
              {t('Refresh')}
            </button>
            <button type="button" onClick={close} disabled={task.busy}>
              <X size={16} aria-hidden />
              {t('Close')}
            </button>
          </div>
        </div>
        {record && (
          <>
            <div className="lean-line" aria-live="polite">
              <span>
                {t('Final approval')} ·{' '}
                {record.approved_by && (
                  <>
                    <bdi>{record.approved_by}</bdi> ·{' '}
                  </>
                )}
                {leanDateTime(record.approved_at)}
              </span>
              <strong
                className="sop-copy-status"
                data-action={
                  record.state.archived || record.state.held || record.state.current !== revision
                }
              >
                {record.state.archived
                  ? t('Archived procedure')
                  : record.state.held
                    ? t('Procedure on hold')
                    : formatUi(t('Current revision {revision}'), {
                        revision: record.state.current!,
                      })}
              </strong>
            </div>
            <div className="lean-line">
              <div className="lean-actions">
                <button
                  type="button"
                  disabled={task.busy || !record.previous_revision}
                  onClick={() => visit(record.previous_revision!)}
                >
                  <ArrowLeft size={16} aria-hidden />
                  {t('Earlier approval')}
                </button>
                <button
                  type="button"
                  disabled={task.busy || !record.next_revision}
                  onClick={() => visit(record.next_revision!)}
                >
                  {t('Later approval')}
                  <ArrowRight size={16} aria-hidden />
                </button>
              </div>
              {(item || entries.length > 0) && (
                <label>
                  {t('Approval file')}
                  <select
                    value={attachment?.key ?? (item ? savedFile(item) : '')}
                    disabled={task.busy || (record.items.length === 1 && !entries.length)}
                    onChange={(event) => {
                      task.clearError();
                      const next = event.currentTarget.value;
                      if (entries.some((entry) => entry.key === next)) inspect(next);
                      else {
                        inspect('');
                        select(next);
                      }
                    }}
                  >
                    {!item && <option value="">{t('Approval PDF')}</option>}
                    {record.items.map((file) => (
                      <option key={savedFile(file)} value={savedFile(file)}>
                        {fileLabel(record.items, file, language, t)}
                      </option>
                    ))}
                    {entries.length > 0 && (
                      <optgroup label={t('Originals and media')}>
                        {entries.map((entry) => (
                          <option key={entry.key} value={entry.key}>
                            {entry.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </label>
              )}
            </div>
          </>
        )}
      </header>
      {!record ? (
        <LeanLoading {...view} />
      ) : attachment?.type === 'media' ? (
        <MediaFile
          key={attachment.key}
          owner={owner}
          record={record}
          media={attachment.media}
          label={attachment.label}
          language={item?.language ?? language}
        />
      ) : attachment?.type === 'document' ? (
        <OriginalFile
          key={attachment.key}
          owner={owner}
          selection={{ record, step: attachment.step, source: attachment.source }}
          task={task}
          labels={labels(t)}
        />
      ) : !item ? (
        <p role="status" className="lean-note">
          {t('This approval predates saved PDFs. Its signature is still in revision history.')}
        </p>
      ) : (
        <RecordFile
          key={revision + '-' + savedFile(item)}
          owner={owner}
          record={record}
          item={item}
          busy={task.busy}
          run={task.run}
          error={task.error}
        />
      )}
    </dialog>
  );
}

export function ApprovalPdf(props: Props) {
  const t = useUiText();
  const [show, open] = useState(false);
  if (!props.owner.supervise || !props.owner.procedures) return null;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={formatUi(t('Approval PDF for revision {revision}'), {
          revision: props.revision,
        })}
        onClick={() => open(true)}
      >
        <FileText size={16} aria-hidden />
        {t('Approval PDF')}
      </button>
      {show && <HistoryDialog {...props} close={() => open(false)} />}
    </>
  );
}
