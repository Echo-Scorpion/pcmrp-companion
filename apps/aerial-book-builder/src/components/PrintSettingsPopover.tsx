import { useState, useEffect, useRef, useId } from 'react';
import { Settings2, ChevronDown } from 'lucide-react';
import { sidecarCall } from '../hooks/useSidecar';
import { STAPLE_OPTIONS, savePrintSettings, usePrintSettings } from '../hooks/usePrintSettings';
import type { PrinterInfo, StaplePosition, PrintSettings, ReportType } from '../types';

interface PrintSettingsPopoverProps {
  /** Report type for per-report overrides */
  reportType?: ReportType;
}

/**
 * Gear icon button + popover showing printer, copies, staple settings.
 * Reads/writes per-report-type settings via the print settings store.
 * Place next to a Print button.
 */
export function PrintSettingsPopover({ reportType }: PrintSettingsPopoverProps) {
  const [open, setOpen] = useState(false);
  const settings = usePrintSettings(reportType);
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const popId = useId();
  const [error, setError] = useState('');
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const fetchedRef = useRef(false);

  // Load printers on first open
  useEffect(() => {
    if (!open || printers.length > 0 || fetchedRef.current) return;
    fetchedRef.current = true;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const result = await sidecarCall<PrinterInfo[]>('list_printers');
        if (!cancelled) setPrinters(result);
      } catch (err) {
        if (!cancelled) setError(String(err));
      }
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, printers.length]);

  // Close on click outside
  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open]);

  function handleChange(partial: Partial<PrintSettings>) {
    const updated = { ...settings, ...partial };
    savePrintSettings(updated, reportType);
  }

  const selectedPrinter = printers.find((p) => p.name === settings.printerName);

  return (
    <div className="relative inline-flex">
      <button
        ref={buttonRef}
        onClick={() => setOpen(!open)}
        className="p-1.5 rounded text-steel hover:text-lift hover:bg-surface-3
                   cursor-pointer transition-colors duration-150"
        aria-label="Print settings"
        title="Print settings"
      >
        <Settings2 size={16} />
      </button>

      {open && (
        <div
          ref={popoverRef}
          className="absolute top-full right-0 mt-2 z-50 w-72
                     bg-surface-2 border border-surface-3 rounded-lg shadow-xl
                     p-4 flex flex-col gap-3"
        >
          <h4 className="text-xs font-semibold text-steel uppercase tracking-wide">
            Print Settings{reportType ? ` (${reportType})` : ''}
          </h4>

          {/* Printer */}
          <div>
            <label
              htmlFor={`${popId}-printer`}
              className="block text-[10px] font-medium text-off mb-1"
            >
              Printer
            </label>
            {loading ? (
              <div className="h-8 bg-surface-3 rounded animate-pulse" />
            ) : error ? (
              <div className="text-[10px] text-error">{error}</div>
            ) : printers.length === 0 ? (
              <p className="text-[10px] text-off">No printers found</p>
            ) : (
              <div className="relative">
                <select
                  id={`${popId}-printer`}
                  value={settings.printerName}
                  onChange={(e) => handleChange({ printerName: e.target.value })}
                  className="w-full h-8 px-2 pr-7 rounded bg-rivet border border-surface-3
                             text-lift text-xs appearance-none cursor-pointer
                             focus:outline-none focus:border-sky"
                >
                  <option value="">Select printer...</option>
                  {printers.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                      {p.is_default ? ' (Default)' : ''}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={12}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-steel pointer-events-none"
                />
              </div>
            )}
          </div>

          {/* Staple toggle */}
          <div className="flex items-center gap-2">
            <input
              id={`${popId}-staple-toggle`}
              type="checkbox"
              checked={settings.staple}
              onChange={(e) => handleChange({ staple: e.target.checked })}
              className="h-3.5 w-3.5 rounded border-surface-3 bg-rivet accent-sky cursor-pointer"
            />
            <label
              htmlFor={`${popId}-staple-toggle`}
              className="text-[10px] font-medium text-off cursor-pointer select-none"
            >
              Staple
            </label>
          </div>

          {/* Staple position (visible only when staple is on) */}
          {settings.staple && (
            <div>
              <label
                htmlFor={`${popId}-staple`}
                className="block text-[10px] font-medium text-off mb-1"
              >
                Staple Position
              </label>
              <div className="relative">
                <select
                  id={`${popId}-staple`}
                  value={settings.staplePosition}
                  onChange={(e) => handleChange({ staplePosition: e.target.value as StaplePosition })}
                  disabled={
                    selectedPrinter != null &&
                    !selectedPrinter.supports_stapling &&
                    settings.staplePosition !== 'None'
                  }
                  className="w-full h-8 px-2 pr-7 rounded bg-rivet border border-surface-3
                             text-lift text-xs appearance-none cursor-pointer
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
                  size={12}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-steel pointer-events-none"
                />
              </div>
              {selectedPrinter && !selectedPrinter.supports_stapling && (
                <p className="text-[10px] text-warning mt-0.5">Printer doesn't support stapling</p>
              )}
            </div>
          )}

          {/* Copies */}
          <div>
            <label
              htmlFor={`${popId}-copies`}
              className="block text-[10px] font-medium text-off mb-1"
            >
              Copies
            </label>
            <input
              id={`${popId}-copies`}
              type="number"
              min={1}
              max={99}
              value={settings.copies}
              onChange={(e) => {
                const val = Math.max(1, Math.min(99, Number(e.target.value) || 1));
                handleChange({ copies: val });
              }}
              className="w-20 h-8 px-2 rounded bg-rivet border border-surface-3
                         text-lift text-xs tabular-nums
                         focus:outline-none focus:border-sky"
            />
          </div>

          {/* Summary */}
          <div className="px-2 py-1.5 rounded bg-surface-3 text-[10px] text-steel">
            {settings.printerName ? (
              <>
                <span className="text-lift font-medium">{settings.printerName}</span>
                {settings.staple && settings.staplePosition !== 'None' && (
                  <> / {STAPLE_OPTIONS.find((o) => o.value === settings.staplePosition)?.label}</>
                )}
                {!settings.staple && <> / No staple</>}
                {settings.copies > 1 && <> / {settings.copies} copies</>}
              </>
            ) : (
              'No printer selected'
            )}
          </div>
        </div>
      )}
    </div>
  );
}
