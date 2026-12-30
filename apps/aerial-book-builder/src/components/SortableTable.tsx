import { useState, useEffect, useCallback } from 'react';
import { ChevronUp, ChevronDown, ChevronsUpDown } from 'lucide-react';

export type SortDir = 'asc' | 'desc';

export interface SortState {
  field: string;
  dir: SortDir;
}

/* ------------------------------------------------------------------ */
/*  Shared filter types                                                */
/* ------------------------------------------------------------------ */

export interface NumericFilter {
  min?: number;
  max?: number;
  nonZero?: boolean;
}

/** A column filter is either a Set of allowed string values, or a numeric range. */
export type ColumnFilterValue = Set<string> | NumericFilter;

export function isNumericFilter(f: ColumnFilterValue): f is NumericFilter {
  return !(f instanceof Set);
}

/** Map of field name to active filter value. */
export type FilterMap = Record<string, ColumnFilterValue>;

/** Column definition for the shared filter infrastructure. */
export interface FilterableColumn {
  key: string;
  label: string;
  numeric?: boolean;
  tooltip?: string;
}

/* ------------------------------------------------------------------ */
/*  Filter utilities                                                   */
/* ------------------------------------------------------------------ */

/**
 * Apply a FilterMap to an array of items. Returns only items matching ALL active filters (AND logic).
 * Uses generic field access so it works with any item shape.
 */
export function filterItems<T>(items: T[], filters: FilterMap): T[] {
  if (Object.keys(filters).length === 0) return items;
  return items.filter((item) => {
    for (const [field, filter] of Object.entries(filters)) {
      const val = (item as Record<string, unknown>)[field];
      if (filter instanceof Set) {
        if (!filter.has(String(val ?? ''))) return false;
      } else {
        const num = Number(val);
        if (filter.nonZero && num === 0) return false;
        if (filter.min !== undefined && num < filter.min) return false;
        if (filter.max !== undefined && num > filter.max) return false;
      }
    }
    return true;
  });
}

/**
 * Count the number of active filters in a FilterMap.
 */
export function activeFilterCount(filters: FilterMap): number {
  return Object.keys(filters).length;
}

/**
 * Compute unique values for a column from an array of items,
 * applying cross-filtering (all other filters except the target column).
 */
export function getUniqueValues<T>(items: T[], field: string, filters: FilterMap): string[] {
  // Apply all filters except the one for `field`
  const otherFilters: FilterMap = {};
  for (const [f, v] of Object.entries(filters)) {
    if (f !== field) otherFilters[f] = v;
  }
  const filtered = filterItems(items, otherFilters);
  const set = new Set<string>();
  for (const item of filtered) {
    const val = (item as Record<string, unknown>)[field];
    set.add(val == null ? '' : String(val));
  }
  return Array.from(set).sort();
}

/* ---- FilterMap serialization for localStorage ---- */

type SerializedFilter =
  | {
      type: 'set';
      values: string[];
    }
  | {
      type: 'numeric';
      min?: number;
      max?: number;
      nonZero?: boolean;
    };

function serializeFilterMap(filters: FilterMap): string {
  const obj: Record<string, SerializedFilter> = {};
  for (const [field, filter] of Object.entries(filters)) {
    if (filter instanceof Set) {
      obj[field] = { type: 'set', values: Array.from(filter) };
    } else {
      obj[field] = { type: 'numeric', ...filter };
    }
  }
  return JSON.stringify(obj);
}

function deserializeFilterMap(raw: string): FilterMap {
  try {
    const obj = JSON.parse(raw) as Record<string, SerializedFilter>;
    const result: FilterMap = {};
    for (const [field, sf] of Object.entries(obj)) {
      if (sf.type === 'set') {
        result[field] = new Set(sf.values);
      } else {
        const nf: NumericFilter = {};
        if (sf.min !== undefined) nf.min = sf.min;
        if (sf.max !== undefined) nf.max = sf.max;
        if (sf.nonZero !== undefined) nf.nonZero = sf.nonZero;
        result[field] = nf;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Hook for managing filter state with a simple setter/clearer.
 * Optionally persists to localStorage when `storageKey` is provided.
 */
export function useFilterState(storageKey?: string): {
  filters: FilterMap;
  setFilter: (field: string, filter: ColumnFilterValue | null) => void;
  clearFilters: () => void;
} {
  const [filters, setFilters] = useState<FilterMap>(() => {
    if (!storageKey) return {};
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) return deserializeFilterMap(raw);
    } catch {
      /* fall through */
    }
    return {};
  });

  // Persist to localStorage on change
  useEffect(() => {
    if (!storageKey) return;
    try {
      if (Object.keys(filters).length === 0) {
        localStorage.removeItem(storageKey);
      } else {
        localStorage.setItem(storageKey, serializeFilterMap(filters));
      }
    } catch {
      /* silently fail if storage full */
    }
  }, [filters, storageKey]);

  const setFilter = useCallback((field: string, filter: ColumnFilterValue | null) => {
    setFilters((prev) => {
      const next = { ...prev };
      if (filter === null) {
        delete next[field];
      } else {
        next[field] = filter;
      }
      return next;
    });
  }, []);

  const clearFilters = useCallback(() => setFilters({}), []);

  return { filters, setFilter, clearFilters };
}

/**
 * Describe a filter value as a human-readable string (for filter pills/badges).
 */
export function describeFilter(filter: ColumnFilterValue): string {
  if (filter instanceof Set) {
    const count = filter.size;
    return `${count} value${count !== 1 ? 's' : ''}`;
  }
  if (filter.nonZero) return '\u2260 0';
  if (filter.min !== undefined && filter.max !== undefined) {
    return filter.min === filter.max ? `= ${filter.min}` : `${filter.min} \u2013 ${filter.max}`;
  }
  if (filter.min !== undefined) return `\u2265 ${filter.min}`;
  if (filter.max !== undefined) return `\u2264 ${filter.max}`;
  return 'filtered';
}

interface SortableHeaderProps {
  field: string;
  label: string;
  sortState: SortState | null;
  onSort: (field: string, dir: SortDir) => void;
  className?: string;
  title?: string;
}

/** A clickable column header that cycles through asc -> desc -> none. */
export function SortableHeader({
  field,
  label,
  sortState,
  onSort,
  className = '',
  title,
}: SortableHeaderProps) {
  const isActive = sortState?.field === field;
  const dir = isActive ? sortState.dir : null;

  const handleClick = () => {
    if (!isActive) {
      onSort(field, 'asc');
    } else if (dir === 'asc') {
      onSort(field, 'desc');
    } else {
      onSort(field, 'asc');
    }
  };

  return (
    <button
      onClick={handleClick}
      title={title}
      className={`inline-flex items-center gap-1 cursor-pointer hover:text-lift transition-colors select-none ${className}`}
    >
      {label}
      {isActive ? (
        dir === 'asc' ? (
          <ChevronUp size={12} className="text-sky" />
        ) : (
          <ChevronDown size={12} className="text-sky" />
        )
      ) : (
        <ChevronsUpDown size={10} className="text-off opacity-50" />
      )}
    </button>
  );
}

/** Hook for sort state with localStorage persistence. */
export function useSortState(
  storageKey: string,
  defaultField?: string,
  defaultDir?: SortDir,
): [SortState | null, (field: string, dir: SortDir) => void] {
  const [sortState, setSortState] = useState<SortState | null>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) return JSON.parse(saved);
    } catch {
      /* fall through */
    }
    if (defaultField) return { field: defaultField, dir: defaultDir ?? 'asc' };
    return null;
  });

  const handleSort = useCallback(
    (field: string, dir: SortDir) => {
      const next = { field, dir };
      setSortState(next);
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* storage full */
      }
    },
    [storageKey],
  );

  return [sortState, handleSort];
}

/** Generic comparator that works with any item type. */
export function sortItems<T>(items: T[], sortState: SortState | null): T[] {
  if (!sortState) return items;
  const { field, dir } = sortState;
  return [...items].sort((a, b) => {
    const va = (a as Record<string, unknown>)[field];
    const vb = (b as Record<string, unknown>)[field];
    let cmp: number;
    if (typeof va === 'number' && typeof vb === 'number') {
      cmp = va - vb;
    } else {
      cmp = String(va ?? '').localeCompare(String(vb ?? ''));
    }
    return dir === 'asc' ? cmp : -cmp;
  });
}
