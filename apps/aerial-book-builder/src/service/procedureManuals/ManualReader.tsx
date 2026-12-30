import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { controlledClient } from '../controlledClient';
import { OriginalPreview } from '../ControlledOutput';
import type { ProcedureResponse, SopLink } from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanLoading } from '../LeanShared';
import { StaffManualLink } from './StaffManualLink';
import { approvedManual, changedManual, type ManualReference } from './manual';
import { readManual } from './reader';
import '../controlled.css';

async function load(
  owner: LeanOwner,
  { source, link }: { source: ManualReference; link: SopLink },
  signal: AbortSignal,
) {
  const documents = controlledClient('documents', owner.context, owner.lost);
  return readManual(
    source,
    {
      valid: () => !!owner.documents && owner.procedures && owner.valid(),
      procedure: async () => {
        const detail = await lean.procedure(owner, link, signal);
        if (
          detail.selected.procedure_id !== link.procedure_id ||
          detail.selected.revision !== link.revision
        )
          throw Error(changedManual);
        return detail;
      },
      document: () => documents.read({ code: source.code, revision: source.revision }, signal),
      original: (detail) => documents.original(detail, signal),
    },
    signal,
  );
}

type Props = { owner: LeanOwner; detail: ProcedureResponse };
function OpenManual({ owner, detail, source }: Props & { source: ManualReference }) {
  const { procedure_id, revision } = detail.selected;
  const result = useLeanData(owner, load, { source, link: { procedure_id, revision } });
  return result.data ? (
    <OriginalPreview
      context={owner.context}
      type={result.data.file.media_type}
      encoded={result.data.encoded}
      title={detail.content.title}
    />
  ) : (
    <LeanLoading {...result} />
  );
}
export default function ManualReader({ owner, detail }: Props) {
  const t = useUiText();
  const [expanded, show] = useState(false);
  const source = approvedManual(detail);
  if (!source || !owner.documents) return null;
  return (
    <section className="lean-panel lean-stack" aria-label={t('Approved manual')}>
      <div className="lean-line">
        <strong>
          {t('Approved manual ·')} {source.code} {t('· Revision')} {source.revision}
        </strong>
        <button type="button" aria-expanded={expanded} onClick={() => show(!expanded)}>
          {expanded ? t('Close manual') : t('Open approved manual')}
        </button>
      </div>
      <StaffManualLink detail={detail} />
      {expanded && <OpenManual owner={owner} detail={detail} source={source} />}
    </section>
  );
}
