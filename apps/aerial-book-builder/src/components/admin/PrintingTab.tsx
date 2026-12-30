import { useState, useEffect, useId } from 'react';
import { ChevronDown } from 'lucide-react';
import { sidecarCall } from '../../hooks/useSidecar';
import {
  STAPLE_OPTIONS,
  savePrintSettings,
  usePrintSettingsStore,
} from '../../hooks/usePrintSettings';
import type { PrinterInfo, PrintSettings, StaplePosition, ReportType } from '../../types';

export function PrintingTab() {
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const {
    store,
    updateDefault,
    updateOverride,
    resolveSettings: resolve,
  } = usePrintSettingsStore();
  const printId = useId();

  const settings = store.default;

  useEffect(() => {
    sidecarCall<PrinterInfo[]>('list_printers')
      .then((result) => {
        setPrinters(result);
        if (!settings.printerName && result.length > 0) {
          const defaultPrinter = result.find((p) => p.is_default);
          updateDefault({ printerName: defaultPrinter?.name ?? result[0].name });
        }
      })
      .catch((err) => setError(String(err)))
      .finally(() => setLoading(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function handleChange(partial: Partial<PrintSettings>) {
    updateDefault(partial);
  }

  const selectedPrinter = printers.find((p) => p.name === settings.printerName);

  const REPORT_TYPES: { value: ReportType; label: string }[] = [
    { value: 'book', label: 'Production Book' },
    { value: 'make', label: 'Production Orders Report' },
    { value: 'work_order', label: 'Work Order' },
  ];

  return (
    <div>
      <h3 className="text-sm font-semibold text-lift mb-4 uppercase tracking-wide">Printing</h3>

      {/* Printer selection */}
      <div className="mb-4">
        <label htmlFor={`${printId}-printer`} className="block text-xs font-medium text-steel mb-1">
          Printer
        </label>
        {loading ? (
          <div className="h-9 bg-surface-3 rounded animate-pulse" />
        ) : error ? (
          <div className="text-xs text-error">{error}</div>
        ) : printers.length === 0 ? (
          <p className="text-xs text-steel">No printers found on this system.</p>
        ) : (
          <div className="relative">
            <select
              id={`${printId}-printer`}
              value={settings.printerName}
              onChange={(e) => handleChange({ printerName: e.target.value })}
              className="w-full h-9 px-3 pr-8 rounded bg-rivet border border-surface-3
                         text-lift text-sm appearance-none cursor-pointer
                         focus:outline-none focus:border-sky"
            >
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                  {p.is_default ? ' (Default)' : ''}
                </option>
              ))}
            </select>
            <ChevronDown
              size={14}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-steel pointer-events-none"
            />
          </div>
        )}
      </div>

      {/* Default staple position */}
      <div className="mb-4">
        <label htmlFor={`${printId}-staple`} className="block text-xs font-medium text-steel mb-1">
          Default Staple Position
        </label>
        <div className="relative">
          <select
            id={`${printId}-staple`}
            value={settings.staplePosition}
            onChange={(e) => handleChange({ staplePosition: e.target.value as StaplePosition })}
            disabled={
              selectedPrinter != null &&
              !selectedPrinter.supports_stapling &&
              settings.staplePosition !== 'None'
            }
            className="w-full h-9 px-3 pr-8 rounded bg-rivet border border-surface-3
                       text-lift text-sm appearance-none cursor-pointer
                       focus:outline-none focus:border-sky
                       disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {STAPLE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <ChevronDown
            size={14}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-steel pointer-events-none"
          />
        </div>
        {selectedPrinter && !selectedPrinter.supports_stapling && (
          <p className="text-xs text-warning mt-1">Selected printer does not support stapling</p>
        )}
      </div>

      {/* Default copies */}
      <div className="mb-4">
        <label htmlFor={`${printId}-copies`} className="block text-xs font-medium text-steel mb-1">
          Default Copies
        </label>
        <input
          id={`${printId}-copies`}
          type="number"
          min={1}
          max={99}
          value={settings.copies}
          onChange={(e) => {
            const val = Math.max(1, Math.min(99, Number(e.target.value) || 1));
            handleChange({ copies: val });
          }}
          className="w-24 h-9 px-3 rounded bg-rivet border border-surface-3
                     text-lift text-sm tabular-nums
                     focus:outline-none focus:border-sky"
        />
      </div>

      {/* Per-report overrides */}
      <div className="mb-4">
        <span className="block text-xs font-semibold text-steel mb-2 uppercase tracking-wide">
          Per-Report Overrides
        </span>
        <p className="text-[10px] text-steel/60 mb-2">
          Override staple position per report type. Leave as &quot;Use Default&quot; to inherit the
          default setting above.
        </p>
        <div className="space-y-2">
          {REPORT_TYPES.map(({ value: rt, label }) => {
            const override = store.overrides[rt];
            const effectiveStaple = override?.staplePosition ?? settings.staplePosition;
            const isOverridden = override?.staplePosition != null;
            return (
              <div key={rt} className="flex items-center gap-3 px-3 py-2 rounded bg-surface-1">
                <span className="text-xs text-lift w-28 shrink-0">{label}</span>
                <div className="relative flex-1 max-w-[200px]">
                  <select
                    value={isOverridden ? effectiveStaple : '__default__'}
                    onChange={(e) => {
                      if (e.target.value === '__default__') {
                        const { staplePosition: _staplePosition, ...rest } = override ?? {};
                        if (Object.keys(rest).length > 0) {
                          updateOverride(rt, rest as Partial<PrintSettings>);
                        } else {
                          // Clear the override entirely by saving without staple
                          savePrintSettings(
                            { ...resolve(store, rt), staplePosition: settings.staplePosition },
                            rt,
                          );
                        }
                      } else {
                        updateOverride(rt, { staplePosition: e.target.value as StaplePosition });
                      }
                    }}
                    className="w-full h-8 px-2 pr-7 rounded bg-rivet border border-surface-3
                               text-lift text-xs appearance-none cursor-pointer
                               focus:outline-none focus:border-sky"
                  >
                    <option value="__default__">
                      Use Default (
                      {STAPLE_OPTIONS.find((o) => o.value === settings.staplePosition)?.label})
                    </option>
                    {STAPLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    size={12}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-steel pointer-events-none"
                  />
                </div>
                {isOverridden && (
                  <span className="text-[10px] text-sky font-medium uppercase">Overridden</span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Summary card */}
      <div className="px-3 py-3 rounded bg-surface-3 text-sm text-steel">
        {settings.printerName ? (
          <>
            <span className="text-lift font-medium">{settings.printerName}</span>
            {settings.staplePosition !== 'None' && (
              <> / {STAPLE_OPTIONS.find((o) => o.value === settings.staplePosition)?.label}</>
            )}
            {settings.copies > 1 && <> / {settings.copies} copies</>}
          </>
        ) : (
          'No printer selected'
        )}
      </div>
    </div>
  );
}
