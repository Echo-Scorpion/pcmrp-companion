import { compileSearch } from '../lib/search';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, CircleHelp, Search, Truck, X } from 'lucide-react';
import type { InventoryRow } from './generated/types.gen';
import { usePurchasingFind } from './usePurchasingFind';

export type ShortageMatch = { part: string };

export function PurchasingFind({
  boardName = 'Purchasing',
  rows,
  assignments,
  active,
  unavailable,
  onMatch,
  onOpenExact,
}: {
  boardName?: string;
  rows?: readonly InventoryRow[];
  assignments: ReadonlyMap<string, string | null>;
  active: boolean;
  unavailable: boolean;
  onMatch: (match: ShortageMatch | null) => void;
  onOpenExact?: (kind: 'quantity' | 'suppliers', part: string, trigger: HTMLButtonElement) => void;
}) {
  const fieldId = useId();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [visit, setVisit] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const text = query.trim();
  const matches = useMemo(() => {
    if (!text || !rows) return [];
    const matchesText = compileSearch(text);
    return rows.filter((row) => {
      const type = assignments.has(row.partno) ? assignments.get(row.partno) : row.parttype;
      return matchesText(row.partno, row.descript, type);
    });
  }, [text, rows, assignments]);
  const index = Math.max(
    0,
    matches.findIndex((row) => row.partno === chosen),
  );
  const match = matches[index];
  const part = match?.partno;
  useLayoutEffect(() => {
    onMatch(part ? { part } : null);
  }, [part, text, visit, onMatch]);
  const focusSearch = () => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
    setVisit((previous) => previous + 1);
  };
  const changeQuery = (value: string) => {
    setQuery(value);
    setChosen(null);
  };
  const clearSearch = () => {
    changeQuery('');
    input.current?.focus({ preventScroll: true });
  };
  const move = (direction: number) => {
    if (!matches.length) return;
    setChosen(matches[(index + direction + matches.length) % matches.length].partno);
    setVisit((previous) => previous + 1);
  };
  usePurchasingFind(active, {
    hasQuery: !!query,
    onFocus: focusSearch,
    onNext: () => move(1),
    onPrevious: () => move(-1),
    onClear: clearSearch,
  });
  return (
    <div className="mrp-find-panel" role="search" aria-label={`Find in ${boardName}`}>
      <div className="mrp-find-heading">
        <label htmlFor={fieldId}>Search shortages</label>
        {match && (
          <span className="mrp-find-description" title={`${part} ${match.descript}`}>
            <strong>{part}</strong> {match.descript}
          </span>
        )}
        <span role="status">
          {!rows
            ? unavailable
              ? 'List unavailable'
              : 'Loading shortages…'
            : text && (matches.length ? `${index + 1} of ${matches.length}` : 'No matches')}
        </span>
      </div>
      <div className="mrp-find-controls">
        <div className="mrp-find-field">
          <Search size={16} aria-hidden="true" />
          <input
            id={fieldId}
            ref={input}
            type="search"
            placeholder="Part number, description or type"
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                move(event.shiftKey ? -1 : 1);
              }
            }}
          />
          <button
            type="button"
            aria-label="Clear search"
            title="Clear search (Esc)"
            disabled={!query}
            onClick={clearSearch}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          aria-label="Previous match"
          title="Previous match (Shift+Enter)"
          disabled={!matches.length}
          onClick={() => move(-1)}
        >
          <ChevronUp size={16} aria-hidden="true" />
          <span>Previous</span>
        </button>
        <button
          type="button"
          aria-label="Next match"
          title="Next match (Enter)"
          disabled={!matches.length}
          onClick={() => move(1)}
        >
          <ChevronDown size={16} aria-hidden="true" />
          <span>Next</span>
        </button>
        {text &&
          rows &&
          !/[&*%]/.test(text) &&
          !matches.some((row) => row.partno.toLowerCase() === text.toLowerCase()) &&
          onOpenExact && (
            <>
              <button
                type="button"
                aria-label="Explain exact part"
                title="Explain exact part"
                aria-haspopup="dialog"
                onClick={(event) =>
                  onOpenExact('quantity', query.trim().toUpperCase(), event.currentTarget)
                }
              >
                <CircleHelp size={15} aria-hidden="true" />
                <span>Explain exact part</span>
              </button>
              <button
                type="button"
                aria-label="Find suppliers"
                title="Find suppliers for this exact part number"
                aria-haspopup="dialog"
                onClick={(event) =>
                  onOpenExact('suppliers', query.trim().toUpperCase(), event.currentTarget)
                }
              >
                <Truck size={15} aria-hidden="true" />
                <span>Find suppliers</span>
              </button>
            </>
          )}
      </div>
    </div>
  );
}
