import { useState } from 'react';
import { Copy, QrCode } from 'lucide-react';
import { LeanQr } from '../LeanShared';
import { useUiText } from '../interfaceLanguage';
import type { ProcedureResponse } from '../generated/types.gen';
import { approvedManual } from './manual';

function staffManualLink(detail: ProcedureResponse) {
  const url = detail.staff_manual_url,
    grid = detail.staff_manual_grid;
  if (
    !approvedManual(detail) ||
    !url ||
    url.length > 160 ||
    !Array.isArray(grid) ||
    grid.length < 21 ||
    grid.length > 57 ||
    grid.length % 4 !== 1 ||
    !grid.every(
      (row) => typeof row === 'string' && row.length === grid.length && /^[01]+$/.test(row),
    )
  )
    return;
  try {
    const origin = new URL(url).origin;
    if (
      !origin.startsWith('https://') ||
      url !== origin + '/training/#manual=' + detail.selected.procedure_id
    )
      return;
    return { url, grid };
  } catch {
    return;
  }
}

export function StaffManualLink({ detail }: { detail: ProcedureResponse }) {
  const [message, setMessage] = useState<'copied' | 'select'>();
  const t = useUiText();
  const link = staffManualLink(detail);
  if (!link) return null;
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setMessage('copied');
    } catch {
      setMessage('select');
    }
  }
  return (
    <details className="lean-note" onToggle={() => setMessage(undefined)}>
      <summary>
        <QrCode size={16} aria-hidden /> {t('Staff manual link')}
      </summary>
      <div className="lean-stack tight">
        <p>
          {t(
            'Scan on a staff phone or copy this link. Each reader needs access to Procedures and Documents. The code opens the latest approved manual.',
          )}
        </p>
        <LeanQr grid={link.grid} label={t('Current approved manual for staff')} />
        <div className="lean-actions">
          <input
            aria-label={t('Staff manual link')}
            readOnly
            value={link.url}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button type="button" onClick={() => void copy(link.url)}>
            <Copy size={16} />
            {t('Copy staff link')}
          </button>
          {message && (
            <span role="status">
              {message === 'copied'
                ? t('Link copied.')
                : t('Select the link and copy it from this field.')}
            </span>
          )}
        </div>
      </div>
    </details>
  );
}
