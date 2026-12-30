import { useUiText, type UiKey } from './interfaceLanguage';
import { UiFailure } from './interfaceLanguage/issue';
import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import { controlledClient, verifyOutput } from './controlledClient';
import type { SopDocumentSource } from './generated/types.gen';
import { LeanLoading, LeanProblem } from './LeanShared';
import { useLeanData } from './leanHooks';
import type { LeanOwner } from './leanClient';
import { matchesSource, sourceAt } from './instructionSourceTools';
import { inlineLimit } from './controlledMedia/formats';
import { wordMime } from './procedureManuals/manual';
import type { DrawingReadingPosition } from './DrawingPreview';
import './controlled.css';
import './drawingLibrary.css';

const Drawing = lazy(() => import('./DrawingPreview'));
const Picture = lazy(() =>
  import('./ControlledOutput').then(({ OriginalPreview }) => ({ default: OriginalPreview })),
);
type RecordKey = Pick<SopDocumentSource, 'code' | 'revision'>;
type Selection = RecordKey & { saved?: SopDocumentSource };

async function load(owner: LeanOwner, query: Selection, signal: AbortSignal) {
  if (!owner.supervise || !owner.documents || !owner.valid())
    throw new UiFailure('Check access to Documents.');
  const api = controlledClient('documents', owner.context, owner.lost);
  const detail = await api.read({ code: query.code, revision: query.revision }, signal);
  if (query.saved && !matchesSource(query.saved, detail))
    throw new UiFailure('The original does not match the saved reference.');
  if (!query.saved && detail.publication.status !== 'current')
    throw new UiFailure('The approval changed. Choose the current revision.');
  if (!owner.valid()) throw new UiFailure('Access changed. Reopen the instruction.');
  const original = await api.original(detail, signal);
  if (!owner.valid()) throw new UiFailure('Access changed. Reopen the instruction.');
  await verifyOutput(api, detail, signal, () => {
    throw new UiFailure('The approval changed. Choose the current revision.');
  });
  if (!owner.valid() || !owner.documents || !owner.supervise)
    throw new UiFailure('Access changed. Reopen the instruction.');
  return { detail, original };
}

type Props = { owner: LeanOwner } & (
  | { pinned: true; selection: SopDocumentSource }
  | {
      pinned?: false;
      selection: RecordKey;
      choose: (source: SopDocumentSource) => void;
      allowManual?: boolean;
    }
);

export default function InstructionSourcePreview(props: Props) {
  const t = useUiText();
  const { owner, selection } = props;
  const query = {
    code: selection.code,
    revision: selection.revision,
    saved: props.pinned ? props.selection : undefined,
  };
  const result = useLeanData(owner, load, query, !!owner.documents && owner.supervise);
  const capture = useRef<() => DrawingReadingPosition>(null);
  const [page, setPage] = useState(0);
  const [description, edit] = useState('');
  const [problem, report] = useState<UiKey | ''>('');
  const pages = result.data?.detail.definition.pages;
  const displayed = useCallback(
    (n: number, total: number) => {
      setPage(total === pages ? n : 0);
      report(total === pages ? '' : 'The page count differs from the approved original.');
    },
    [pages],
  );
  if (!owner.supervise || !owner.documents) return null;
  if (!result.data) return <LeanLoading {...result} />;
  const { detail, original } = result.data;
  const p = detail.publication;
  const pdf = original.file.media_type === 'application/pdf';
  const number = props.pinned ? props.selection.page : 1;
  const title = p.code + ' · ' + t('Rev') + ' ' + p.label + ' · ' + p.title;
  function choose(manual = false) {
    if (props.pinned || !owner.valid()) return;
    if (!page || (pdf && capture.current?.().page !== page)) {
      report('Wait for this page to finish opening.');
      return;
    }
    try {
      const saved = sourceAt(detail, manual ? 1 : page, manual ? '' : description);
      props.choose(manual ? { ...saved, manual: true } : saved);
    } catch (error) {
      report(
        error instanceof UiFailure
          ? error.label
          : 'Check the current revision and the page before saving.',
      );
    }
  }
  return (
    <section className="lean-stack" aria-label={t('Approved document page')}>
      <strong>{title}</strong>
      {p.status !== 'current' && (
        <p className="lean-caution" role="status">
          {t('Historical original ·')} {t(p.status)}
          {t('. Check the latest approval before updating the instruction.')}
        </p>
      )}
      <Suspense fallback={<p role="status">{t('Opening page…')}</p>}>
        {pdf ? (
          <div className="cd-preview">
            <Drawing
              encoded={original.encoded}
              filename={title}
              reading={{ page: number, zoom: 1, top: 0, left: 0 }}
              capture={capture}
              onPageRendered={displayed}
            />
          </div>
        ) : (
          <Picture
            context={owner.context}
            encoded={original.encoded}
            title={title}
            type={original.file.media_type}
            blob={original.blob}
            onPageRendered={displayed}
          />
        )}
      </Suspense>
      {!props.pinned && (
        <>
          <label>
            {t('Drawing detail or callout (optional)')}
            <input
              value={description}
              onChange={(e) => edit(e.target.value)}
              aria-invalid={Array.from(description.trim()).length > 120 || undefined}
              placeholder={t('Detail B, left edge')}
            />
          </label>
          <div className="lean-actions">
            <button type="button" disabled={!page} onClick={() => choose()}>
              {page ? t('Link page') + ' ' + page : t('Opening page…')}
            </button>
          </div>
          {props.allowManual &&
            p.kind === 'sop' &&
            pdf &&
            original.file.byte_length > inlineLimit && (
              <p className="lean-note">
                {t('Staff manuals can be up to 8 MiB. You can link a page for supervisors.')}
              </p>
            )}
          {props.allowManual &&
            p.kind === 'sop' &&
            original.file.byte_length <= inlineLimit &&
            (pdf || original.file.media_type === wordMime) && (
              <div className="lean-note lean-stack tight">
                <p>
                  {t(
                    'Link the whole manual to this single step. After approval, readers with access to both Procedures and Documents can view the original from the current instruction. A page reference alone stays private to supervisors.',
                  )}
                </p>
                <button type="button" disabled={!page} onClick={() => choose(true)}>
                  {t('Include full manual for review')}
                </button>
              </div>
            )}
        </>
      )}
      <LeanProblem message={problem ? t(problem) : ''} />
    </section>
  );
}
