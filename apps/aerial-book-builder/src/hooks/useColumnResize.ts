import { useState, useCallback, useRef, useEffect, useMemo } from 'react';

interface ColumnResizeOptions {
  /** localStorage key for persisting widths */
  storageKey: string;
  /** Column definitions with initial widths */
  columns: { key: string; initialWidth: number; minWidth?: number }[];
}

interface ColumnResizeResult {
  /** Current widths keyed by column key */
  widths: Record<string, number>;
  /** Props to spread on a column border element to make it draggable */
  getResizeHandleProps: (columnKey: string) => {
    onMouseDown: (e: React.MouseEvent) => void;
    onDoubleClick: () => void;
    style: React.CSSProperties;
    className: string;
    role: string;
    'aria-label': string;
  };
}

/**
 * Hook for drag-to-resize table columns.
 * - Draggable column borders
 * - Widths persist in localStorage
 * - Double-click border to auto-size (reset to initial)
 */
export function useColumnResize({ storageKey, columns }: ColumnResizeOptions): ColumnResizeResult {
  const defaultWidths = useMemo(
    () => Object.fromEntries(columns.map((col) => [col.key, col.initialWidth])),
    [columns],
  );

  const [widths, setWidths] = useState<Record<string, number>>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, number>;
        // Merge saved with defaults (in case new columns were added)
        const merged = { ...defaultWidths };
        for (const key of Object.keys(merged)) {
          if (typeof parsed[key] === 'number' && parsed[key] > 0) {
            merged[key] = parsed[key];
          }
        }
        return merged;
      }
    } catch {
      /* fall through */
    }
    return defaultWidths;
  });

  const draggingRef = useRef<{ columnKey: string; startX: number; startWidth: number } | null>(
    null,
  );

  // Persist to localStorage when widths change
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(widths));
  }, [widths, storageKey]);

  const handleMouseDown = useCallback(
    (columnKey: string, e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = widths[columnKey] ?? defaultWidths[columnKey] ?? 100;
      draggingRef.current = { columnKey, startX, startWidth };

      const minWidth = columns.find((c) => c.key === columnKey)?.minWidth ?? 40;

      const onMouseMove = (ev: MouseEvent) => {
        if (!draggingRef.current) return;
        const delta = ev.clientX - draggingRef.current.startX;
        const newWidth = Math.max(minWidth, draggingRef.current.startWidth + delta);
        setWidths((prev) => ({ ...prev, [draggingRef.current!.columnKey]: newWidth }));
      };

      const onMouseUp = () => {
        draggingRef.current = null;
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };

      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    },
    [widths, columns, defaultWidths],
  );

  const handleDoubleClick = useCallback(
    (columnKey: string) => {
      setWidths((prev) => ({
        ...prev,
        [columnKey]: defaultWidths[columnKey] ?? 100,
      }));
    },
    [defaultWidths],
  );

  const getResizeHandleProps = useCallback(
    (columnKey: string) => ({
      onMouseDown: (e: React.MouseEvent) => handleMouseDown(columnKey, e),
      onDoubleClick: () => handleDoubleClick(columnKey),
      style: {
        position: 'absolute' as const,
        right: 0,
        top: 0,
        bottom: 0,
        width: '4px',
        cursor: 'col-resize' as const,
      },
      className: 'hover:bg-sky/30 transition-colors',
      role: 'separator',
      'aria-label': `Resize ${columnKey} column`,
    }),
    [handleMouseDown, handleDoubleClick],
  );

  return { widths, getResizeHandleProps };
}
