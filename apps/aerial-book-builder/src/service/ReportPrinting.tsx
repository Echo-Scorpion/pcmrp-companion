import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReportSelection } from './reportFiles';
import { ReportPrintSession } from './reportPrintSession';
import { BinderChecks } from './BinderChecks';
import { binderTarget } from './binderReview';
import type { PrintRequest } from './reportPrintProtocol';
import { spoolMessage } from './reportPrintText';
import { usePrintFormPreferences } from './workstationPrintPreferences';
import { usePrintOutputCheck } from './usePrinterChecks';
import { useSessionWork } from './sessionWork';
import { PrintOutputCheck } from './PrinterCheck';

const button =
  'rounded border border-surface-3 px-3 py-1.5 text-sm disabled:opacity-50 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent';
const input =
  'max-w-full min-w-0 rounded border border-surface-3 bg-surface-1 px-3 py-2 text-sm text-lift focus-visible:outline-2 focus-visible:outline-accent';
const stapleChoices: [PrintRequest['staple'], string][] = [
  ['None', 'No staple'],
  ['StapleTopLeft', 'Top left'],
  ['StapleTopRight', 'Top right'],
  ['StapleDualLeft', 'Two on left'],
  ['StapleDualTop', 'Two on top'],
];
const stateLabels = {
  submitted: 'Submitted to Windows',
  not_submitted: 'Not submitted',
  uncertain: 'Submission uncertain',
};

export default function ReportPrinting({
  selection,
  online,
  originalAvailable,
  expanded,
}: {
  selection: ReportSelection;
  online: boolean;
  originalAvailable: boolean;
  expanded: boolean;
}) {
  const [session] = useState(() => {
    try {
      return new ReportPrintSession(selection, window.localStorage);
    } catch {
      return null;
    }
  });
  return session ? (
    <PrintWorkspace
      instanceId={selection.context.instance_id}
      session={session}
      online={online}
      originalAvailable={originalAvailable}
      expanded={expanded}
    />
  ) : (
    <p role="alert" className="text-sm text-amber-300">
      Print recovery storage is unavailable. Restore storage before submitting.
    </p>
  );
}

function PrintWorkspace({
  instanceId,
  session,
  online,
  originalAvailable,
  expanded,
}: {
  session: ReportPrintSession;
  instanceId: string;
  online: boolean;
  originalAvailable: boolean;
  expanded: boolean;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => session.start(), [session]);
  const { printer, setPrinter, copies, setCopies, paper, preferredStaple } =
    usePrintFormPreferences(
      instanceId,
      'make',
      state.printers.map(({ name }) => name),
    );
  const [staple, setStaple] = useState<PrintRequest['staple']>(preferredStaple ?? 'None');
  const output = usePrintOutputCheck(printer, copies, staple, paper);
  const [direct, setDirect] = useState(false);
  const [duplicateParent, setDuplicateParent] = useState<string | null>(null);
  const [previous, setPrevious] = useState('');
  const receipts = [...state.receipts].sort(
    (a, b) =>
      b.observed_at - a.observed_at ||
      a.request.submission_id.localeCompare(b.request.submission_id),
  );
  const parent = receipts.find((item) => item.request.submission_id === previous) ?? receipts[0];
  const duplicate = !!parent && duplicateParent === parent.request.submission_id;
  const waiting = state.busy || state.pending.length > 0 || output.verifying;
  useSessionWork('reports', 'pending', state.pending.length);
  const disabled =
    waiting || !online || !state.connected || state.storageError || !originalAvailable;
  const canSubmit =
    !disabled &&
    output.allowed &&
    !!printer &&
    direct &&
    Number.isInteger(Number(copies)) &&
    Number(copies) >= 1 &&
    Number(copies) <= 99 &&
    (!parent || duplicate);
  const visible = expanded || state.pending.length > 0 || receipts.length > 0;
  const queuesRequested = useRef(false);
  const printerSelect = useRef<HTMLSelectElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (expanded && !waiting && state.connected && queuesRequested.current && !focused.current) {
      focused.current = true;
      printerSelect.current?.focus();
    }
  }, [expanded, waiting, state.connected]);
  useEffect(() => {
    if (visible && state.connected && !state.busy && !queuesRequested.current) {
      queuesRequested.current = true;
      void session.printers();
    }
  }, [visible, state.connected, state.busy, session]);
  if (!visible) return null;
  return (
    <section
      aria-label="Print verified Report"
      className="border-t border-surface-3 pt-4 space-y-3"
    >
      <h3 className="font-semibold text-lift">Print production report</h3>
      {!originalAvailable && (
        <p className="text-sm text-steel">
          A verified copy of the PDF is needed to send this report to the printer.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          className={button}
          disabled={state.busy || output.verifying || !online}
          onClick={() => void session.refresh()}
        >
          Check print history
        </button>
        <button
          className={button}
          disabled={state.busy || output.verifying}
          onClick={() => void session.printers()}
        >
          Refresh printers
        </button>
      </div>
      {state.storageError && (
        <p role="alert" className="text-sm text-amber-300">
          Print recovery storage needs attention. New submissions are paused; existing evidence is
          preserved.
        </p>
      )}
      {state.pending.map((request) => (
        <div
          key={request.submission_id}
          className="rounded border border-amber-500/40 p-3 space-y-2"
        >
          <p className="text-sm text-amber-300">
            Unconfirmed print request · {request.printer_name} · {request.copies}{' '}
            {request.copies === 1 ? 'copy' : 'copies'}
          </p>
          <p className="text-xs text-steel">
            The exact intent is retained. Recovery reads its Windows receipt if accepted, or submits
            that intent once if it never arrived.
          </p>
          {state.deviceId && request.device_id !== state.deviceId ? (
            <p role="alert" className="text-sm text-amber-300">
              This intent belongs to another device. Recover it on its original device.
            </p>
          ) : (
            <button
              className={button}
              disabled={state.busy || !online || !state.connected || state.storageError}
              onClick={() => void session.recover(request.submission_id)}
            >
              Recover print request
            </button>
          )}
        </div>
      ))}
      <form
        className="space-y-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canSubmit || !(await output.beforeSubmit()) || session.getSnapshot() !== state)
            return;
          if (
            await session.submit({
              printer_name: printer,
              copies: Number(copies),
              staple,
              direct_pdf_confirmed: direct,
              replaces: parent?.request.submission_id ?? null,
              duplicate_risk_confirmed: !!parent && duplicate,
            })
          )
            setDuplicateParent(null);
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm text-steel">
            Printer
            <select
              className={`${input} max-w-full`}
              aria-label="Report printer"
              ref={printerSelect}
              disabled={waiting}
              value={printer}
              onChange={(event) => {
                setPrinter(event.target.value);
                setDirect(false);
                setDuplicateParent(null);
              }}
            >
              <option value="">Select a Windows queue</option>
              {state.printers.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm text-steel">
            Copies
            <input
              className={`${input} w-20`}
              aria-label="Report copies"
              type="number"
              min={1}
              max={99}
              step={1}
              required
              value={copies}
              disabled={waiting}
              onChange={(event) => {
                setCopies(event.target.value);
                setDuplicateParent(null);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-steel">
            Stapling
            <select
              className={input}
              aria-label="Report stapling"
              value={staple}
              disabled={waiting}
              onChange={(event) => {
                setStaple(event.target.value as PrintRequest['staple']);
                setDuplicateParent(null);
              }}
            >
              {stapleChoices.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <PrintOutputCheck name="Report" output={output} disabled={waiting} />
        <label className="flex gap-2 items-start text-sm text-steel">
          <input
            type="checkbox"
            checked={direct}
            disabled={waiting || !printer}
            onChange={(event) => setDirect(event.target.checked)}
          />
          This queue accepts direct PDF/PJL. I have checked the printer's support.
        </label>
        {parent && (
          <div className="space-y-2">
            <label className="flex flex-col gap-1 text-sm text-steel">
              Previous submission
              <select
                className={input}
                aria-label="Previous Report submission"
                value={parent.request.submission_id}
                disabled={waiting}
                onChange={(event) => {
                  setPrevious(event.target.value);
                  setDuplicateParent(null);
                }}
              >
                {receipts.map((item) => (
                  <option key={item.request.submission_id} value={item.request.submission_id}>
                    {stateLabels[item.state]} · {item.request.printer_name} ·{' '}
                    {item.request.submission_id.slice(-8)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex gap-2 items-start text-sm text-amber-300">
              <input
                type="checkbox"
                checked={duplicate}
                disabled={waiting}
                onChange={(event) =>
                  setDuplicateParent(event.target.checked ? parent.request.submission_id : null)
                }
              />
              I have checked the earlier submission and physical output. Another print may produce
              duplicate copies.
            </label>
          </div>
        )}
        <button className={button} type="submit" disabled={!canSubmit}>
          {parent ? 'Print another copy' : 'Send to printer'}
        </button>
      </form>
      {state.message && (
        <p role="status" className="text-sm text-steel">
          {state.message}
        </p>
      )}
      {!!receipts.length && (
        <ol className="space-y-2" aria-label="Windows print receipts">
          {receipts.map((item) => (
            <li
              className="rounded border border-surface-3 p-3 space-y-1"
              key={item.request.submission_id}
            >
              <p
                className={`text-sm ${item.state === 'uncertain' ? 'text-amber-300' : 'text-lift'}`}
              >
                {stateLabels[item.state]} · {item.request.printer_name} · {item.request.copies}{' '}
                {item.request.copies === 1 ? 'copy' : 'copies'}
              </p>
              <p className="text-xs text-steel">
                {item.spool_job_id !== null ? `Windows job ${item.spool_job_id} · ` : ''}
                {item.bytes_written.toLocaleString()} of {item.bytes_expected.toLocaleString()}{' '}
                bytes acknowledged. Physical output is unconfirmed.
              </p>
              <p className="text-xs text-steel">
                {spoolMessage(item.spool)}
                {item.cleanup_failed ? ' Windows cleanup also reported a problem.' : ''}
              </p>
              <p className="text-xs text-steel">
                Recorded {new Date(item.observed_at * 1000).toLocaleString()} ·{' '}
                {item.request.submission_id.slice(-8)}
              </p>
              <button
                className={button}
                disabled={state.busy || !online || !state.connected}
                onClick={() => void session.observe(item.request.submission_id)}
              >
                Check Windows queue
              </button>
              <BinderChecks
                online={
                  online && state.connected && item.device_id === state.deviceId && !state.busy
                }
                target={binderTarget(
                  'report',
                  item.request.selection,
                  item.device_id,
                  item.request.submission_id,
                )}
                pages={[{ name: 'Report', pages: item.request.selection.artifact.page_count }]}
                replaces={item.request.replaces}
              />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
