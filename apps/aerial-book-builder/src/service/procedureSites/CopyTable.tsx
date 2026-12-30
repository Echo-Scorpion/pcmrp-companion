import { useState } from 'react';
import type { ProcedureSummary } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { leanId } from '../leanValues';
import type { BatchResult } from '../procedureLibrary/batch';
import { copyTarget, type CopyInput, type CopyRow } from './groupCopy';
import { destinationFolder } from './site';

type Props = {
  rows: ProcedureSummary[];
  input: CopyInput;
  preview?: CopyRow[];
  outcomes: BatchResult[];
  override: (id: string, value: string) => void;
  locked: boolean;
};
const size = 20;
export default function CopyTable({ rows, input, preview, outcomes, override, locked }: Props) {
  const t = useUiText();
  const [page, turn] = useState(0);
  const offset = page * size;
  const folder = destinationFolder(input.site, input.subfolder);
  const results = new Map(outcomes.map((result) => [result.id, result]));
  return (
    <>
      {rows.length > size && (
        <div className="lean-actions">
          <button type="button" disabled={!page} onClick={() => turn(page - 1)}>
            {t('Previous')}
          </button>
          <span>
            {t('Page')} {page + 1} / {Math.ceil(rows.length / size)}
          </span>
          <button
            type="button"
            disabled={offset + size >= rows.length}
            onClick={() => turn(page + 1)}
          >
            {t('Next')}
          </button>
        </div>
      )}
      <div className="lean-scroll">
        <table className="lean-table">
          <caption>
            {t('Site copies')} · {rows.length}
          </caption>
          <thead>
            <tr>
              <th>{t('Approved procedures')}</th>
              <th>{t('New procedure ID')}</th>
              <th>{t('Approval required')}</th>
              {preview && <th>{t('Audience after approval')}</th>}
              {preview && <th>{t('Status')}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.slice(offset, offset + size).map((row, index) => {
              const id = row.procedure_id;
              const item = preview?.[offset + index];
              const target = item?.target ?? copyTarget(row, input);
              const review = item?.review;
              const result = results.get(id);
              const valid = leanId.test(target.id) && target.id !== id;
              return (
                <tr key={id}>
                  <th scope="row">
                    {id} · V{row.revision} · {row.title}
                    <br />
                    {row.folder}
                    {!!row.tags?.length && (
                      <>
                        <br />
                        {t('Tags ·')} {row.tags.join(', ')}
                      </>
                    )}
                  </th>
                  <td>
                    {item || locked ? (
                      <strong>{target.id}</strong>
                    ) : (
                      <input
                        aria-label={t('New procedure ID') + ' · ' + id}
                        aria-invalid={!valid}
                        placeholder={input.prefix + id}
                        value={Object.hasOwn(input.overrides, id) ? input.overrides[id] : ''}
                        maxLength={31}
                        onChange={(e) => override(id, e.target.value.toUpperCase())}
                      />
                    )}
                    {!valid && (
                      <>
                        <br />
                        <small>{t('Give each copy a different new procedure ID.')}</small>
                      </>
                    )}
                    <br />
                    {folder || '—'}
                  </td>
                  <td>
                    {row.signoffs} → {target.signoffs}
                    {review && (
                      <>
                        <br />
                        {review.pool_preview
                          ? t('Alternate reviewers')
                          : t('Reviewers at the destination')}
                        <br />
                        {review.names.join(', ')}
                      </>
                    )}
                  </td>
                  {preview && (
                    <td>
                      {review ? (
                        <>
                          {review.readers} {t('eligible readers after approval ·')}{' '}
                          {review.supervisors} {t('supervisors ·')} {review.attachments}{' '}
                          {t('photos or files ·')} {t('Policy revision')} {review.policy_revision}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  )}
                  {preview && (
                    <td>
                      {result?.submitted
                        ? t('Draft revision') + ' ' + result.revision
                        : result?.message || item?.message || t('Ready for review')}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
