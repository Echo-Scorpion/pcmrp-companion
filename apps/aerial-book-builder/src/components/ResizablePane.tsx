import { useState, useCallback, useRef, useEffect, type ReactNode } from 'react';

interface ResizablePaneProps {
  /** Content for the left/first pane */
  left: ReactNode;
  /** Content for the right/second pane */
  right: ReactNode;
  /** localStorage key for persisting the split position */
  storageKey: string;
  /** Initial width of the left pane in pixels (default: 288 = w-72) */
  initialLeftWidth?: number;
  /** Minimum width of the left pane in pixels (default: 200) */
  minLeftWidth?: number;
  /** Maximum width of the left pane in pixels (default: 600) */
  maxLeftWidth?: number;
  /** Orientation: horizontal splits left/right, vertical splits top/bottom (default: horizontal) */
  direction?: 'horizontal' | 'vertical';
}

/**
 * Draggable divider between two child elements with min/max constraints.
 * Pane widths persist in localStorage.
 */
export function ResizablePane({
  left,
  right,
  storageKey,
  initialLeftWidth = 288,
  minLeftWidth = 200,
  maxLeftWidth = 600,
  direction = 'horizontal',
}: ResizablePaneProps) {
  const [leftSize, setLeftSize] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const n = Number(saved);
        if (Number.isFinite(n) && n >= minLeftWidth && n <= maxLeftWidth) {
          return n;
        }
      }
    } catch {
      /* fall through */
    }
    return initialLeftWidth;
  });

  const draggingRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Persist to localStorage
  useEffect(() => {
    localStorage.setItem(storageKey, String(leftSize));
  }, [leftSize, storageKey]);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      draggingRef.current = true;

      const onMouseMove = (ev: MouseEvent) => {
        if (!draggingRef.current || !containerRef.current) return;
        const rect = containerRef.current.getBoundingClientRect();
        const pos = direction === 'horizontal' ? ev.clientX - rect.left : ev.clientY - rect.top;
        const clamped = Math.min(maxLeftWidth, Math.max(minLeftWidth, pos));
        setLeftSize(clamped);
      };

      const onMouseUp = () => {
        draggingRef.current = false;
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };

      document.body.style.cursor = direction === 'horizontal' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    },
    [direction, minLeftWidth, maxLeftWidth],
  );

  const isHorizontal = direction === 'horizontal';

  return (
    <div
      ref={containerRef}
      className={`flex ${isHorizontal ? 'flex-row' : 'flex-col'} h-full w-full`}
    >
      {/* Left / Top pane */}
      <div
        className="shrink-0 overflow-hidden"
        style={isHorizontal ? { width: leftSize } : { height: leftSize }}
      >
        {left}
      </div>

      {/* Divider */}
      <div
        onMouseDown={handleMouseDown}
        className={`shrink-0 bg-surface-3 hover:bg-sky/30 transition-colors ${
          isHorizontal ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize'
        }`}
        role="separator"
        aria-label="Resize pane"
        aria-orientation={isHorizontal ? 'vertical' : 'horizontal'}
      />

      {/* Right / Bottom pane */}
      <div className="flex-1 min-w-0 min-h-0 overflow-hidden">{right}</div>
    </div>
  );
}
