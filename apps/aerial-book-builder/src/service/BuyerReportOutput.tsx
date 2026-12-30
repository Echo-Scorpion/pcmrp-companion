import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Printer } from 'lucide-react';
import { ExcelExportProblem, type ExcelWorkbook } from './excelWorkbook';
import ExcelExport from './ExcelExport';
import { problemText } from './purchaseBoard';

// Key by selection + employee so leaving, changing filters or refreshing cancels both jobs.
export function BuyerReportOutput<T>({
  enabled,
  count,
  source,
  collect,
  workbook,
  paper,
}: {
  enabled: boolean;
  count: number;
  source: unknown;
  collect: (signal: AbortSignal, progress: (done: number, total: number) => void) => Promise<T>;
  workbook: (rows: T) => ExcelWorkbook;
  paper: (rows: T) => ReactNode;
}) {
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState('');
  const [sheets, setSheets] = useState<T>();
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  async function print() {
    if (!enabled || task.current) return;
    const ctl = new AbortController();
    task.current = ctl;
    setPrinting(true);
    setError('');
    try {
      if (count > 3000)
        throw new Error('Narrow this report to 3,000 lines or fewer before printing.');
      const rows = await collect(ctl.signal, () => {});
      ctl.signal.throwIfAborted();
      flushSync(() => setSheets(rows));
      window.print();
    } catch (reason) {
      if (!ctl.signal.aborted) setError(problemText(reason));
    } finally {
      setSheets(undefined);
      task.current = null;
      setPrinting(false);
    }
  }
  return (
    <>
      <ExcelExport
        source={source}
        disabled={!enabled || printing}
        workbook={async (signal, progress) => {
          if (count > 100_000)
            throw new ExcelExportProblem(
              'Over 100,000 rows. Narrow the supplier, part or order filters before exporting.',
            );
          return workbook(await collect(signal, progress));
        }}
      />
      <button
        className="settings-button"
        disabled={!enabled || printing}
        type="button"
        onClick={() => void print()}
      >
        <Printer size={15} />
        {printing ? 'Preparing print…' : 'Print report'}
      </button>
      {error && <p role="alert">{error}</p>}
      {sheets !== undefined &&
        createPortal(
          <article className="po-print-sheet po-report-sheet" aria-hidden="true">
            {paper(sheets)}
          </article>,
          document.body,
        )}
    </>
  );
}
