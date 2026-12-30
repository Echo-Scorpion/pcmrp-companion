import { useLayoutEffect, useRef, useState } from 'react';
import { FileDown } from 'lucide-react';
import { sidecarCall } from '../../hooks/useSidecar';
import { useUiText } from '../interfaceLanguage';
import { UiFailure, issueText } from '../interfaceLanguage/issue';
import { ExcelExportProblem } from '../excelWorkbook';
import type { SopInsights } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { authorized } from './service';
import { auditCsv } from './auditCsv';
import type { Scope } from './report';
import { exportReport, type View } from './workbook';

type Props = { owner: LeanOwner; scope: Scope; data: SopInsights; view: View; disabled: boolean };

export function AuditDownload({ owner, scope, data, view, disabled }: Props) {
  const t = useUiText();
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, notify] = useState<{ problem?: UiFailure } | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  async function save() {
    if (pending.current || disabled || !authorized(owner) || !data.audit_ready) return;
    const request = new AbortController();
    pending.current = request;
    const { signal } = request;
    setBusy(true);
    notify(null);
    try {
      const book = await exportReport(owner, scope, data, view, signal);
      signal.throwIfAborted();
      if (!authorized(owner)) throw new UiFailure('Reopen Procedures with supervisor access.');
      const result = await sidecarCall<{ saved: boolean }>('service.procedure.export-csv', {
        expected_context: owner.context,
        csv: auditCsv(book),
      });
      signal.throwIfAborted();
      if (typeof result?.saved !== 'boolean') throw Error();
      if (result.saved) notify({});
    } catch (error) {
      if (!signal.aborted)
        notify({
          problem:
            error instanceof ExcelExportProblem && error.localized
              ? error.localized
              : error instanceof UiFailure
                ? error
                : new UiFailure('Refresh activity and try the CSV export again.'),
        });
    } finally {
      pending.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  if (!data.audit_ready) return null;
  return (
    <>
      <button
        type="button"
        disabled={disabled || busy}
        aria-busy={busy}
        onClick={() => void save()}
      >
        <FileDown size={16} aria-hidden />
        {busy ? t('Exporting CSV…') : t('Export CSV')}
      </button>
      {message &&
        (message.problem ? (
          <span className="lean-alert" role="alert">
            {issueText(message.problem, t)}
          </span>
        ) : (
          <span className="lean-confirm" role="status">
            {t('Audit CSV saved.')}
          </span>
        ))}
    </>
  );
}
