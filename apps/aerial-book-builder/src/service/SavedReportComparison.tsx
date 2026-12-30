import { useEffect, useMemo, useRef, useState } from 'react';
import { PartNumberLink } from './PartNumberLink';
import { compareReports, type SavedReport } from './reportComparison';
import type { ReportReference } from './reportProtocol';
import type { ServiceReportSession } from './reportSession';
import type { ReportTableRow } from './generated/types.gen';

const labels = { table: 'Table', prepare: 'Preparation', generate: 'PDF' };
const pageSize = 100;
function caption(row: ReportReference) {
  return [
    labels[row.operation],
    row.scope_label,
    new Date(row.at).toLocaleString(),
    row.job_id.slice(0, 8),
  ].join(' · ');
}
function Filters({
  label,
  report,
  origin,
}: {
  label: string;
  report: SavedReport;
  origin: ReportReference;
}) {
  return (
    <div className="min-w-0 break-words">
      <h4 className="font-semibold text-lift">
        {label} · {labels[origin.operation]} · {origin.business_date}
      </h4>
      <p>
        {report.scope.sales_order?.length
          ? 'Sales Orders ' + report.scope.sales_order.join(', ')
          : 'Root parts ' + report.scope.aerials?.join(', ')}
      </p>
      <p>Units · {report.scope.unit_types?.join(', ') || 'All'}</p>
      <p>Part types · {report.filter_types.join(', ') || 'All'}</p>
      <p>
        {report.filter_needs_only ? 'Needs manufacturing only' : 'All quantities'} · Search{' '}
        {report.filter_search === null
          ? 'unknown'
          : report.filter_search
            ? '“' + report.filter_search + '”'
            : 'off'}
      </p>
      <p>
        {report.items.length} rows · Policy {origin.policy_revision} · Source{' '}
        {origin.generation_id.slice(0, 10)}
      </p>
    </div>
  );
}

type Change = ReturnType<typeof compareReports>['changed'][number];
type Line = { kind: 'Added' | 'Removed' | 'Changed'; row: ReportTableRow; change?: Change };
function Numeric({ line, field }: { line: Line; field: keyof Change['delta'] }) {
  const change = line.change;
  if (!change || change.delta[field] === '0') return <>{line.row[field]}</>;
  const delta = change.delta[field];
  return (
    <span>
      {change.before[field]} → {change.after[field]}{' '}
      <span className="text-steel">
        ({delta.startsWith('-') ? '' : '+'}
        {delta})
      </span>
    </span>
  );
}
function Differences({
  left,
  right,
  baseline,
  selected,
}: {
  left: SavedReport;
  right: SavedReport;
  baseline: ReportReference;
  selected: ReportReference;
}) {
  const [page, setPage] = useState(0);
  const comparison = useMemo(() => compareReports(left, right), [left, right]);
  const { sameScope, filters, added, removed, changed, rootsChanged } = comparison;
  const rows: Line[] = [
    ...added.map((row) => ({ kind: 'Added' as const, row })),
    ...removed.map((row) => ({ kind: 'Removed' as const, row })),
    ...changed.map((change) => ({ kind: 'Changed' as const, row: change.after, change })),
  ];
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2 text-xs text-steel max-h-48 overflow-auto rounded bg-surface-2 p-3">
        <Filters label="Baseline" report={left} origin={baseline} />
        <Filters label="Selected" report={right} origin={selected} />
      </div>
      {!sameScope ? (
        <p className="text-amber-300" role="status">
          Scope differs. Choose the same orders or root parts and unit types to compare rows.
        </p>
      ) : (
        <>
          {(filters.length > 0 || rootsChanged) && (
            <div role="status" className="space-y-1 text-amber-300">
              {filters.length > 0 && <p>Check filters first · {filters.join(' · ')}</p>}
              {rootsChanged && <p>The selected orders resolved to different root parts.</p>}
              <p>
                Added and removed rows describe visible membership. A difference alone cannot
                establish a stock change.
              </p>
            </div>
          )}
          <p className="font-medium text-lift" role="status">
            {added.length} added · {removed.length} removed · {changed.length} changed
          </p>
          <p className="text-xs text-steel">
            Baseline → selected. Required is demand. Eligible on hand is stock. To make reflects the
            full allocation.
            {baseline.generation_id !== selected.generation_id && ' Source changed.'}
            {baseline.policy_revision !== selected.policy_revision && ' Policy changed.'}
            {baseline.business_date !== selected.business_date && ' Planning date changed.'}
          </p>
          {rows.length ? (
            <div className="overflow-auto max-h-80">
              <table
                className="workspace-data w-full text-left text-sm tabular-nums"
                aria-label="Saved Report differences"
              >
                <thead className="sticky top-0 bg-surface-2">
                  <tr>
                    {['Change', 'Part', 'Required', 'Eligible on hand', 'To make', 'Lead days'].map(
                      (name) => (
                        <th scope="col" className="p-2" key={name}>
                          {name}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(page * pageSize, (page + 1) * pageSize).map((line) => {
                    const { row, change } = line;
                    const before = change?.before;
                    return (
                      <tr key={row.part_number}>
                        <td className="p-2">{line.kind}</td>
                        <th scope="row" className="p-2 font-normal">
                          <PartNumberLink partNumber={row.part_number} />
                          <div className="max-w-72 whitespace-normal text-xs text-steel">
                            {before &&
                              before.description !== row.description &&
                              before.description + ' → '}
                            {row.description}
                            <br />
                            {before &&
                              before.ticket_type !== row.ticket_type &&
                              before.ticket_type + ' → '}
                            {row.ticket_type}
                          </div>
                        </th>
                        {(['qty_required', 'on_hand', 'net_needed', 'lead_days'] as const).map(
                          (field) => (
                            <td className="p-2" key={field}>
                              <Numeric line={line} field={field} />
                              {field === 'lead_days' &&
                                before &&
                                before.lead_source !== row.lead_source && (
                                  <div className="text-xs text-steel">
                                    {before.lead_source.replaceAll('_', ' ')} →{' '}
                                    {row.lead_source.replaceAll('_', ' ')}
                                  </div>
                                )}
                            </td>
                          ),
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p>All visible rows match.</p>
          )}
          {rows.length > pageSize && (
            <div className="flex items-center gap-3">
              <button
                className="workspace-button"
                disabled={!page}
                onClick={() => setPage(page - 1)}
              >
                Previous differences
              </button>
              <span>
                {page * pageSize + 1}–{Math.min((page + 1) * pageSize, rows.length)} of{' '}
                {rows.length}
              </span>
              <button
                className="workspace-button"
                disabled={(page + 1) * pageSize >= rows.length}
                onClick={() => setPage(page + 1)}
              >
                Next differences
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function SavedReportComparison({
  selected,
  references,
  session,
}: {
  selected: ReportReference;
  references: readonly ReportReference[];
  session: ServiceReportSession;
}) {
  const choices = references.filter(
    (item) => item.state === 'completed' && item.job_id !== selected.job_id,
  );
  const [id, setId] = useState('');
  const baseline = choices.find((item) => item.job_id === id);
  const [result, setResult] = useState<
    { left: SavedReport; right: SavedReport } | 'loading' | 'error' | null
  >(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function compare() {
    if (!baseline) return;
    active.current?.abort();
    const stop = new AbortController();
    active.current = stop;
    setResult('loading');
    try {
      const left = await session.snapshot(baseline, stop.signal);
      const right = await session.snapshot(selected, stop.signal);
      if (!stop.signal.aborted) setResult({ left, right });
    } catch {
      if (!stop.signal.aborted) setResult('error');
    }
  }
  if (!choices.length) return null;
  return (
    <details className="rounded border border-surface-3 p-3 text-sm space-y-3">
      <summary className="cursor-pointer font-medium text-lift">Compare saved reports</summary>
      <p className="text-xs text-steel">
        Compare saved rows and filters with the selected record. Tables include all calculated rows.
        PDFs and preparations use the saved selection.
      </p>
      <div className="flex flex-wrap gap-3 items-end">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-steel">
          Baseline report
          <select
            className="min-w-0 w-full rounded border border-surface-3 p-2 bg-surface-1 text-lift"
            value={baseline?.job_id ?? ''}
            onChange={(event) => {
              active.current?.abort();
              setId(event.target.value);
              setResult(null);
            }}
          >
            <option value="">Choose from history</option>
            {choices.map((item) => (
              <option key={item.job_id} value={item.job_id}>
                {caption(item)}
              </option>
            ))}
          </select>
        </label>
        <button
          className="workspace-button"
          disabled={!baseline || result === 'loading'}
          onClick={() => void compare()}
        >
          Compare rows
        </button>
      </div>
      {baseline &&
        (result === 'loading' ? (
          <p role="status">Reading both saved Reports…</p>
        ) : result === 'error' ? (
          <p role="alert">The two saved Reports could not be verified. Reconnect and try again.</p>
        ) : (
          result && (
            <Differences
              left={result.left}
              right={result.right}
              baseline={baseline}
              selected={selected}
            />
          )
        ))}
    </details>
  );
}
