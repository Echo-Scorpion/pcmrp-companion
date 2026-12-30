import { RecoveryHelp } from './guides/PageHelp';
import { useMemo, useState } from 'react';
import { receiptName } from './supplyPreview';
import { ArrowRight, TriangleAlert } from 'lucide-react';
import type { ScheduleRun, ScheduleLine, ScheduleReceipt, PartRule } from './generated/types.gen';
import {
  demandName,
  describeReason,
  lineName,
  operation,
  updateRule,
  type PlanningEditor,
} from './planningDraft';

function Late({ line }: { line: ScheduleLine }) {
  const delay = line.timing.days_late;
  if (delay == null) return null;
  return delay ? (
    <span className="pp-caution">
      {delay} {delay === 1 ? 'day' : 'days'} late
    </span>
  ) : (
    <span>On time</span>
  );
}

export function PlanComparison({ run, inspect }: Pick<PlanningEditor, 'run' | 'inspect'>) {
  const lines = run.projection.lines ?? [];
  const roots = lines.filter((line) => !line.parent_id);
  return (
    <section aria-label="Compared finish dates" className="pp-comparison">
      {roots.map((line) => {
        const { need_by, latest_start, forward_finish, finite_finish, limiting } = line.timing;
        const source = run.projection.sources.find((row) => row.demand_id === line.demand_id);
        return (
          <div key={line.line_id} className="pp-summary">
            <div>
              <strong>
                {line.part_number} · {source?.reference}
              </strong>
              <small>
                {operation[line.action]} {line.action === 'covered' ? line.gross : line.shortage}{' '}
                {line.unit}
              </small>
            </div>
            <div>
              <small>Required</small>
              {need_by ?? 'Missing'}
            </div>
            <div>
              <small>Latest start</small>
              {latest_start ?? 'Unknown'}
            </div>
            <div>
              <small>Forward finish</small>
              {forward_finish ?? 'Unknown'}
            </div>
            <div>
              <small>Finite finish</small>
              <strong>{finite_finish ?? 'Unknown'}</strong> <Late line={line} />
            </div>
            {limiting && (
              <button type="button" className="pp-link" onClick={() => inspect(limiting)}>
                Waiting on {lineName(lines, limiting)} <ArrowRight size={13} />
              </button>
            )}
          </div>
        );
      })}
      <small>
        Latest starts work back from the required date. Forward dates use working days. Finite dates
        also respect available slots.
        {roots.some((r) => (r.timing.days_late ?? 0) > 0) && (
          <RecoveryHelp topic="trouble-planning" />
        )}
      </small>
    </section>
  );
}

type EditLine = PlanningEditor & { line: ScheduleLine };
function Assumptions({ draft, update, line }: EditLine) {
  const rule: PartRule = draft.rules?.find((row) => row.part_number === line.part_number) ?? {
    part_number: line.part_number,
  };
  const approved = line.approved.findIndex(
    (item) => item.supplier_id === (rule.supplier_id ?? null),
  );
  const choice = rule.use_approved ? String(approved) : rule.days != null ? 'manual' : 'base';
  function apply(next: PartRule) {
    update(updateRule(draft, next));
  }
  return (
    <section className="pp-section">
      <h3>Test part settings</h3>
      <p>
        Changes apply to every occurrence of {line.part_number} in this scenario. Run the comparison
        again to see their effect.
      </p>
      <div className="pp-fields">
        <label>
          Lead time
          <select
            value={choice}
            onChange={(e) => {
              const basis = e.target.value;
              const selected = line.approved[Number(basis)];
              apply({
                ...rule,
                use_approved: !!selected,
                supplier_id: selected?.supplier_id,
                days: basis === 'manual' ? line.lead_days : undefined,
              });
            }}
          >
            <option value="base">
              {describeReason(line.configured_source)} · {line.configured_days} days
            </option>
            {line.approved.map((row, index) => (
              <option value={index} key={index}>
                Approved {row.kind} · {row.days} days
                {row.supplier_id ? ' · ' + row.supplier_id : ''}
              </option>
            ))}
            <option value="manual">Scenario override</option>
          </select>
        </label>
        {choice === 'manual' && (
          <label>
            Override days
            <input
              type="number"
              min={0}
              max={3650}
              step={1}
              value={rule.days ?? ''}
              onChange={(e) => apply({ ...rule, days: Number(e.target.value) })}
            />
          </label>
        )}
        {line.action !== 'job' && (
          <label>
            Safety stock ({line.unit ?? 'units'})
            <input
              inputMode="decimal"
              placeholder={'Current ' + line.minimum}
              value={rule.minimum ?? ''}
              maxLength={28}
              onChange={(e) => apply({ ...rule, minimum: e.target.value || undefined })}
            />
          </label>
        )}
        {(line.action === 'make' || line.action === 'job') && (
          <label>
            Work center
            <select
              value={rule.center ?? ''}
              onChange={(e) => apply({ ...rule, center: e.target.value || undefined })}
            >
              <option value="">Unassigned</option>
              {draft.calendars?.map((c) => (
                <option key={c.name}>{c.name}</option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="settings-button"
          onClick={() => apply({ part_number: line.part_number })}
        >
          Reset part
        </button>
      </div>
      <small>
        Configured leads use a part override, then pc/MRP, part type or fallback. Fractional days
        round up. Select an approved observation to use it here.
      </small>
    </section>
  );
}

function Receipt({ row, editor }: { row: ScheduleReceipt; editor: EditLine }) {
  const { run, draft, line, update } = editor;
  const moves = draft.deliveries ?? [];
  const proposed = moves.find((m) => m.supply_id === row.supply_id);
  const portion = moves.some((m) => 'proposal:' + m.supply_id === row.supply_id);
  const unit = line.unit ?? 'units';
  return (
    <div className="pp-receipt">
      {row.date_locked && (
        <small className="pp-caution">
          pc/MRP date lock · A receipt change here is for comparison only.
        </small>
      )}
      <div className="pp-row pp-spread">
        <strong>{receiptName(row.supply_id)}</strong>
        <span>Available {row.available_on ?? 'date unknown'}</span>
      </div>
      <p>
        {row.allocated} {unit} applied here · {row.outstanding} open · {row.remaining} unallocated
      </p>
      {row.pegged_to && <small>Reserved for {row.pegged_to}</small>}
      {!!row.reasons.length && <small>{row.reasons.map(describeReason).join(' · ')}</small>}
      {!row.eligible && <strong className="pp-caution">Ineligible supply</strong>}
      {portion && <small>Proposed split</small>}
      {row.eligible && run.inputs.purchasing && !portion && (
        <details>
          <summary>Test receipt</summary>
          <form
            className="pp-section"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const proposal = {
                supply_id: row.supply_id,
                quantity: String(data.get('quantity')).trim(),
                available_on: String(data.get('date')),
                keep_balance: data.has('keep'),
              };
              update({
                ...draft,
                deliveries: [...moves.filter((m) => m.supply_id !== row.supply_id), proposal],
              });
            }}
          >
            <div className="pp-fields">
              <label>
                Proposed quantity ({unit})
                <input
                  name="quantity"
                  inputMode="decimal"
                  required
                  maxLength={28}
                  defaultValue={proposed?.quantity ?? row.outstanding}
                />
              </label>
              <label>
                Proposed receipt date
                <input
                  name="date"
                  type="date"
                  min={run.projection.business_date}
                  required
                  defaultValue={proposed?.available_on ?? line.timing.need_by ?? ''}
                />
              </label>
            </div>
            <label className="pp-check">
              <input type="checkbox" name="keep" defaultChecked={proposed?.keep_balance ?? true} />{' '}
              Keep the balance on its original date
            </label>
            <small>
              Clear to reduce the outstanding quantity. Original order pegs stay in place. The buyer
              must confirm any real change.
            </small>
            <div className="pp-row">
              <button className="settings-button">Stage receipt</button>
              {proposed && (
                <button
                  type="button"
                  className="pp-link"
                  onClick={() =>
                    update({ ...draft, deliveries: moves.filter((m) => m !== proposed) })
                  }
                >
                  Remove proposal
                </button>
              )}
            </div>
          </form>
        </details>
      )}
      {proposed && (
        <small>
          Staged {proposed.quantity} {unit} for {proposed.available_on} ·{' '}
          {proposed.keep_balance ? 'keep balance' : 'reduce balance'}
        </small>
      )}
    </div>
  );
}

function Evidence(props: EditLine) {
  const { run, line, inspect } = props;
  const { timing } = line;
  const lines = run.projection.lines ?? [];
  const source = run.projection.sources.find((row) => row.demand_id === line.demand_id);
  const supply = line.receipts;
  const work = line.action === 'job' || line.action === 'make';
  return (
    <div className="pp-evidence">
      <div className="pp-row pp-spread">
        <h3>
          {line.part_number} · {line.description || operation[line.action]}
        </h3>
        <Late line={line} />
      </div>
      <p>
        {demandName(source)}
        {source && (
          <>
            {' '}
            · {source.quantity} {source.unit} · Required {source.required_on ?? 'date missing'}
          </>
        )}
      </p>
      <details className="pp-source-ids">
        <summary>Source IDs</summary>
        <div>
          Occurrence <code>{line.line_id}</code>
        </div>
        {line.demand_id !== line.line_id && (
          <div>
            Demand <code>{line.demand_id}</code>
          </div>
        )}
        {supply.map((row) => (
          <div key={row.supply_id}>
            Receipt <code>{row.supply_id}</code>
          </div>
        ))}
      </details>
      {line.parent_id && (
        <button type="button" className="pp-link" onClick={() => inspect(line.parent_id!)}>
          Used by {lineName(lines, line.parent_id)}
        </button>
      )}
      <dl className="pp-metrics">
        <div>
          <dt>Required</dt>
          <dd>
            {line.gross} {line.unit}
          </dd>
        </div>
        <div>
          <dt>Stock applied</dt>
          <dd>{line.allocated_stock}</dd>
        </div>
        <div>
          <dt>{line.action === 'job' ? 'Released' : 'Short here'}</dt>
          <dd>{line.shortage}</dd>
        </div>
        <div>
          <dt>Eligible on hand</dt>
          <dd>{line.on_hand}</dd>
        </div>
        <div>
          <dt>Safety stock</dt>
          <dd>{line.minimum}</dd>
        </div>
        <div>
          <dt>Maximum</dt>
          <dd>{line.maximum ?? 'Unset'}</dd>
        </div>
        <div>
          <dt>Open supply</dt>
          <dd>{line.open_supply}</dd>
        </div>
        <div>
          <dt>Stock deficit</dt>
          <dd>{line.deficit}</dd>
        </div>
        <div>
          <dt>Plan shortage</dt>
          <dd>{line.total_shortage}</dd>
        </div>
      </dl>
      {line.action === 'buy' && (
        <p>
          <strong>Supplier release by {timing.latest_start ?? 'unknown'}</strong> · Suggested
          purchase for the whole material plan {line.purchase_quantity ?? 'needs review'}{' '}
          {line.purchase_unit}.
        </p>
      )}
      {work && (
        <p>
          <strong>
            {line.action === 'job' ? 'Released job' : 'Suggested job'} · {line.shortage} {line.unit}
          </strong>{' '}
          · {line.center ?? 'Unassigned center'}
        </p>
      )}
      {line.action !== 'covered' && (
        <p>
          {describeReason(line.lead_source)} · {line.lead_days} {work ? 'working' : 'elapsed'} days
        </p>
      )}
      <p>
        Need by {timing.need_by ?? 'unknown'}
        {timing.build_by && timing.build_by !== timing.need_by && (
          <> · Build by {timing.build_by}</>
        )}
        {' · '}Latest start {timing.latest_start ?? 'unknown'}
      </p>
      <p>
        Forward {timing.forward_start ?? 'unknown'} – {timing.forward_finish ?? 'unknown'} · Finite{' '}
        {timing.finite_start ?? 'unknown'} – {timing.finite_finish ?? 'unknown'}
      </p>
      {!!line.predecessors.length && (
        <div className="pp-row">
          Depends on
          {line.predecessors.map((id) => (
            <button type="button" key={id} className="pp-link" onClick={() => inspect(id)}>
              {lineName(lines, id)}
            </button>
          ))}
        </div>
      )}
      {timing.limiting && (
        <button type="button" className="pp-link" onClick={() => inspect(timing.limiting!)}>
          Waiting on {lineName(lines, timing.limiting)}
        </button>
      )}
      {timing.capacity_wait > 0 && (
        <p>
          {timing.capacity_wait} working days waiting for {line.center} ·{' '}
          {timing.conflicts.map((id) => lineName(lines, id)).join(', ')}
        </p>
      )}
      {!!line.issues.length && (
        <p className="pp-caution">
          <TriangleAlert size={14} /> {line.issues.map(describeReason).join(' · ')}
        </p>
      )}
      {!!line.missing_components.length && (
        <p>Missing records for {line.missing_components.join(', ')}</p>
      )}
      {!!supply.length && (
        <section className="pp-section">
          <h3>Purchase receipts</h3>
          <small>
            Late receipts can still cover quantity. Check the date before proposing another buy.
          </small>
          {supply.map((row) => (
            <Receipt key={row.supply_id} row={row} editor={props} />
          ))}
        </section>
      )}
      <Assumptions {...props} />
    </div>
  );
}

function LineList({
  run,
  focus,
  inspect,
}: {
  run: ScheduleRun;
  focus: ScheduleLine;
  inspect: (id: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(50);
  const rows = run.projection.lines ?? [];
  const sources = run.projection.sources;
  const references = useMemo(
    () => new Map(sources.map((source) => [source.demand_id, demandName(source)])),
    [sources],
  );
  const query = filter.trim().toLowerCase();
  const shown = !query
    ? rows
    : rows.filter((line) =>
        [
          line.part_number,
          line.description,
          line.line_id,
          line.demand_id,
          references.get(line.demand_id),
          operation[line.action],
          ...line.issues.map(describeReason),
        ]
          .join(' ')
          .toLowerCase()
          .includes(query),
      );
  return (
    <div className="pp-list">
      <label>
        Find part or exception
        <input
          type="search"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setLimit(50);
          }}
        />
      </label>
      <small>
        {shown.length} of {rows.length} occurrences
      </small>
      {shown.slice(0, limit).map((line) => (
        <button
          type="button"
          key={line.line_id}
          className="pp-source"
          aria-pressed={line === focus}
          onClick={() => inspect(line.line_id)}
        >
          <span className="pp-row pp-spread">
            <strong>{line.part_number}</strong>
            <span>
              {operation[line.action]} {line.action === 'covered' ? line.gross : line.shortage}{' '}
              {line.unit}
            </span>
          </span>
          <small>
            {line.parent_id
              ? 'For ' + lineName(rows, line.parent_id)
              : (references.get(line.demand_id) ?? 'Source unavailable')}
          </small>
          <small>
            Need {line.timing.need_by ?? 'unknown'} · Finite{' '}
            {line.timing.finite_finish ?? 'unknown'}
          </small>
          {!!line.issues.length && (
            <small className="pp-caution">{line.issues.map(describeReason).join(' · ')}</small>
          )}
        </button>
      ))}
      {limit < shown.length && (
        <button className="settings-button" onClick={() => setLimit(limit + 50)}>
          Show more parts
        </button>
      )}
    </div>
  );
}

export function PlanningMaterials(props: PlanningEditor & { focusId?: string }) {
  const { run, focusId, inspect } = props;
  const lines = run.projection.lines ?? [];
  const focus = lines.find((line) => line.line_id === focusId) ?? lines[0];
  if (!focus) return <p>No material occurrences for this scope.</p>;
  return (
    <div className="pp-materials">
      <LineList run={run} focus={focus} inspect={inspect} />
      <Evidence key={focus.line_id} {...props} line={focus} />
    </div>
  );
}
