import { useContext } from 'react';
import { InventoryPartNavigation } from './partNavigation';

/** A part's own action stays separate from row selection, copying and disclosure. */
export function PartNumberLink({
  partNumber,
  className = '',
}: {
  partNumber: string;
  className?: string;
}) {
  const openPart = useContext(InventoryPartNavigation);
  if (!openPart || !partNumber.trim()) return <span className={className}>{partNumber}</span>;
  return (
    <button
      type="button"
      className={`workspace-part-number ${className}`}
      aria-label={`Find ${partNumber} in Inventory`}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        openPart(partNumber);
      }}
    >
      {partNumber}
    </button>
  );
}

export function PartNumberList({ parts }: { parts: readonly string[] }) {
  return parts.map((part, index) => (
    <span key={part + ':' + index}>
      {index > 0 && ', '}
      <PartNumberLink partNumber={part} />
    </span>
  ));
}
