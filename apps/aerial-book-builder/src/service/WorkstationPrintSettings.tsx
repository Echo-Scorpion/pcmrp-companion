import { useEffect, useState } from 'react';
import { sidecarCall } from '../hooks/useSidecar';
import { readPrinters } from './reportPrintProtocol';
import { checkOutput, type OutputCheck, type Staple } from './printerCapabilities';
import { PaperCheck, PrinterCheck } from './PrinterCheck';
import { usePrinterChecks } from './usePrinterChecks';
import { useSessionWork } from './sessionWork';
import {
  changedPrintPreference,
  printWorkflows,
  readPrintPreferences,
  savePrintPreferences,
  validCopies,
  type PrintWorkflow,
  type PrintPreference,
} from './workstationPrintPreferences';

const field = 'min-w-0 rounded border border-surface-3 bg-surface-1 px-2 py-1.5 text-sm text-lift';
const action = 'rounded border border-surface-3 px-3 py-1.5 text-sm text-lift disabled:opacity-50';
const workflows = Object.keys(printWorkflows) as PrintWorkflow[];

export function WorkstationPrintSettings({ instanceId }: { instanceId: string }) {
  const [saved, setSaved] = useState(() => readPrintPreferences(instanceId));
  const [draft, setDraft] = useState(saved);
  const [queues, setQueues] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [queueError, setQueueError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirmed, setConfirmed] = useState<Partial<Record<PrintWorkflow, boolean>>>({});
  const results = usePrinterChecks(
    loading || queueError
      ? []
      : workflows.map((id) => draft[id].printerName).filter((name) => queues.includes(name)),
    attempt,
  );
  useEffect(() => {
    let active = true;
    setLoading(true);
    setQueueError(false);
    void sidecarCall('service.report.print.printers', {})
      .then(readPrinters)
      .then((result) => {
        if (active) setQueues(result.map((queue) => queue.name));
      })
      .catch(() => {
        if (active) {
          setQueues([]);
          setQueueError(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  function edit(workflow: PrintWorkflow, change: Partial<PrintPreference>) {
    setDraft((current) => ({ ...current, [workflow]: { ...current[workflow], ...change } }));
    setMessage('');
    setConfirmed((current) => ({ ...current, [workflow]: false }));
  }
  function check(id: PrintWorkflow): OutputCheck {
    const request = draft[id];
    if (!request.printerName || loading) return checkOutput(request, undefined);
    if (queueError) return checkOutput(request, null);
    if (!queues.includes(request.printerName))
      return {
        kind: 'blocked',
        text: 'This queue is unavailable. Choose another printer or choose when printing.',
      };
    return checkOutput(request, results?.get(request.printerName));
  }
  const changed = workflows.filter((id) => changedPrintPreference(saved[id], draft[id]));
  useSessionWork('printing', changed.length ? 'draft' : null);
  const canSave =
    !busy &&
    changed.length > 0 &&
    changed.every((id) => {
      const { kind } = check(id);
      return (
        validCopies(draft[id].copies) &&
        (kind === 'ready' || kind === 'deferred' || (kind === 'unknown' && confirmed[id]))
      );
    });
  return (
    <form
      className="max-w-3xl space-y-4 p-4"
      aria-label="Workstation print preferences"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!canSave) return;
        setBusy(true);
        try {
          const result = await savePrintPreferences(instanceId, saved, draft);
          setSaved(result);
          setDraft(result);
          setMessage('Print preferences saved on this workstation.');
        } catch {
          setMessage('Could not save these print preferences on this workstation.');
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-sm text-steel">
        New print requests start with these choices. You can change them before printing. Paper
        checks compare driver support only. They do not set the tray, change the PDF or send a test
        page.
      </p>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className={action}
          disabled={loading || busy}
          onClick={() => {
            setLoading(true);
            setConfirmed({});
            setMessage('');
            setAttempt((n) => n + 1);
          }}
        >
          Refresh printers
        </button>
        <span role="status" className="text-sm text-steel">
          {loading
            ? 'Looking for Windows printers…'
            : queueError
              ? 'Windows printers could not be loaded.'
              : !queues.length
                ? 'No Windows printers found.'
                : ''}
        </span>
      </div>
      {workflows.map((id) => {
        const name = printWorkflows[id];
        const selected = draft[id].printerName;
        return (
          <fieldset
            key={id}
            disabled={busy}
            className="flex flex-wrap items-end gap-3 border-t border-surface-3 py-2"
          >
            <legend className="pr-2 font-semibold text-lift">
              {name === 'Book'
                ? 'Books'
                : name === 'Report'
                  ? 'Production Reports'
                  : 'Individual Work Orders'}
            </legend>
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-steel">
              Preferred printer
              <select
                className={field}
                aria-label={`${name} preferred printer`}
                value={selected}
                onChange={(event) => edit(id, { printerName: event.target.value })}
              >
                <option value="">Choose when printing</option>
                {selected && !queues.includes(selected) && (
                  <option value={selected}>
                    {selected}
                    {loading ? '' : ' (unavailable)'}
                  </option>
                )}
                {queues.map((queue) => (
                  <option key={queue}>{queue}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm text-steel">
              {id === 'work_order' ? 'Copies per packet' : 'Copies'}
              <input
                className={field + ' w-20'}
                aria-label={`${name} default copies`}
                type="number"
                min={1}
                max={99}
                step={1}
                required
                value={Number.isNaN(draft[id].copies) ? '' : draft[id].copies}
                onChange={(event) => edit(id, { copies: event.target.valueAsNumber })}
              />
            </label>
            <PaperCheck
              name={name}
              paper={draft[id].paper}
              onChange={(paper) => edit(id, { paper })}
            />
            <label className="flex min-w-0 flex-col gap-1 text-sm text-steel">
              Finishing
              <select
                aria-label={name + ' default finishing'}
                className={field}
                value={draft[id].staple ?? ''}
                onChange={(event) =>
                  edit(id, { staple: (event.target.value || undefined) as Staple | undefined })
                }
              >
                <option value="">No staple</option>
                <option value="StapleTopLeft">
                  {id === 'book' ? 'Staple grouped sections' : 'Top left'}
                </option>
                {id !== 'book' && (
                  <>
                    <option value="StapleTopRight">Top right</option>
                    <option value="StapleDualLeft">Two on left</option>
                    <option value="StapleDualTop">Two on top</option>
                  </>
                )}
              </select>
            </label>
            {(selected || draft[id].staple || draft[id].paper) && (
              <PrinterCheck
                name={name}
                check={check(id)}
                confirmed={!!confirmed[id]}
                onConfirm={(yes) => setConfirmed((current) => ({ ...current, [id]: yes }))}
              />
            )}
          </fieldset>
        );
      })}
      <button type="submit" className={action} disabled={!canSave}>
        Save print preferences
      </button>
      {message && (
        <p className="text-sm text-steel" role="status">
          {message}
        </p>
      )}
    </form>
  );
}
