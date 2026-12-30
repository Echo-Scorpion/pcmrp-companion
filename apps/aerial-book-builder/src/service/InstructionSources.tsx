import { useUiText } from './interfaceLanguage';
import { lazy, Suspense, useState } from 'react';
import type { ProcedureResponse, SopDocumentSource } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { sourceWarning } from './instructionSourceTools';
import { approvedManual } from './procedureManuals/manual';

const Original = lazy(() => import('./InstructionSourcePreview'));
const Manual = lazy(() => import('./procedureManuals/ManualReader'));

export function SourceReference({ source }: { source: SopDocumentSource }) {
  const t = useUiText();
  return (
    <div className="lean-stack tight">
      <strong>
        {source.code} {t('· Revision')} {source.revision} ·{' '}
        {source.manual ? t('Full manual for authorized readers') : t('Page') + ' ' + source.page}
      </strong>
      {source.detail && <span>{source.detail}</span>}
      <small style={{ overflowWrap: 'anywhere' }}>SHA-256 · {source.sha256}</small>
    </div>
  );
}

export function InstructionSources({
  owner,
  detail,
}: {
  owner: LeanOwner;
  detail: ProcedureResponse;
}) {
  const t = useUiText();
  const [opened, open] = useState<number>();
  if (owner.documents && approvedManual(detail))
    return (
      <Suspense fallback={<p role="status">{t('Preparing the manual…')}</p>}>
        <Manual
          key={detail.selected.procedure_id + '/' + detail.selected.revision}
          owner={owner}
          detail={detail}
        />
      </Suspense>
    );
  if (!owner.supervise) return null;
  if (detail.source_review_required)
    return (
      <p className="lean-caution">
        {t(
          'A Procedures supervisor with Documents access must review the references before approval.',
        )}
      </p>
    );
  if (!owner.documents || !detail.content.steps.some((step) => step.document_source)) return null;
  return (
    <section className="lean-panel lean-stack" aria-label={t('Controlled document sources')}>
      <h3>{t('Controlled document sources')}</h3>
      {detail.content.steps.map((step, i) => {
        const source = step.document_source;
        if (!source) return null;
        const status = detail.source_status?.find((row) => row.step === i + 1);
        const warning = status
          ? sourceWarning(status, t)
          : t('Refresh to verify the document status.');
        return (
          <div className="lean-stack" key={i}>
            <div className="lean-line">
              <strong>
                {t('Step')} {i + 1} · {step.title}
              </strong>
              <button
                type="button"
                aria-expanded={opened === i}
                onClick={() => open(opened === i ? undefined : i)}
              >
                {opened === i
                  ? t('Close original')
                  : source.manual
                    ? t('Review full manual')
                    : t('View saved page')}
              </button>
            </div>
            <SourceReference source={source} />
            {warning && (
              <p className="lean-caution" role="status">
                {warning}{' '}
                {t('Check the saved page and update the reference before approving a new edition.')}
              </p>
            )}
            {opened === i && (
              <Suspense fallback={<p role="status">{t('Opening original…')}</p>}>
                <Original owner={owner} selection={source} pinned />
              </Suspense>
            )}
          </div>
        );
      })}
    </section>
  );
}
