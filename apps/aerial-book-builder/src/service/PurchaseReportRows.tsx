import { useEffect, useRef, useState, type ReactNode } from 'react';

// Even-sized groups keep stripe parity when the preceding rows leave the DOM.
const batchSize = 100;

function ReportBatch({ columns, render }: { columns: number; render: () => ReactNode }) {
  const section = useRef<HTMLTableSectionElement>(null);
  const [space, setSpace] = useState(0);
  useEffect(() => {
    const body = section.current;
    const root = body?.closest('.po-activity-scroll');
    if (!body || !root || typeof IntersectionObserver === 'undefined') return;
    // Wrapping, dates and evidence make row heights variable. Replace only
    // distant groups with their measured height and never remove keyboard focus.
    let distant = false;
    function release() {
      if (!body || !distant || body.contains(document.activeElement)) return;
      const height = body.getBoundingClientRect().height;
      if (height > 0) setSpace(height);
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry || !body.getClientRects().length) return;
        distant = !entry.isIntersecting;
        if (distant) release();
        else setSpace(0);
      },
      { root, rootMargin: '1200px 0px' },
    );
    observer.observe(body);
    body.addEventListener('focusout', release);
    return () => {
      observer.disconnect();
      body.removeEventListener('focusout', release);
    };
  }, []);
  return (
    <tbody ref={section} aria-hidden={space ? true : undefined}>
      {space ? (
        <tr>
          <td colSpan={columns} style={{ height: space, padding: 0, border: 0 }} />
        </tr>
      ) : (
        render()
      )}
    </tbody>
  );
}

export function ReportRows<Row>({
  rows,
  columns,
  printing,
  children,
}: {
  rows: Row[];
  columns: number;
  printing?: boolean;
  children: (row: Row, index: number) => ReactNode;
}) {
  if (printing) return <tbody>{rows.map(children)}</tbody>;
  return Array.from({ length: Math.ceil(rows.length / batchSize) }, (_, group) => {
    const offset = group * batchSize;
    return (
      <ReportBatch
        key={group}
        columns={columns}
        render={() =>
          rows.slice(offset, offset + batchSize).map((row, i) => children(row, offset + i))
        }
      />
    );
  });
}
