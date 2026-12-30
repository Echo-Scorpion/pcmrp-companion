import { paperChoices, type OutputCheck, type Paper } from './printerCapabilities';
import type { usePrintOutputCheck } from './usePrinterChecks';

export function PaperCheck({
  name,
  paper,
  onChange,
}: {
  name: string;
  paper?: Paper;
  onChange: (value?: Paper) => void;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm text-steel">
      Check paper
      <select
        aria-label={name + ' paper to check'}
        className="min-w-0 rounded border border-surface-3 bg-surface-1 px-2 py-1.5 text-sm text-lift"
        value={paper ?? ''}
        onChange={(event) => onChange((event.target.value || undefined) as Paper | undefined)}
      >
        <option value="">No size check</option>
        {paperChoices.map((size) => (
          <option key={size}>{size}</option>
        ))}
      </select>
    </label>
  );
}

export function PrinterCheck({
  name,
  check,
  confirmed,
  onConfirm,
}: {
  name: string;
  check: OutputCheck;
  confirmed: boolean;
  onConfirm: (yes: boolean) => void;
}) {
  return (
    <div className="w-full min-w-0 text-sm">
      <p
        role={check.kind === 'blocked' ? 'alert' : 'status'}
        className={
          check.kind === 'blocked' || check.kind === 'unknown' ? 'text-warning' : 'text-steel'
        }
      >
        {name} · {check.text}
      </p>
      {check.kind === 'unknown' && (
        <label className="mt-1 flex items-start gap-2 text-lift">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => onConfirm(event.target.checked)}
          />
          I checked the {name} output options on this printer.
        </label>
      )}
    </div>
  );
}

export function PrintOutputCheck({
  name,
  output,
  disabled,
}: {
  name: string;
  output: ReturnType<typeof usePrintOutputCheck>;
  disabled: boolean;
}) {
  if (!output.preferredPaper && !output.needed) return null;
  return (
    <fieldset
      className="flex min-w-0 basis-full flex-wrap items-end gap-2 text-sm"
      disabled={disabled}
    >
      {output.preferredPaper && (
        <>
          <PaperCheck name={name} paper={output.paper} onChange={output.setPaper} />
          <span className="text-steel">
            Checks support only. The PDF and printer settings stay unchanged.
          </span>
        </>
      )}
      {output.needed && (
        <>
          <PrinterCheck
            name={name}
            check={
              output.verifying
                ? { kind: 'checking', text: 'Checking printer capabilities…' }
                : output.check
            }
            confirmed={output.confirmed}
            onConfirm={output.confirm}
          />
          <button
            type="button"
            className="settings-button"
            disabled={output.check.kind === 'checking'}
            onClick={output.refresh}
          >
            Check printer again
          </button>
        </>
      )}
    </fieldset>
  );
}
