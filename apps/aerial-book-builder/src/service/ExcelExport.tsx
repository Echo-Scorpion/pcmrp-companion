import { useUiText } from './interfaceLanguage';
import { UiFailure, formatUi, issueText } from './interfaceLanguage/issue';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, FileSpreadsheet, SlidersHorizontal, TriangleAlert, X } from 'lucide-react';
import { ExcelExportProblem, saveExcel, type ExcelLoader, type ExcelScope } from './excelWorkbook';
import type { BomExcelSource } from './bomStructureExcel';
import { ExcelReview } from './ExcelReview';
import './excelExport.css';

type Notice =
  | { state: 'preparing'; progress?: { done: string; total: string } }
  | { state: 'failed'; message: string | UiFailure }
  | { state: 'saving' }
  | { state: 'saved' };
const success = { state: 'saved' } as const;

export default function ExcelExport({
  workbook,
  source,
  disabled,
  quickDisabled,
  title,
  scope,
  alternatives = [],
  bom,
}: {
  workbook: ExcelLoader;
  source?: unknown;
  disabled?: boolean;
  quickDisabled?: boolean;
  title?: string;
  scope?: string;
  alternatives?: ExcelScope[];
  bom?: BomExcelSource;
}) {
  const t = useUiText();
  const task = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState<{ source: unknown } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const busy = notice?.state === 'preparing' || notice?.state === 'saving';
  useLayoutEffect(() => () => task.current?.abort(), [disabled, source, quickDisabled]);
  useEffect(() => {
    if (notice?.state !== 'saved') return;
    const timer = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  async function quickExport() {
    if (task.current || disabled || quickDisabled) return;
    const request = new AbortController();
    task.current = request;
    const { signal } = request;
    setNotice({ state: 'preparing' });
    try {
      const data = await workbook(signal, (done, total) => {
        if (!signal.aborted)
          setNotice({
            state: 'preparing',
            progress: { done: done.toLocaleString(), total: total.toLocaleString() },
          });
      });
      signal.throwIfAborted();
      setNotice({ state: 'saving' });
      const saved = await saveExcel(data);
      if (!signal.aborted) setNotice(saved ? success : null);
    } catch (error) {
      if (!signal.aborted)
        setNotice({
          state: 'failed',
          message:
            error instanceof ExcelExportProblem
              ? (error.localized ?? error.message)
              : error instanceof UiFailure
                ? error
                : new UiFailure(
                    'Could not save the workbook. Check the connection, close any open copy and choose a writable folder.',
                  ),
        });
    } finally {
      if (task.current === request) {
        task.current = null;
        if (signal.aborted) setNotice(null);
      }
    }
  }

  return (
    <>
      <span className="excel-actions">
        <button
          type="button"
          className="settings-button excel-export"
          title={title ?? t('Save the table as an Excel workbook')}
          disabled={disabled || quickDisabled || busy}
          onClick={() => void quickExport()}
          aria-busy={busy}
        >
          <FileSpreadsheet aria-hidden size={16} />
          {t('Export Excel')}
        </button>
        <button
          type="button"
          className="settings-button excel-totals"
          disabled={disabled || busy || (quickDisabled && !alternatives.length)}
          title={
            bom
              ? t('Choose BOM levels, rows, columns and totals')
              : t('Choose rows, columns and sheets before saving')
          }
          aria-label={
            bom
              ? t('Choose BOM levels, rows and columns · Preview Excel totals')
              : t('Choose rows and columns · Preview Excel totals')
          }
          aria-haspopup="dialog"
          onClick={() => {
            setNotice(null);
            setPreview({ source });
          }}
        >
          <SlidersHorizontal aria-hidden size={15} />
          <span>{t('Preview')}</span>
        </button>
      </span>
      {preview && (
        <ExcelReview
          scopes={[
            ...(quickDisabled ? [] : [{ label: scope ?? t('Current results'), load: workbook }]),
            ...alternatives,
          ]}
          bom={bom}
          expired={!!disabled || preview.source !== source}
          onCancel={() => setPreview(null)}
          onSaved={() => {
            setPreview(null);
            setNotice(success);
          }}
        />
      )}
      {notice && notice.state !== 'saving' && (
        <div className="excel-status" data-state={notice.state}>
          {notice.state === 'saved' && <Check size={18} aria-hidden />}
          {notice.state === 'failed' && <TriangleAlert size={18} aria-hidden />}
          <span role={notice.state === 'failed' ? 'alert' : 'status'}>
            {notice.state === 'failed'
              ? issueText(notice.message, t)
              : notice.state === 'saved'
                ? t('Excel workbook saved.')
                : notice.progress
                  ? formatUi(t('Preparing Excel · {done} of {total} rows'), notice.progress)
                  : t('Preparing Excel workbook…')}
          </span>
          <button
            type="button"
            aria-label={busy ? t('Cancel Excel export') : t('Dismiss Excel message')}
            onClick={() => {
              task.current?.abort();
              task.current = null;
              setNotice(null);
            }}
          >
            {busy ? t('Cancel') : <X size={16} aria-hidden />}
          </button>
        </div>
      )}
    </>
  );
}
