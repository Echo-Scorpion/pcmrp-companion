import { useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import { useUiText } from '../interfaceLanguage';
import type { BatchRow, BatchResult } from './batch';
import { displayChange } from './batchDetails';

const pageSize = 25;

export function BatchResults({
  preview,
  outcomes,
}: {
  preview: BatchRow[];
  outcomes: ReadonlyMap<string, BatchResult>;
}) {
  const t = useUiText();
  const [at, move] = useState(0);
  const [onlySkipped, setOnlySkipped] = useState(false);
  const exceptions = preview.filter(
    (item) => !item.ready || outcomes.get(item.row.procedure_id)?.submitted === false,
  );
  const rows = onlySkipped ? exceptions : preview;
  const offset = at >= rows.length ? 0 : at;
  const pages = Array.from({ length: Math.ceil(rows.length / pageSize) }, (_, n) => n * pageSize);
  return (
    <>
      {preview.length > pageSize && (
        <div className="lean-actions">
          <label>
            {t('Revisions to display')}
            <select value={offset} onChange={(e) => move(Number(e.target.value))}>
              {pages.map((start) => (
                <option key={start} value={start}>
                  {start + 1}–{Math.min(rows.length, start + pageSize)} ·{' '}
                  {rows[start].row.procedure_id}
                </option>
              ))}
            </select>
          </label>
          {!!exceptions.length && (
            <label className="lean-check">
              <input
                type="checkbox"
                checked={onlySkipped}
                onChange={(e) => {
                  move(0);
                  setOnlySkipped(e.target.checked);
                }}
              />
              {t('Show skipped revisions only')} ({exceptions.length})
            </label>
          )}
        </div>
      )}
      <ol className="pl-changes" start={offset + 1}>
        {rows
          .slice(offset, offset + pageSize)
          .map(
            ({
              row,
              changes,
              detailsPreview,
              training,
              message,
              route,
              rules,
              ready: eligible,
            }) => {
              const outcome = outcomes.get(row.procedure_id);
              const skipped = outcome ? !outcome.submitted : !eligible;
              return (
                <li key={row.procedure_id}>
                  <div>
                    <strong>{row.procedure_id}</strong> · {row.title}
                    <p>
                      {t('Current revision')} {row.revision}
                    </p>
                    {route && (
                      <p>
                        {eligible && <>{t('Reviewers ·')} </>}
                        {route}
                      </p>
                    )}
                    {rules && (
                      <p>
                        {t('Approval rules ·')} {rules}
                      </p>
                    )}
                    {eligible && training && <p>{t('Training reassessment required')}</p>}
                  </div>
                  <div>
                    {[...changes, ...(detailsPreview ?? [])].map((change) => (
                      <div className="pl-before" key={change.label}>
                        <b>{t(change.label)}</b> <span>{displayChange(change, 'before', t)}</span>{' '}
                        <ArrowRight size={14} aria-label={t('changes to')} />{' '}
                        <strong>{displayChange(change, 'after', t)}</strong>
                      </div>
                    ))}
                  </div>
                  <div
                    className={
                      skipped ? 'lean-alert' : outcome?.submitted ? 'lean-good' : undefined
                    }
                  >
                    {skipped && <strong>{t('Skipped ·')} </strong>}
                    {outcome?.submitted && <Check size={16} aria-hidden />}{' '}
                    {outcome?.message ?? message}
                  </div>
                </li>
              );
            },
          )}
      </ol>
    </>
  );
}
