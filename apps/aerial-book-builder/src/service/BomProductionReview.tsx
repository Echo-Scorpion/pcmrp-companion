import { useEffect, useState } from 'react';
import type { Authority } from './bomWorkflowShared';
import { localDate } from './bomWorkflowShared';
import type {
  EngineeringBom,
  PacketLine,
  ProductionMatch,
  ProductionReview,
} from './generated/types.gen';
import { useBomReviewRead } from './useBomReviewRead';
import { lookupFields, productionLookup } from './bomProductionLookup';
import { operationLabel } from './bomOperationIdentity';
import { pathLabel } from './bomOccurrenceScope';
import './bomProductionReview.css';

type Props = {
  authority: Authority;
  bom: EngineeringBom;
  revision: number;
  effectiveDate?: string;
  serial?: string;
  dirty?: boolean;
};

export default function BomProductionReview(props: Props) {
  const [open, setOpen] = useState(false);
  const [asOf, setAsOf] = useState(localDate);
  const date = props.effectiveDate ?? asOf;
  const scope = props.serial?.trim() ?? '';
  const { bom, revision } = props;
  return (
    <details className="bpr-review" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {props.effectiveDate === undefined
          ? 'Compare retained jobs with the selected revision'
          : 'Check Production Books and Work Orders'}
      </summary>
      {open && (
        <>
          <p>
            Review your retained preparations and any released jobs you can see in My Work.
            Preparation and generation do not authorize shop work. Confirm work in progress with
            Production.
          </p>
          {props.effectiveDate === undefined ? (
            <label>
              Correction effective date
              <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
            </label>
          ) : (
            <p>
              Proposed effective date {date || 'required'} ·{' '}
              {scope ? 'Serial scope ' + scope : 'All serials'}
            </p>
          )}
          {props.dirty ? (
            <p>Save this Preliminary before checking its production impact.</p>
          ) : (
            date && (
              <Selection
                {...props}
                key={JSON.stringify([
                  date,
                  scope,
                  bom.parent_part_number,
                  bom.source_fingerprint,
                  revision,
                ])}
                date={date}
                scope={scope}
              />
            )
          )}
        </>
      )}
    </details>
  );
}

function Selection({
  date,
  scope,
  authority,
  bom,
  revision,
}: Props & { date: string; scope: string }) {
  const [filter, setFilter] = useState('');
  const [pages, setPages] = useState([0]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 400);
    return () => clearTimeout(timer);
  }, []);
  const [id, setId] = useState('');
  const { id: entered, invalid } = productionLookup(filter);
  const offset = pages.at(-1) ?? 0;
  const { data, error, loading, refresh } = useBomReviewRead(
    authority,
    ready
      ? {
          action: 'production_review',
          parent_part_number: bom.parent_part_number,
          source_revision: bom.source_revision,
          source_fingerprint: bom.source_fingerprint,
          revision,
          effective_date: date,
          serial_scope: scope,
          offset,
          ...lookupFields(id),
        }
      : null,
  );
  function find() {
    if (invalid || loading) return;
    if (id === entered && offset === 0) refresh();
    setId(entered);
    setPages([0]);
  }
  return (
    <>
      <div className="bpr-actions">
        <label>
          Preparation or Work Order ID (optional)
          <input
            type="text"
            value={filter}
            placeholder="Full preparation ID or WO-…"
            maxLength={40}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                find();
              }
            }}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="settings-button"
          disabled={loading || invalid}
          onClick={find}
        >
          {entered === id
            ? 'Refresh records'
            : !entered
              ? 'Show all'
              : entered.startsWith('WO-')
                ? 'Find released job'
                : 'Find preparation'}
        </button>
      </div>
      {invalid && (
        <p role="alert">
          Use the full 32-digit preparation ID or WO- followed by 16 hexadecimal digits.
        </p>
      )}
      {(!ready || loading) && <p role="status">Checking retained documents and releases…</p>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>
            <strong>{data.correction}</strong> · {data.effective_date} ·{' '}
            {id
              ? (id.startsWith('WO-') ? 'Work Order ' : 'Preparation ') + id
              : 'Records checked on this page'}
            {' · '}
            {data.scanned} preparations
            {data.release_records_available && (
              <> · {data.dispatch_scanned ?? 0} Dispatch releases</>
            )}
          </p>
          {!data.release_records_available && (
            <p className="bpr-notice">
              Work Order Release records are unavailable. No released job status can be confirmed
              here.
            </p>
          )}
          {data.unreadable > 0 && (
            <p role="alert">
              {data.unreadable} retained records could not be verified. Review the originals before
              proceeding.
            </p>
          )}
          {!data.rows.length && (
            <p>
              No matching assembly in the records checked on this page. Other owners or older
              records may still be affected.
            </p>
          )}
          <Groups data={data} />
          {(pages.length > 1 || data.next_offset !== null) && (
            <div className="bpr-actions">
              <button
                type="button"
                className="settings-button"
                disabled={pages.length === 1}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                Newer records
              </button>
              <button
                type="button"
                className="settings-button"
                disabled={data.next_offset === null}
                onClick={() => {
                  if (data.next_offset !== null) setPages([...pages, data.next_offset]);
                }}
              >
                Older records
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

function Groups({ data }: { data: ProductionReview }) {
  return (['possible', 'uncertain', 'earlier'] as const).map((group) => {
    const rows = data.rows.filter((row) => row.overlap === group);
    return (
      rows.length > 0 && (
        <section key={group}>
          <h4>
            {
              {
                possible: 'Possible overlap',
                uncertain: 'Needs confirmation',
                earlier: 'Closed before change',
              }[group]
            }{' '}
            ({rows.length})
          </h4>
          {rows.map((row) => (
            <RecordEvidence
              key={JSON.stringify([row.preparation_id, row.packet, row.positions, row.release_id])}
              row={row}
            />
          ))}
        </section>
      )
    );
  });
}

function RecordEvidence({ row: r }: { row: ProductionMatch }) {
  return (
    <details className="bpr-record">
      <summary>
        <strong>
          {r.stage === 'released'
            ? 'Released job ' + r.release_id
            : r.kind === 'book'
              ? 'Production Book'
              : 'Individual Work Order'}
        </strong>
        {r.stage !== 'released' && (r.stage === 'generated' ? ' · Generated' : ' · Prepared')}
        {r.sales_order && ' · ' + r.sales_order}
        {' · '}
        {r.captured_revision ? 'Captured revision ' + r.captured_revision : 'Revision unconfirmed'}
        {' · '}
        {r.changes.length} line changes
      </summary>
      <p>
        {r.path.join(' › ')}
        {r.packet !== null && ' · Packet ' + r.packet}
        {r.positions.length ? ' · position ' + r.positions.join('.') : ''}
      </p>
      <p>
        {r.kind === 'dispatch' ? 'Required by' : 'Units ' + r.roots.join(', ') + ' · Sales need'}{' '}
        {r.need_by ?? 'unknown'} · {r.kind === 'dispatch' ? 'Build date' : 'Planned as of'}{' '}
        {r.prepared_for}
      </p>
      {r.release_id && (
        <p>
          {r.release_reference} · Released {r.released_on}
          {r.closed_on ? ' · Closed ' + r.closed_on : ''}
        </p>
      )}
      <ul>
        {r.evidence.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      {!!r.changes.length && (
        <div
          className="bpr-table"
          role="region"
          tabIndex={0}
          aria-label="Captured and corrected line evidence"
        >
          <table aria-label="Retained instruction comparison">
            <thead>
              <tr>
                <th scope="col">Change</th>
                <th scope="col">{r.kind === 'dispatch' ? 'At release' : 'In preparation'}</th>
                <th scope="col">In correction</th>
              </tr>
            </thead>
            <tbody>
              {r.changes.map((change, i) => (
                <tr key={i}>
                  <th scope="row">
                    {change.change === 'review' ? 'Check match' : change.change}
                    <small>
                      {change.fields
                        .map((f) => (f === 'reference' ? 'instructions' : f.replaceAll('_', ' ')))
                        .join(', ')}
                    </small>
                    <small>{change.reason}</small>
                  </th>
                  <td>
                    <Line line={change.before} />
                  </td>
                  <td>
                    <Line line={change.after} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!!r.operation_links?.length && (
        <section aria-label="Linked job instructions">
          <h5>Linked job instructions</h5>
          <p>
            Current Companion links for this job. Confirm each version with Production. The original
            release is unchanged.
          </p>
          <ul>
            {r.operation_links.map(({ path, positions, versions, instruction: ref }) => (
              <li key={ref.link_id}>
                <strong>{operationLabel(ref)}</strong>
                <p>{pathLabel(path, positions, versions)}</p>
                <p>
                  {ref.instruction_id} · version {ref.instruction_version}
                </p>
                <p className="bpr-text">{ref.fallback}</p>
                <small>
                  Linked by {ref.recorded_by} · {new Date(ref.recorded_at).toLocaleString()}
                </small>
              </li>
            ))}
          </ul>
        </section>
      )}
      {r.preparation_id && (
        <p>
          Preparation <code>{r.preparation_id}</code>
          {r.kind !== 'dispatch' && <> · Requested {new Date(r.recorded_at).toLocaleString()}</>}
        </p>
      )}
      {r.generated_ids.map((id) => (
        <p key={id}>
          Generation <code>{id}</code>
        </p>
      ))}
      <p>
        Source capture <code>{r.generation_id}</code>
      </p>
    </details>
  );
}

function Line({ line }: { line: PacketLine | null }) {
  return line ? (
    <>
      <strong>{line.part_number}</strong> · item {line.item_number || 'unspecified'} ·{' '}
      {line.quantity} {line.unit || 'unit unknown'}
      <p className="bpr-text">{line.reference || 'No line instructions'}</p>
    </>
  ) : (
    '—'
  );
}
