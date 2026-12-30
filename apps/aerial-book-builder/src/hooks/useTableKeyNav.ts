import { useState, useCallback, useEffect, useRef } from 'react';

export interface TableKeyNavOptions {
  /** Total number of rows in the table. */
  rowCount: number;
  /** Called when Enter is pressed on a focused row. */
  onEnter?: (index: number) => void;
  /** Called when Space is pressed on a focused row (e.g. toggle selection). */
  onSpace?: (index: number) => void;
  /** Called when Ctrl+A is pressed to select all visible rows. */
  onSelectAll?: () => void;
  /** Called when Ctrl+Shift+A is pressed to deselect all rows. */
  onDeselectAll?: () => void;
  /** Called when Shift+F10 is pressed to open context menu on focused row. */
  onContextMenu?: (index: number) => void;
  /** Ref to the scrollable container for scrolling focused row into view. */
  scrollRef?: React.RefObject<HTMLElement | null>;
  /** Row height in pixels for scroll calculations. */
  rowHeight?: number;
}

/**
 * Hook for keyboard-first table navigation.
 *
 * Returns the focused row index and a keydown handler to attach
 * to the table container. Arrow Up/Down moves focus, Home/End
 * jumps to first/last row, Enter/Space trigger callbacks.
 */
export function useTableKeyNav({
  rowCount,
  onEnter,
  onSpace,
  onSelectAll,
  onDeselectAll,
  onContextMenu,
  scrollRef,
  rowHeight = 36,
}: TableKeyNavOptions) {
  const [rawFocusedIndex, setFocusedIndex] = useState<number | null>(null);
  // Clamp focused index to valid range when row count shrinks
  const focusedIndex =
    rawFocusedIndex !== null && rawFocusedIndex >= rowCount
      ? rowCount > 0
        ? rowCount - 1
        : null
      : rawFocusedIndex;
  const focusedRef = useRef(focusedIndex);
  useEffect(() => {
    focusedRef.current = focusedIndex;
  }, [focusedIndex]);

  const scrollToIndex = useCallback(
    (index: number) => {
      const el = scrollRef?.current;
      if (!el) return;
      const rowTop = index * rowHeight;
      const rowBottom = rowTop + rowHeight;
      if (rowTop < el.scrollTop) {
        el.scrollTo({ top: rowTop });
      } else if (rowBottom > el.scrollTop + el.clientHeight) {
        el.scrollTo({ top: rowBottom - el.clientHeight });
      }
    },
    [scrollRef, rowHeight],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Don't capture when focus is inside an input/textarea/select
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (rowCount === 0) return;

      // Ctrl+A / Ctrl+Shift+A for select all / deselect all
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        if (e.shiftKey) {
          onDeselectAll?.();
        } else {
          onSelectAll?.();
        }
        return;
      }

      // Shift+F10 for context menu on focused row
      if (e.key === 'F10' && e.shiftKey && focusedRef.current !== null) {
        e.preventDefault();
        onContextMenu?.(focusedRef.current);
        return;
      }

      switch (e.key) {
        case 'ArrowDown': {
          e.preventDefault();
          const next =
            focusedRef.current === null ? 0 : Math.min(focusedRef.current + 1, rowCount - 1);
          setFocusedIndex(next);
          scrollToIndex(next);
          break;
        }
        case 'ArrowUp': {
          e.preventDefault();
          const next = focusedRef.current === null ? 0 : Math.max(focusedRef.current - 1, 0);
          setFocusedIndex(next);
          scrollToIndex(next);
          break;
        }
        case 'Home': {
          e.preventDefault();
          setFocusedIndex(0);
          scrollToIndex(0);
          break;
        }
        case 'End': {
          e.preventDefault();
          const last = rowCount - 1;
          setFocusedIndex(last);
          scrollToIndex(last);
          break;
        }
        case 'Enter': {
          if (focusedRef.current !== null) {
            e.preventDefault();
            onEnter?.(focusedRef.current);
          }
          break;
        }
        case ' ': {
          if (focusedRef.current !== null) {
            e.preventDefault();
            onSpace?.(focusedRef.current);
          }
          break;
        }
      }
    },
    [rowCount, onEnter, onSpace, onSelectAll, onDeselectAll, onContextMenu, scrollToIndex],
  );

  return { focusedIndex, setFocusedIndex, handleKeyDown };
}

/** Returns the CSS class for a focused row's ring indicator. */
export function focusRingClass(focusedIndex: number | null, rowIndex: number): string {
  return focusedIndex === rowIndex ? 'ring-1 ring-sky ring-inset' : '';
}
