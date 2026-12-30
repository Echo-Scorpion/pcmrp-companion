import { useState, useEffect, useMemo, useRef, useId } from 'react';
import { compileSearch } from '../lib/search';
import { ArrowUp, ArrowDown, ChevronDown, Check, ListFilter } from 'lucide-react';
import type { SortDir, ColumnFilterValue } from './SortableTable';
import { isNumericFilter } from './SortableTable';

const MAX_UNFILTERED_VALUES = 500;

interface ColumnFilterProps<TField extends string> {
  /** Field key in the data object. */
  field: TField;
  /** Display label for the column header. */
  label: string;
  /** Whether this column is numeric (shows range inputs instead of checkboxes). */
  numeric?: boolean;
  /** Current sort field key. */
  sortField: TField | null;
  /** Current sort direction. */
  sortDir: SortDir;
  /** Sort handler. */
  onSort: (field: TField, dir: SortDir) => void;
  /** Unique values for checkbox mode (computed externally with cross-filtering). */
  uniqueValues: string[];
  /** False when the supplied choices are only a bounded subset of all values. */
  valuesComplete?: boolean;
  /** Currently active filter for this column, or null. */
  activeFilter: ColumnFilterValue | null;
  /** Called when the filter changes. Pass null to clear. */
  onFilterChange: (filter: ColumnFilterValue | null) => void;
  /** Whether the dropdown is open. */
  isOpen: boolean;
  /** Toggle the dropdown open/closed. */
  onToggle: (open: boolean) => void;
  /** Tooltip text for the column header button. */
  title?: string;
  /** Extra CSS class for the wrapper (e.g., "justify-end" for numeric columns). */
  className?: string;
}

export function ColumnFilter<TField extends string>({
  field,
  label,
  numeric,
  sortField,
  sortDir,
  onSort,
  uniqueValues,
  valuesComplete = true,
  activeFilter,
  onFilterChange,
  isOpen,
  onToggle,
  title,
  className,
}: ColumnFilterProps<TField>) {
  const filterId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // --- Checkbox mode state ---
  const [search, setSearch] = useState('');
  const [pendingDraft, setPending] = useState<Set<string> | null>(null);
  // Choices may arrive after opening. Follow them until the user edits; retain
  // an existing selection even when its values are outside the supplied page.
  const pending =
    pendingDraft ?? (activeFilter instanceof Set ? activeFilter : new Set(uniqueValues));

  // --- Numeric mode state ---
  const [localMin, setLocalMin] = useState('');
  const [localMax, setLocalMax] = useState('');

  const isSorted = sortField === field;
  const isFiltered = activeFilter !== null;
  const ascLabel = numeric ? 'Sort Smallest \u2192 Largest' : 'Sort A \u2192 Z';
  const descLabel = numeric ? 'Sort Largest \u2192 Smallest' : 'Sort Z \u2192 A';

  // Reset local state when menu opens
  useEffect(() => {
    if (!isOpen) return;
    if (numeric) {
      if (activeFilter && isNumericFilter(activeFilter)) {
        setLocalMin(activeFilter.min !== undefined ? String(activeFilter.min) : '');
        setLocalMax(activeFilter.max !== undefined ? String(activeFilter.max) : '');
      } else {
        setLocalMin('');
        setLocalMax('');
      }
    } else {
      setPending(null);
      setSearch('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Close on outside click
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      onToggle(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [isOpen, onToggle]);

  // --- Checkbox helpers ---
  const filteredValues = useMemo(() => {
    if (numeric) return [];
    if (!search) return uniqueValues;
    const matches = compileSearch(search);
    return uniqueValues.filter((value) => matches(value || '(Blank)'));
  }, [uniqueValues, search, numeric]);

  const tooMany = !numeric && uniqueValues.length > MAX_UNFILTERED_VALUES && !search;
  const displayValues = tooMany ? [] : filteredValues;

  const allVisibleSelected = displayValues.length > 0 && displayValues.every((v) => pending.has(v));
  const someVisibleSelected = displayValues.some((v) => pending.has(v));

  function toggleAll() {
    setPending((prev) => {
      const next = new Set(prev ?? pending);
      if (allVisibleSelected) {
        displayValues.forEach((v) => next.delete(v));
      } else {
        displayValues.forEach((v) => next.add(v));
      }
      return next;
    });
  }

  function toggleValue(val: string) {
    setPending((prev) => {
      const next = new Set(prev ?? pending);
      if (next.has(val)) next.delete(val);
      else next.add(val);
      return next;
    });
  }

  function handleCheckboxOk() {
    if (
      pending.size === 0 ||
      (valuesComplete &&
        pending.size === uniqueValues.length &&
        uniqueValues.every((value) => pending.has(value)))
    ) {
      onFilterChange(null);
    } else {
      onFilterChange(new Set(pending));
    }
    onToggle(false);
  }

  // --- Numeric helpers ---
  function handleNumericApply() {
    const min = localMin.trim() ? Number(localMin) : undefined;
    const max = localMax.trim() ? Number(localMax) : undefined;
    if (min === undefined && max === undefined) {
      onFilterChange(null);
    } else {
      onFilterChange({ min, max });
    }
    onToggle(false);
  }

  function handleNonZero() {
    onFilterChange({ nonZero: true });
    onToggle(false);
  }

  function handleZero() {
    onFilterChange({ min: 0, max: 0 });
    onToggle(false);
  }

  const activeNonZero =
    activeFilter !== null && isNumericFilter(activeFilter) && activeFilter.nonZero === true;
  const activeZero =
    activeFilter !== null &&
    isNumericFilter(activeFilter) &&
    activeFilter.min === 0 &&
    activeFilter.max === 0 &&
    !activeFilter.nonZero;

  function handleClear() {
    onFilterChange(null);
    onToggle(false);
  }

  return (
    <div className={`relative inline-flex ${className ?? (numeric ? 'justify-end w-full' : '')}`}>
      <button
        ref={btnRef}
        aria-expanded={isOpen}
        onClick={() => onToggle(!isOpen)}
        title={title}
        className={`inline-flex items-center gap-0.5 cursor-pointer hover:text-lift transition-colors
                   ${numeric ? 'justify-end' : ''}`}
      >
        {label}
        {isFiltered ? (
          <ListFilter size={12} className="text-sky ml-0.5" />
        ) : isSorted ? (
          sortDir === 'asc' ? (
            <ArrowUp size={12} className="text-sky ml-0.5" />
          ) : (
            <ArrowDown size={12} className="text-sky ml-0.5" />
          )
        ) : (
          <ChevronDown size={12} className="text-off ml-0.5" />
        )}
      </button>

      {isOpen && (
        <div
          ref={menuRef}
          className={`absolute top-full mt-1 z-50 w-56 rounded-lg border border-surface-3
                     bg-surface-2 shadow-lg flex flex-col ${numeric ? 'right-0' : 'left-0'}`}
        >
          {/* Sort options */}
          <button
            onClick={() => onSort(field, 'asc')}
            className="flex w-full items-center gap-2 px-3 py-2 text-xs text-steel hover:bg-surface-3 hover:text-lift cursor-pointer"
          >
            <ArrowUp size={12} />
            {ascLabel}
            {isSorted && sortDir === 'asc' && <Check size={12} className="ml-auto text-sky" />}
          </button>
          <button
            onClick={() => onSort(field, 'desc')}
            className="flex w-full items-center gap-2 px-3 py-2 text-xs text-steel hover:bg-surface-3 hover:text-lift cursor-pointer"
          >
            <ArrowDown size={12} />
            {descLabel}
            {isSorted && sortDir === 'desc' && <Check size={12} className="ml-auto text-sky" />}
          </button>

          <div className="border-t border-surface-3 my-1" />

          {numeric ? (
            <>
              <div className="px-3 py-2 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <label htmlFor={`${filterId}-min`} className="text-xs text-steel w-8 shrink-0">
                    Min
                  </label>
                  <input
                    id={`${filterId}-min`}
                    type="number"
                    value={localMin}
                    onChange={(e) => setLocalMin(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleNumericApply()}
                    placeholder="No minimum"
                    className="flex-1 px-2 py-1.5 bg-rivet border border-surface-3 rounded text-xs text-lift
                               placeholder:text-off focus:outline-none focus:border-sky
                               [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <label htmlFor={`${filterId}-max`} className="text-xs text-steel w-8 shrink-0">
                    Max
                  </label>
                  <input
                    id={`${filterId}-max`}
                    type="number"
                    value={localMax}
                    onChange={(e) => setLocalMax(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleNumericApply()}
                    placeholder="No maximum"
                    className="flex-1 px-2 py-1.5 bg-rivet border border-surface-3 rounded text-xs text-lift
                               placeholder:text-off focus:outline-none focus:border-sky
                               [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              </div>

              <div className="border-t border-surface-3 my-1" />

              <div className="flex gap-2 px-3 py-1.5">
                <button
                  onClick={handleNonZero}
                  className={`flex-1 px-2 py-1.5 rounded text-xs font-medium border cursor-pointer
                             ${
                               activeNonZero
                                 ? 'bg-sky/20 text-sky border-sky'
                                 : 'bg-rivet text-steel border-surface-3 hover:text-lift hover:border-surface-4'
                             }`}
                >
                  Non-zero
                </button>
                <button
                  onClick={handleZero}
                  className={`flex-1 px-2 py-1.5 rounded text-xs font-medium border cursor-pointer
                             ${
                               activeZero
                                 ? 'bg-sky/20 text-sky border-sky'
                                 : 'bg-rivet text-steel border-surface-3 hover:text-lift hover:border-surface-4'
                             }`}
                >
                  Zero
                </button>
              </div>

              <div className="flex items-center gap-2 px-2 py-2 border-t border-surface-3">
                <button
                  onClick={handleNumericApply}
                  className="flex-1 px-2 py-1.5 rounded text-xs font-medium bg-sky text-graphite
                             cursor-pointer hover:brightness-110"
                >
                  Apply
                </button>
                <button
                  onClick={handleClear}
                  disabled={!isFiltered}
                  className="flex-1 px-2 py-1.5 rounded text-xs text-steel border border-surface-3
                             cursor-pointer hover:text-lift hover:border-surface-4
                             disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Clear Filter
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="px-2 pb-1">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search..."
                  className="w-full px-2 py-1.5 bg-rivet border border-surface-3 rounded text-xs text-lift
                             placeholder:text-off focus:outline-none focus:border-sky"
                  onClick={(e) => e.stopPropagation()}
                />
              </div>

              {tooMany ? (
                <p className="px-3 py-2 text-xs text-steel/60">
                  {uniqueValues.length.toLocaleString()} values — type to search
                </p>
              ) : (
                <>
                  <label className="flex items-center gap-2 px-3 py-1.5 text-xs text-steel hover:bg-surface-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someVisibleSelected && !allVisibleSelected;
                      }}
                      onChange={toggleAll}
                      className="accent-sky w-3.5 h-3.5"
                    />
                    (Select All)
                  </label>

                  <div className="max-h-48 overflow-y-auto border-t border-surface-3">
                    {displayValues.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-steel/60">No values match</p>
                    ) : (
                      displayValues.map((val) => (
                        <label
                          key={val}
                          className="flex items-center gap-2 px-3 py-1 text-xs text-steel hover:bg-surface-3 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={pending.has(val)}
                            onChange={() => toggleValue(val)}
                            className="accent-sky w-3.5 h-3.5"
                          />
                          <span className="truncate">{val || '(Blank)'}</span>
                        </label>
                      ))
                    )}
                  </div>
                </>
              )}

              <div className="flex items-center gap-2 px-2 py-2 border-t border-surface-3">
                <button
                  onClick={handleCheckboxOk}
                  disabled={uniqueValues.length === 0}
                  className="flex-1 px-2 py-1.5 rounded text-xs font-medium bg-sky text-graphite
                             cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  OK
                </button>
                <button
                  onClick={handleClear}
                  disabled={!isFiltered}
                  className="flex-1 px-2 py-1.5 rounded text-xs text-steel border border-surface-3
                             cursor-pointer hover:text-lift hover:border-surface-4
                             disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Clear Filter
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
