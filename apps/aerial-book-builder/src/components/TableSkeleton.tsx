interface TableSkeletonProps {
  /** Number of skeleton rows to render (default: 8) */
  rowCount?: number;
  /** Number of columns per row */
  columnCount: number;
  /** CSS grid-template-columns value */
  gridTemplate: string;
  /** Row height in pixels (default: 36) */
  rowHeight?: number;
}

/**
 * Shared skeleton loading component for virtualized tables.
 * Renders animated pulse rows with zebra striping.
 */
export function TableSkeleton({
  rowCount = 8,
  columnCount,
  gridTemplate,
  rowHeight = 36,
}: TableSkeletonProps) {
  return (
    <div className="flex flex-col">
      {Array.from({ length: rowCount }, (_, i) => (
        <div
          key={`row-${i}`}
          className={`grid items-center px-4 ${i % 2 === 0 ? 'bg-graphite' : 'bg-surface-1'}`}
          style={{ gridTemplateColumns: gridTemplate, height: rowHeight }}
        >
          {Array.from({ length: columnCount }, (_, j) => (
            <div
              key={`col-${j}`}
              className="h-4 bg-surface-3 rounded animate-pulse"
              style={{ width: j === 1 ? '70%' : j === 0 ? '50%' : '40%' }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
