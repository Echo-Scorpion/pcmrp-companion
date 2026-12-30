import type { ChangeEvent } from 'react';
import type { PartType } from '../types';

interface InventoryBatchActionsProps {
  checkedCount: number;
  holdMessage?: string;
  bulkType: string;
  onBulkTypeChange: (value: string) => void;
  partTypes: PartType[];
  onApply: () => void;
  onClearSelection: () => void;
}

export function InventoryBatchActions({
  checkedCount,
  holdMessage,
  bulkType,
  onBulkTypeChange,
  partTypes,
  onApply,
  onClearSelection,
}: InventoryBatchActionsProps) {
  if (checkedCount <= 1) return null;

  return (
    <div className="flex items-center gap-3 px-6 py-2 bg-surface-2 border-y border-surface-3">
      <span className="text-sm text-lift font-medium">
        {checkedCount.toLocaleString()} part{checkedCount !== 1 ? 's' : ''} selected
      </span>
      <select
        value={bulkType}
        onChange={(e: ChangeEvent<HTMLSelectElement>) => onBulkTypeChange(e.target.value)}
        className="bg-rivet border border-surface-3 text-lift text-sm rounded px-2 py-1.5
                   focus:outline-none focus:border-sky cursor-pointer"
      >
        <option value="">Change type to...</option>
        {partTypes.map((pt) => (
          <option key={pt.name} value={pt.name}>
            {pt.name}
          </option>
        ))}
      </select>
      <button
        onClick={onApply}
        disabled={!bulkType || !!holdMessage}
        className="px-3 py-1.5 rounded text-sm font-medium bg-sky text-graphite
                   hover:brightness-110 cursor-pointer transition-colors
                   disabled:opacity-40 disabled:cursor-not-allowed"
      >
        Apply
      </button>
      <button
        onClick={onClearSelection}
        className="text-sm text-off hover:text-lift cursor-pointer"
      >
        Clear selection
      </button>
      {holdMessage && (
        <span role="status" className="text-xs text-steel">
          {holdMessage}
        </span>
      )}
    </div>
  );
}
