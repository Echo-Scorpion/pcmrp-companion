import { lazy, Suspense, useState } from 'react';
import { controlledClient } from '../controlledClient';
import type { SkillsManual } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { LeanLoading } from '../LeanShared';
import type { LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { readOriginal } from './reference';
import '../controlled.css';

const Preview = lazy(() =>
  import('../ControlledOutput').then((m) => ({ default: m.OriginalPreview })),
);

type Props = { owner: LeanOwner; manual: SkillsManual; onRead?: (manual: SkillsManual) => void };

async function open(owner: LeanOwner, manual: SkillsManual, signal: AbortSignal) {
  const { code, revision } = manual;
  const documents = controlledClient('documents', owner.context, owner.lost);
  return readOriginal(
    manual,
    {
      valid: () => !!owner.documents && owner.valid(),
      read: () => documents.read({ code, revision }, signal),
      original: (detail) => documents.original(detail, signal),
    },
    signal,
  );
}

function FilePreview({ owner, manual, onRead }: Props) {
  const view = useLeanData(owner, open, manual, !!owner.documents);
  const t = useUiText();
  if (!view.data) return <LeanLoading {...view} />;
  const { encoded, title, file } = view.data;
  return (
    <Suspense fallback={<p role="status">{t('Approved document')}…</p>}>
      <Preview
        encoded={encoded}
        blob={view.data.blob}
        title={title}
        type={file.media_type}
        context={owner.context}
        onPageRendered={onRead ? () => onRead(manual) : undefined}
      />
    </Suspense>
  );
}

export function ManagedOriginal(props: Props) {
  const [expanded, show] = useState(false);
  const t = useUiText();
  const { owner, manual } = props;
  if (!owner.documents)
    return <p className="lean-caution">{t('You need Documents access to view this file.')}</p>;
  return (
    <div className="lean-stack tight">
      <div className="lean-actions">
        <strong>
          {t('Approved document')} · {manual.code} · {t('Rev')} {manual.revision}
        </strong>
        <button type="button" aria-expanded={expanded} onClick={() => show(!expanded)}>
          {expanded ? t('Close document') : t('Open approved document')}
        </button>
      </div>
      {expanded && <FilePreview {...props} />}
    </div>
  );
}
