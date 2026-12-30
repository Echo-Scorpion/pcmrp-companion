import { useState, type ReactNode } from 'react';
import './bomPlacementPage.css';

export function PlacementPage<T>({
  rows,
  children,
}: {
  rows: T[];
  children: (entry: T, index: number) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const size = 8;
  const start = Math.max(0, Math.min(page, Math.ceil(rows.length / size) - 1)) * size;
  return (
    <>
      <div className="bom-placements">
        {rows.slice(start, start + size).map((row, i) => children(row, start + i))}
      </div>
      {rows.length > size && (
        <div className="bom-placement-pages">
          <button
            type="button"
            className="settings-button"
            disabled={!start}
            onClick={() => setPage(start / size - 1)}
          >
            Previous
          </button>
          <span aria-live="polite">
            {start + 1}–{Math.min(start + size, rows.length)} of {rows.length}
          </span>
          <button
            type="button"
            className="settings-button"
            disabled={start + size >= rows.length}
            onClick={() => setPage(start / size + 1)}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}
