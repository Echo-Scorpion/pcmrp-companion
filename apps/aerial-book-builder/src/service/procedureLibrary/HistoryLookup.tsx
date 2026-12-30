import { useState } from 'react';
import { useUiText } from '../interfaceLanguage';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import { ProcedureHistory } from '../ProcedureReview';

type Props = { id: string; owner: LeanOwner; back: () => void; open: (revision?: string) => void };

export function HistoryLookup({ id, owner, back, open }: Props) {
  const t = useUiText();
  const [offset, page] = useState(0);
  const result = useLeanData(owner, lean.procedure, { procedure_id: id, history_offset: offset });
  const detail = result.data;
  return (
    <>
      <LeanHeading title={t('Revision history and comparison')} back={back}>
        <button type="button" onClick={result.reload}>
          {t('Refresh')}
        </button>
      </LeanHeading>
      <div className="lean-body lean-stack">
        {!detail ? (
          <LeanLoading {...result} />
        ) : detail.selected.procedure_id !== id ||
          detail.content.procedure_id !== id ||
          detail.selected.status !== 'approved' ||
          detail.current?.procedure_id !== id ||
          detail.current.status !== 'approved' ||
          detail.current.revision !== detail.selected.revision ||
          detail.history.some((item) => item.procedure_id !== id) ? (
          <LeanProblem
            message={t(
              'This code does not point to an approved instruction. Check the label with a supervisor.',
            )}
          />
        ) : (
          <>
            <h2>
              {id} · {detail.selected.title}
            </h2>
            <button type="button" onClick={() => open()}>
              {t('Open current station instruction')}
            </button>
            <ProcedureHistory
              expanded
              owner={owner}
              detail={detail}
              offset={offset}
              page={page}
              open={open}
            />
          </>
        )}
      </div>
    </>
  );
}
