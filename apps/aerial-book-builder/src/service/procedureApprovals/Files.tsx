import { Download } from 'lucide-react';
import { lazy, Suspense } from 'react';
import type { PdfPreviewLabels } from '../DrawingPreview';
import type { SopApprovalPdfs, SopMedia } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { LeanLoading, LeanProblem } from '../LeanShared';
import type { LeanOwner } from '../leanClient';
import { useLeanData, type useLeanTask } from '../leanHooks';
import { extended } from '../controlledMedia/formats';
import { wordMime } from '../procedureManuals/manual';
import { previewMedia } from './client';
import { originalPreview, saveOriginal, type OriginalSelection } from './originals';

const Preview = lazy(() => import('../DrawingPreview'));
const ExtraPreview = lazy(() => import('../controlledMedia/FilePreview'));
const WordPreview = lazy(() => import('../procedureManuals/WordPreview'));
const Attachment = lazy(() =>
  import('../SopMedia').then(({ Attachment }) => ({ default: Attachment })),
);

export function MediaFile({
  owner,
  record,
  media,
  label,
  language,
}: {
  owner: LeanOwner;
  record: SopApprovalPdfs;
  media: SopMedia;
  label: string;
  language: string;
}) {
  const t = useUiText();
  const view = useLeanData(owner, previewMedia, { record, media });
  return (
    <>
      <div className="sop-copy-reader sop-audit-media">
        {view.data ? (
          <Suspense fallback={<p role="status">{t('Opening page…')}</p>}>
            <figure>
              <Attachment
                owner={owner}
                file={view.data}
                media={media}
                language={language}
                zoom={false}
              />
              <figcaption>{label}</figcaption>
            </figure>
          </Suspense>
        ) : (
          <LeanLoading {...view} />
        )}
      </div>
      <footer className="lean-actions">
        <span role="status">{t('Audit only. Use the current station instruction for work.')}</span>
      </footer>
    </>
  );
}

export function OriginalFile({
  owner,
  selection,
  task,
  labels,
}: {
  owner: LeanOwner;
  selection: OriginalSelection;
  task: ReturnType<typeof useLeanTask>;
  labels: PdfPreviewLabels;
}) {
  const t = useUiText();
  const view = useLeanData(owner, originalPreview, selection, !!owner.documents && owner.supervise);
  const opened = !task.error ? view.data : undefined;
  const source = selection.source;
  const pub = opened?.detail.publication;
  const title = pub ? pub.code + ' · ' + t('Rev') + ' ' + pub.label + ' · ' + pub.title : '';
  const type = opened?.original.file.media_type;
  const error = t('Could not display this original. Download the original to inspect the file.');
  return (
    <>
      <div className="sop-copy-reader sop-audit-document">
        {task.error ? (
          <LeanProblem message={task.error} />
        ) : !opened || !pub ? (
          <LeanLoading {...view} />
        ) : (
          <Suspense fallback={<p role="status">{t('Opening page…')}</p>}>
            <div className="lean-line">
              <span>
                <bdi>{title}</bdi>
                {source.detail && (
                  <>
                    {' '}
                    · <bdi>{source.detail}</bdi>
                  </>
                )}
              </span>
              {pub.status !== 'current' && (
                <strong className="lean-caution">
                  {t('Historical original ·')} {t(pub.status)}
                </strong>
              )}
            </div>
            {type === wordMime ? (
              <div className="sop-audit-word">
                <WordPreview
                  context={owner.context}
                  encoded={opened.original.encoded}
                  title={title}
                />
              </div>
            ) : type === 'application/pdf' ? (
              <Preview
                encoded={opened.original.encoded}
                filename={title}
                kind="PDF"
                capture={null}
                reading={{ page: source.page, zoom: 1, top: 0, left: 0 }}
                labels={{ ...labels, fileError: error, pageError: error }}
              />
            ) : type && extended(type) ? (
              <ExtraPreview
                type={type}
                blob={opened.original.blob}
                encoded={opened.original.encoded}
                title={title}
              />
            ) : (
              <img alt={title} src={'data:' + type + ';base64,' + opened.original.encoded} />
            )}
          </Suspense>
        )}
      </div>
      <footer className="lean-actions">
        <span role="status">{t('Audit only. Use the current station instruction for work.')}</span>
        <button
          className="lean-primary"
          type="button"
          disabled={!opened || task.busy}
          onClick={() => {
            if (opened)
              void task.run(
                (signal) => saveOriginal(owner, selection, opened, signal),
                () => {},
              );
          }}
        >
          <Download size={16} aria-hidden />
          {type === wordMime ? t('Download original DOCX') : t('Download original')}
        </button>
      </footer>
    </>
  );
}
