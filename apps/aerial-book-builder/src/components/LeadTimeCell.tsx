import { useState, useRef } from 'react';
import { Pencil } from 'lucide-react';

interface LeadTimeCellProps {
  value: number;
  defaultValue: number;
  source: 'pcmrp' | 'category_default' | 'manual' | null;
  onSave: (days: number) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  pcmrp: 'From PCMRP',
  category_default: 'Category default',
  manual: 'Manual override',
};

export function LeadTimeCell({ value, defaultValue, source, onSave }: LeadTimeCellProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));
  const inputRef = useRef<HTMLInputElement>(null);

  const isOverridden = value !== defaultValue;

  const tooltipText = source
    ? `${SOURCE_LABELS[source] ?? source}: ${defaultValue}d`
    : `Default: ${defaultValue}d`;

  function handleCommit() {
    const parsed = parseInt(draft, 10);
    if (!isNaN(parsed) && parsed >= 0 && parsed !== value) {
      onSave(parsed);
    }
    setEditing(false);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter') {
      handleCommit();
    } else if (e.key === 'Escape') {
      setDraft(String(value));
      setEditing(false);
    }
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="number"
        min={0}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={handleCommit}
        onKeyDown={handleKeyDown}
        className="w-16 px-2 py-1 bg-rivet border border-sky text-lift rounded text-sm
                   tabular-nums text-center"
      />
    );
  }

  return (
    <button
      onClick={() => {
        setDraft(String(value));
        setEditing(true);
        requestAnimationFrame(() => inputRef.current?.select());
      }}
      className="inline-flex items-center gap-1 px-2 py-1 rounded text-sm tabular-nums
                 text-lift hover:bg-surface-3 cursor-pointer transition-colors duration-150
                 group"
      title={tooltipText}
      aria-label={`Lead time ${value} days. ${tooltipText}. Click to edit.`}
    >
      {value}d{isOverridden && <span className="w-1.5 h-1.5 rounded-full bg-info shrink-0" />}
      <Pencil
        size={10}
        className="text-off opacity-0 group-hover:opacity-100 transition-opacity duration-150"
      />
    </button>
  );
}
