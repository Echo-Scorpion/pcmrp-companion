import { useState } from 'react';
import { describeReason, lineName, operation, type PlanningEditor } from './planningDraft';
import type { ScheduleLine } from './generated/types.gen';

function groups(lines: ScheduleLine[]) {
  // Purchase sizing belongs to the entire net material plan. Never add up a
  // rounded lot copied onto several occurrences of the same part.
  const byPart = new Map<string, ScheduleLine[]>();
  const result: ScheduleLine[][] = [];
  for (const line of [...lines].sort((a, b) => {
    const left = a.timing.latest_start;
    const right = b.timing.latest_start;
    if (left == null || right == null) return Number(left == null) - Number(right == null);
    return left.localeCompare(right);
  })) {
    if (line.action === 'covered' && !line.issues.length) continue;
    if (line.action === 'buy') {
      const group = byPart.get(line.part_number);
      if (group) {
        group.push(line);
        continue;
      }
      const buy = [line];
      byPart.set(line.part_number, buy);
      result.push(buy);
    } else result.push([line]);
  }
  return result;
}

export function PlanningReleases({ run, inspect }: Pick<PlanningEditor, 'run' | 'inspect'>) {
  const [limit, setLimit] = useState(50);
  const lines = run.projection.lines ?? [];
  const rows = groups(lines);
  return (
    <section className="pp-stack" aria-label="Proposed releases">
      <h3>Supplier releases and jobs</h3>
      <p>
        Start with the earliest release date. Each buy shows the rounded quantity for the entire
        material plan once. Expand a part to trace the selected requirements.
      </p>
      <small>
        Late or unconfirmed receipts are listed for follow-up. Nothing here sends an order or
        dispatches work.
      </small>
      {!rows.length ? (
        <p>Existing stock and receipts cover this scope without a release.</p>
      ) : (
        <div className="pp-table" role="region" tabIndex={0} aria-label="Release dates">
          <table>
            <thead>
              <tr>
                <th>Release by</th>
                <th>Part</th>
                <th>Action</th>
                <th>Finite finish</th>
                <th>Trace</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((group) => {
                const line = group[0];
                const buy = line.action === 'buy';
                const rule = run.draft.rules?.find((row) => row.part_number === line.part_number);
                const alerts = [...new Set(group.flatMap((row) => row.issues))];
                return (
                  <tr key={line.line_id}>
                    <td>
                      {line.action === 'covered'
                        ? 'Check receipt'
                        : (line.timing.latest_start ?? 'Unknown')}
                    </td>
                    <th scope="row">
                      <button
                        type="button"
                        className="pp-link"
                        onClick={() => inspect(line.line_id)}
                      >
                        {line.part_number}
                      </button>
                      {line.center && <small>{line.center}</small>}
                      {rule?.supplier_id && <small>Lead from {rule.supplier_id}</small>}
                    </th>
                    <td>
                      {operation[line.action]}{' '}
                      {buy
                        ? line.purchase_quantity == null
                          ? 'quantity needs review'
                          : line.purchase_quantity + ' ' + (line.purchase_unit ?? '')
                        : line.action === 'covered'
                          ? null
                          : line.shortage + ' ' + (line.unit ?? '')}
                      {!!alerts.length && (
                        <small className="pp-caution">
                          {alerts.map(describeReason).join(' · ')}
                        </small>
                      )}
                    </td>
                    <td>
                      {group.length > 1 ? 'See trace' : (line.timing.finite_finish ?? 'Unknown')}
                    </td>
                    <td>
                      <details>
                        <summary>
                          {group.length} {group.length === 1 ? 'requirement' : 'requirements'}
                        </summary>
                        {group.map((row) => (
                          <div key={row.line_id}>
                            <button
                              type="button"
                              className="pp-link"
                              onClick={() => inspect(row.line_id)}
                            >
                              {lineName(lines, row.line_id)} · {row.demand_id}
                            </button>
                            <small>
                              Short {row.shortage} {row.unit} · Release{' '}
                              {row.timing.latest_start ?? 'unknown'} · Need{' '}
                              {row.timing.need_by ?? 'unknown'}
                              {row.timing.build_by &&
                                row.timing.build_by !== row.timing.need_by && (
                                  <> · Build by {row.timing.build_by}</>
                                )}{' '}
                              · Finish {row.timing.finite_finish ?? 'unknown'}
                            </small>
                          </div>
                        ))}
                      </details>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > limit && (
        <button type="button" className="settings-button" onClick={() => setLimit(limit + 50)}>
          Show more releases
        </button>
      )}
    </section>
  );
}
