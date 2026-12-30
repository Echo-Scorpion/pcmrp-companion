import { useState } from 'react';
import { bookPrintOptions } from './bookPrintOptions';
import { PrinterCheck } from './PrinterCheck';
import type { PrintGroupRequest } from './individualPrintProtocol';
import { usePrintOutputCheck } from './usePrinterChecks';

export type RecoveryState = 'unknown' | 'absent' | 'device' | 'unavailable' | 'different';

const instructions: Record<RecoveryState, string> = {
  unknown: 'Check print status first. Checking does not send pages.',
  absent:
    'No matching print group was found. Check the Windows queue and the paper at the printer.',
  device: 'Check this request on the original device.',
  unavailable: 'The original printer is unavailable. Reconnect it, then check print status again.',
  different: 'A different print group exists. Check Book history before printing any more pages.',
};

type Props = {
  request: PrintGroupRequest;
  state: RecoveryState;
  online: boolean;
  busy: boolean;
  refresh: () => void;
  send: (verify: () => Promise<boolean>) => void;
};

export default function BookPrintRecovery({ request, state, online, busy, refresh, send }: Props) {
  const [confirmed, confirm] = useState(false);
  const { printer_name: printer, copies, staple } = request;
  const ready = online && state === 'absent';
  const output = usePrintOutputCheck(ready ? printer : '', String(copies), staple);
  return (
    <fieldset className="book-print-recovery" disabled={busy}>
      <legend>Waiting for print confirmation</legend>
      <p>
        <strong>
          <bdi>{printer}</bdi>
        </strong>{' '}
        · {bookPrintOptions(request)}
      </p>
      <p role="status">{instructions[state]}</p>
      <button
        type="button"
        className="book-btn"
        onClick={() => {
          confirm(false);
          refresh();
        }}
      >
        Check print status
      </button>
      {!online && <p role="status">Reconnect before sending any pages.</p>}
      <p>Sending the original request may print these pages if the first request never arrived.</p>
      {ready && output.needed && (
        <>
          <PrinterCheck
            name="Book"
            check={output.check}
            confirmed={output.confirmed}
            onConfirm={output.confirm}
          />
          {output.check.kind !== 'ready' && (
            <button
              className="book-btn"
              type="button"
              disabled={output.check.kind === 'checking'}
              onClick={() => {
                confirm(false);
                output.refresh();
              }}
            >
              Check printer again
            </button>
          )}
        </>
      )}
      <label>
        <input
          type="checkbox"
          disabled={!ready}
          checked={confirmed && ready}
          onChange={(event) => confirm(event.target.checked)}
        />
        <span>
          I checked the queue and confirm <bdi>{printer}</bdi> can print these PDFs directly.
        </span>
      </label>
      <button
        className="book-btn book-primary"
        type="button"
        disabled={!ready || !confirmed || !output.allowed}
        onClick={() => {
          confirm(false);
          send(output.beforeSubmit);
        }}
      >
        Send original request
      </button>
    </fieldset>
  );
}
