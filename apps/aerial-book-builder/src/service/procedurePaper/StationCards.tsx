import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import type { ProcedureResponse } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { LeanPrint } from '../LeanShared';
import { verifyPrintedCode } from '../procedureFeedback/paper';
import { displayedProcedure } from '../procedureWork';
import { CardSize, QrFaces, type CutSize } from './QrFaces';
import { stationAllowed } from './stationAllowed';

type Source = { detail: ProcedureResponse; language: string };

export function StationFaces({ detail, language, size }: Source & { size: CutSize }) {
  if (!stationAllowed(detail)) return null;
  const { content, selected, grid } = detail;
  const { title } = displayedProcedure(content, language);
  return (
    <QrFaces
      cards={content.paper?.cards}
      size={size}
      code={'SOP/' + content.procedure_id}
      grid={grid}
      footer={(passed) =>
        passed
          ? 'Show this side only after a saved pass. Reset it before the next check.'
          : 'Keep this side out for unfinished or failed checks. Report problems to a supervisor.'
      }
    >
      <h3>
        <bdi>{title}</bdi>
      </h3>
      <p>
        <b>{content.station}</b>
      </p>
      <p>
        {content.procedure_id} · Revision {selected.revision}
      </p>
      {content.operation && <p>{content.operation}</p>}
      <p>Scan for the current approval. Check the revision before use.</p>
    </QrFaces>
  );
}

export function StationCards({
  owner,
  detail,
  language,
  verify,
  close,
}: Source & {
  owner: LeanOwner;
  verify: (signal: AbortSignal) => Promise<void>;
  close: () => void;
}) {
  const t = useUiText();
  const [size, change] = useState<CutSize>('large');
  const faces = <StationFaces detail={detail} language={language} size={size} />;
  return (
    <div className="lean-stack">
      <div className="lean-line">
        <h3>{t('Two-sided station QR card')}</h3>
        <button type="button" onClick={close}>
          {t('Back to print preview')}
        </button>
      </div>
      <div className="lean-toolbar">
        <CardSize size={size} change={change} />
        <LeanPrint
          owner={owner}
          verify={async (signal) => {
            await verify(signal);
            signal.throwIfAborted();
            await verifyPrintedCode('SOP/' + detail.content.procedure_id, detail.grid);
          }}
        >
          {faces}
        </LeanPrint>
      </div>
      <p className="lean-note">
        {t(
          'Use Letter paper at 100% in color, print both sides and flip on the long edge. Start with the pending side out. A scan opens the latest approval. It does not record work. For an assigned check, print its card in Track tasks.',
        )}
      </p>
      <div className="lean-preview">{faces}</div>
    </div>
  );
}
