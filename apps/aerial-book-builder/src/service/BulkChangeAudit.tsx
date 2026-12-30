import type {
  ImportComparisonRow,
  ImportDecision,
  ReplacementDisposition,
} from './generated/types.gen';

export function ImportMatch({ row }: { row: ImportComparisonRow }) {
  const labels = {
    new: 'New position',
    exact: 'Exact match',
    unit_changed: 'Unit changed',
    edited: 'Quantity changed',
    sheet_repeat: 'Repeat in sheet',
    prior_import: 'Prior import',
  };
  return (
    <>
      {labels[row.match]}
      {row.prior_row !== null && <> · row {row.prior_row}</>}
      {row.prior_revision !== null && (
        <> · {row.prior_revision === 0 ? 'pc/MRP' : 'Saved revision ' + row.prior_revision}</>
      )}
      {row.prior_item && <> · item {row.prior_item}</>}
      {row.prior_quantity !== null && (
        <>
          {' '}
          · {row.prior_quantity} {row.prior_unit}
        </>
      )}
      {row.prior_proposal_id && <small> · set {row.prior_proposal_id}</small>}
      {row.match === 'unit_changed' && <> · stock unit {row.unit || 'unknown'}</>}
    </>
  );
}

export function ImportAudit({ rows }: { rows: ImportDecision[] }) {
  if (!rows.length) return null;
  return (
    <details>
      <summary>
        Worksheet · {rows.length} rows · {rows.filter((row) => row.decision === 'skip').length}{' '}
        skipped · {rows.filter((row) => row.decision === 'distinct').length} confirmed repeats
      </summary>
      <div className="bom-workflow-scroll" tabIndex={0} role="region" aria-label="Import decisions">
        <table>
          <thead>
            <tr>
              <th>Row</th>
              <th>Part</th>
              <th>Usage</th>
              <th>Comparison</th>
              <th>Decision</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.line_id}>
                <th scope="row">{row.row}</th>
                <td>{row.part_number}</td>
                <td>
                  {row.quantity} {row.declared_unit || row.unit}
                </td>
                <td>
                  <ImportMatch row={row} />
                </td>
                <td>
                  {row.decision === 'distinct' ? 'Confirmed distinct position' : row.decision}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function ReplacementAudit({ rows }: { rows: ReplacementDisposition[] }) {
  if (!rows.length) return null;
  const count = (state: ReplacementDisposition['disposition']) =>
    rows.filter((row) => row.disposition === state).length;
  return (
    <details open>
      <summary>
        {rows.length} found · {count('staged')} staged · {count('skipped')} skipped ·{' '}
        {count('stale')} stale
      </summary>
      <div
        className="bom-workflow-scroll"
        tabIndex={0}
        role="region"
        aria-label="Replacement decisions"
      >
        <table>
          <thead>
            <tr>
              <th>Parent and item</th>
              <th>Reference</th>
              <th>Original usage</th>
              <th>Replacement</th>
              <th>Decision</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={JSON.stringify([row.part_number, row.line_id])}>
                <th scope="row">
                  {i + 1}. {row.part_number} · {row.item_number || 'Unnumbered'}
                </th>
                <td>{row.reference}</td>
                <td>
                  {row.from_part} · {row.quantity} {row.unit}
                </td>
                <td>
                  {row.replacement_quantity === null
                    ? '—'
                    : [row.to_part, '·', row.replacement_quantity, row.replacement_unit].join(' ')}
                </td>
                <td>{row.disposition}</td>
                <td>{row.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
