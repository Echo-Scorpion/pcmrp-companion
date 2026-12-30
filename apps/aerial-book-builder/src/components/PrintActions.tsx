import { Printer, Download, Eye } from 'lucide-react';
import { Loading } from './Loading';

interface PrintActionsProps {
  /** Label for the primary print button (e.g., "Print Book", "Print") */
  printLabel?: string;
  /** Label for the save PDF button */
  saveLabel?: string;
  /** Label for the preview button */
  previewLabel?: string;
  /** Called when Print is clicked */
  onPrint?: () => void;
  /** Called when Save PDF is clicked */
  onSave?: () => void;
  /** Called when Preview is clicked */
  onPreview?: () => void;
  /** Disable all actions (e.g., nothing selected) */
  disabled?: boolean;
  /** Show loading spinner on the print button */
  printing?: boolean;
}

export function PrintActions({
  printLabel = 'Print',
  saveLabel = 'Save PDF',
  previewLabel = 'Preview',
  onPrint,
  onSave,
  onPreview,
  disabled = false,
  printing = false,
}: PrintActionsProps) {
  return (
    <div className="flex items-center gap-3">
      {/* Primary: Print */}
      <button
        onClick={onPrint}
        disabled={disabled || printing}
        title="Generate PDF and send to the selected printer"
        aria-label={printLabel}
        className="btn-md inline-flex items-center gap-2 rounded
                   bg-bucket text-lift font-medium
                   hover:brightness-110 active:scale-[0.97] cursor-pointer
                   transition-[filter,transform] duration-150
                   disabled:opacity-40 disabled:saturate-0 disabled:cursor-not-allowed"
      >
        {printing ? <Loading size="sm" /> : <Printer size={16} />}
        {printing ? 'Printing...' : printLabel}
      </button>

      {/* Secondary: Save PDF */}
      <button
        onClick={onSave}
        disabled={disabled}
        title="Generate PDF and save to a location you choose"
        aria-label={saveLabel}
        className="btn-md inline-flex items-center gap-2 rounded
                   bg-sky text-lift font-medium
                   hover:brightness-110 active:scale-[0.97] cursor-pointer
                   transition-[filter,transform] duration-150
                   disabled:opacity-40 disabled:saturate-0 disabled:cursor-not-allowed"
      >
        <Download size={16} />
        {saveLabel}
      </button>

      {/* Ghost: Preview */}
      <button
        onClick={onPreview}
        disabled={disabled}
        title="Generate PDF and open in your default PDF viewer"
        aria-label={previewLabel}
        className="btn-md inline-flex items-center gap-2 rounded
                   bg-transparent text-steel border border-surface-3
                   hover:text-lift hover:border-surface-4 cursor-pointer
                   transition-colors duration-150
                   disabled:opacity-40 disabled:saturate-0 disabled:cursor-not-allowed"
      >
        <Eye size={16} />
        {previewLabel}
      </button>
    </div>
  );
}
