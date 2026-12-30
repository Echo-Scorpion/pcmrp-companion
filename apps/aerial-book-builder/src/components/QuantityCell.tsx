import { quantityAttributes } from '../lib/quantityAttributes';

interface QuantityCellProps {
  value: number;
  label: string;
  diffClass?: string;
  effectiveValue?: number;
  variant?: 'table' | 'panel';
}

/** Inventory Lookup displays balances; it never edits source quantities. */
export function QuantityCell({
  value,
  label,
  diffClass = '',
  effectiveValue,
  variant = 'table',
}: QuantityCellProps) {
  const displayed = effectiveValue ?? value;
  const delta = displayed - value;
  return (
    <span
      className={`inline-flex items-center tabular-nums text-lift whitespace-nowrap ${variant === 'panel' ? 'text-lg font-semibold' : 'w-full justify-end pr-2 py-0.5 text-sm'} ${diffClass}`}
      aria-label={`${label}: ${displayed}`}
      {...quantityAttributes(displayed)}
      title={delta ? `Snapshot: ${value}, Effective: ${displayed}` : `${label}: ${value}`}
    >
      {displayed}
      {delta !== 0 && (
        <span className={`ml-1 text-xs ${delta > 0 ? 'text-success' : 'text-error'}`}>
          ({delta > 0 ? '+' : ''}
          {delta})
        </span>
      )}
    </span>
  );
}
