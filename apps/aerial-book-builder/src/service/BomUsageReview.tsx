import { useMemo } from 'react';
import { PlacementPage } from './BomPlacementPage';
import { usageOverlaps, type UsageConflict } from './bomUsageOverlaps';
import { visibleLines, type EditableLine, type VisibleLine } from './engineeringBomLines';
import './bomUsageReview.css';

function interval({ start, end, days }: UsageConflict) {
  if (days === 1) return '1 day · ' + start;
  if (days !== null) return days + ' days · ' + start + ' through ' + end;
  if (start) return 'From ' + start;
  if (end) return 'Through ' + end;
  return 'No date limits';
}

export function BomUsageReview({
  parent,
  rows,
  onInspect,
  onExplain,
}: {
  parent: string;
  rows: EditableLine[];
  onInspect: (entry: VisibleLine) => void;
  onExplain?: () => void;
}) {
  const { conflicts, unresolved, truncated } = useMemo(() => usageOverlaps(rows), [rows]);
  if (!conflicts.length && !unresolved.length) return null;
  const count = conflicts.length;
  const summary = count
    ? count + (truncated ? '+' : '') + (count === 1 ? ' overlapping use' : ' overlapping uses')
    : 'Check effective dates';
  function inspect(position: number) {
    const entry = visibleLines(parent, rows, new Set(), new Map())[position - 1];
    if (entry) onInspect(entry);
  }
  return (
    <section aria-label="Overlapping usage" className="bom-usage-review">
      <details>
        <summary>
          <span role="status">{summary}</span> ·{' '}
          {count === 1 ? interval(conflicts[0]) : 'Check matching references before saving'}
        </summary>
        <div className="bur-review">
          <p>
            Both dates count. Repeated references can be intentional. Signed offsets and stock units
            are shown as entered.
            {onExplain && (
              <>
                {' '}
                <button type="button" className="bom-link" onClick={onExplain}>
                  Explain in Save description
                </button>
              </>
            )}
          </p>
          {truncated && (
            <p>Showing the first {count} matches. Check the remaining references after these.</p>
          )}
          <PlacementPage rows={unresolved}>
            {({ position, line }) => (
              <p key={line.line_id}>
                Unresolved dates ·{' '}
                <button type="button" className="bom-link" onClick={() => inspect(position)}>
                  Line {position}, {line.part_number}
                </button>
              </p>
            )}
          </PlacementPage>
          <PlacementPage rows={conflicts}>
            {(issue) => (
              <div className="bur-pair" key={issue.first.position + '-' + issue.second.position}>
                <div>
                  <strong>{issue.first.line.reference}</strong>
                  <span>{interval(issue)}</span>
                  {issue.offset && <span>Includes signed offset</span>}
                </div>
                {[issue.first, issue.second].map(({ position, line }) => (
                  <div key={line.line_id}>
                    <button
                      type="button"
                      className="bom-link"
                      aria-label={'Inspect line ' + position + ', ' + line.part_number}
                      onClick={() => inspect(position)}
                    >
                      Line {position} · {line.part_number}
                    </button>
                    <span>
                      {line.quantity} {line.unit}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </PlacementPage>
        </div>
      </details>
    </section>
  );
}
