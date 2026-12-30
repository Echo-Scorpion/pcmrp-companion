import { useState, useCallback, useEffect, useRef, useMemo } from 'react';

const DEBOUNCE_MS = 300;

/**
 * Persist filter state (search, sort, column filters, status) in localStorage per page.
 *
 * Key format: `filters-{pageName}`
 *
 * Usage:
 * ```ts
 * const { filters, setFilter, resetFilters } = usePersistedFilters("production-orders", {
 *   search: "",
 *   sortField: "part_number",
 *   sortDir: "asc" as const,
 *   needsOnly: true,
 *   typeFilter: "all",
 * });
 * ```
 */
export function usePersistedFilters<T extends Record<string, unknown>>(
  pageName: string,
  defaults: T,
): {
  filters: T;
  setFilter: <K extends keyof T>(key: K, value: T[K]) => void;
  mergeFilters: (partial: Partial<T>) => void;
  resetFilters: () => void;
  isDefault: boolean;
} {
  const storageKey = `filters-${pageName}`;
  const defaultsRef = useRef(defaults);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const defaultsJson = useMemo(() => JSON.stringify(defaults), [pageName]);

  const [filters, setFilters] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return { ...defaults, ...parsed };
    } catch {
      return defaults;
    }
  });

  // Debounced save to localStorage
  const saveTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(filters));
      } catch {
        // Silently fail if storage is full
      }
    }, DEBOUNCE_MS);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [filters, storageKey]);

  const setFilter = useCallback(<K extends keyof T>(key: K, value: T[K]) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  }, []);

  const mergeFilters = useCallback((partial: Partial<T>) => {
    setFilters((prev) => ({ ...prev, ...partial }));
  }, []);

  const resetFilters = useCallback(() => {
    setFilters(defaultsRef.current);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // Silently fail
    }
  }, [storageKey]);

  const isDefault = JSON.stringify(filters) === defaultsJson;

  return { filters, setFilter, mergeFilters, resetFilters, isDefault };
}
