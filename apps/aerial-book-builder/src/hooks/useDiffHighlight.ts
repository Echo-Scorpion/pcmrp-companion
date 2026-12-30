import { useRef, useEffect, useState, useMemo } from 'react';

/** Tracks which numeric fields changed between data refreshes. */
export type DiffStatus = 'up' | 'down' | null;

interface DiffEntry {
  [field: string]: DiffStatus;
}

/** Stabilize an array reference: only returns a new reference when content changes. */
function useStableArray<V>(arr: V[]): V[] {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => arr, [JSON.stringify(arr)]);
}

/**
 * Hook that compares previous vs new data by a key field and tracks
 * which numeric fields changed (increased / decreased).
 *
 * Returns a Map keyed by the key field value, where each value is
 * an object mapping field names to "up" | "down" | null.
 *
 * Changed cells auto-clear after `durationMs` milliseconds.
 */
export function useDiffHighlight<T>(
  items: T[],
  keyField: keyof T,
  numericFields: (keyof T)[],
  durationMs = 2000,
): Map<string, DiffEntry> {
  const stableNumericFields = useStableArray(numericFields);
  const prevRef = useRef<Map<string, T>>(new Map());
  const [diffs, setDiffs] = useState<Map<string, DiffEntry>>(new Map());
  const previousKey = useRef(keyField);

  // Only a real change starts a new display period. Replacing rows with
  // identical quantities must neither cancel nor extend the previous one.
  useEffect(() => {
    if (!diffs.size) return;
    const timer = setTimeout(() => setDiffs(new Map()), durationMs);
    return () => clearTimeout(timer);
  }, [diffs, durationMs]);

  useEffect(() => {
    const prevMap = prevRef.current;
    if (previousKey.current !== keyField || items.length === 0) {
      previousKey.current = keyField;
      if (prevMap.size) {
        prevMap.clear();
        queueMicrotask(() => setDiffs((previous) => (previous.size ? new Map() : previous)));
      }
      if (!items.length) return;
    }
    // Skip first load (no previous data to compare)
    if (prevMap.size === 0) {
      const newMap = new Map<string, T>();
      for (const item of items) {
        newMap.set(String(item[keyField]), item);
      }
      prevRef.current = newMap;
      return;
    }

    const newDiffs = new Map<string, DiffEntry>();
    let hasChanges = false;

    for (const item of items) {
      const key = String(item[keyField]);
      const prev = prevMap.get(key);
      if (!prev) continue;

      const entry: DiffEntry = {};
      for (const field of stableNumericFields) {
        const oldVal = Number(prev[field]) || 0;
        const newVal = Number(item[field]) || 0;
        if (newVal > oldVal) {
          entry[String(field)] = 'up';
          hasChanges = true;
        } else if (newVal < oldVal) {
          entry[String(field)] = 'down';
          hasChanges = true;
        } else {
          entry[String(field)] = null;
        }
      }
      newDiffs.set(key, entry);
    }

    // Update prev snapshot
    const newMap = new Map<string, T>();
    for (const item of items) {
      newMap.set(String(item[keyField]), item);
    }
    prevRef.current = newMap;

    if (hasChanges || !newDiffs.size) {
      // Defer to avoid synchronous setState-in-effect. A disjoint result
      // starts a fresh comparison without carrying over the previous marks.
      queueMicrotask(() =>
        setDiffs((previous) => (hasChanges || previous.size ? newDiffs : previous)),
      );
    }
  }, [items, keyField, stableNumericFields]);

  return diffs;
}

/** Get the CSS class for a diff cell highlight. */
export function diffCellClass(
  diffs: Map<string, Record<string, DiffStatus>>,
  key: string,
  field: string,
): string {
  const entry = diffs.get(key);
  if (!entry) return '';
  const status = entry[field];
  if (status === 'up') return 'bg-success/20 transition-colors duration-1000';
  if (status === 'down') return 'bg-error/20 transition-colors duration-1000';
  return '';
}
