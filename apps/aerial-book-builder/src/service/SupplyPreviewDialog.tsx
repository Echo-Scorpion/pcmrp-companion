import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { timingLabels } from './deliveryEvidence';
import { readSupplyPreview, type Selection } from './planningClient';
import { formatPurchasingQuantity as quantity } from './purchasingEvidence';
import {
  compatibleTrace,
  coverageWorsens,
  proposedChange,
  type Coverage,
  type SupplyPreview,
  type SupplyProposal,
  type SupplyTarget,
} from './supplyPreview';
import './planningReview.css';

type Props = {
  view: Selection;
  target: SupplyTarget;
  label: string;
  arrival?: string;
  onAccessLost: () => void;
};

function Allocation({ value, unit }: { value: Coverage; unit: string | null }) {
  const amount = (n: number) => quantity(n, unit);
  const flags = [
    value.after_need > 0 && amount(value.after_need) + ' late',
    value.overdue > 0 && amount(value.overdue) + ' overdue',
    value.unknown_date > 0 && amount(value.unknown_date) + ' date unknown',
  ].filter(Boolean);
  return (
    <div>
      <strong>{amount(value.applied)} from this PO</strong>
      {value.moved > 0 && <small>{amount(value.moved)} on the new date</small>}
      {value.line_warnings.length > 0 && (
        <small className="planning-warning">
          {value.line_warnings.map((code) => timingLabels.get(code) ?? 'Check date').join(' · ')}
        </small>
      )}
      <small>
        All supply · {value.short ? amount(value.short) + ' short' : 'No shortage'}
        {flags.length > 0 && ' · ' + flags.join(' · ')}
      </small>
    </div>
  );
}

export function BuildRows({ trace }: { trace: SupplyPreview }) {
  const unit = trace.stock_unit;
  const first = trace.current!;
  const after = trace.proposed;
  const free =
    trace.state === 'blocked'
      ? 'blocked'
      : trace.peg_demand_id
        ? 'reserved balance'
        : 'unallocated';
  const balance = (row: typeof first) =>
    [
      quantity(row.open_quantity, unit) + ' open',
      quantity(trace.state === 'blocked' ? row.open_quantity : row.unallocated, unit) + ' ' + free,
      quantity(row.short, unit) + ' short across the part',
    ].join(' · ');
  return (
    <>
      <div className="planning-summary" role="status">
        <p>
          <strong>Current</strong> · {balance(first)}
        </p>
        {after && (
          <p>
            <strong>Proposed</strong> · {balance(after)}
          </p>
        )}
      </div>
      {trace.peg_demand_id && (
        <p>Reserved for {trace.peg_demand_id}. Other orders cannot use the balance.</p>
      )}
      {trace.state === 'blocked' && (
        <p className="planning-warning">
          {trace.reasons.includes('purchase_supply_hold')
            ? 'Supply on hold.'
            : trace.reasons.includes('purchase_supply_peg')
              ? 'The reserved need is unavailable.'
              : 'This line is ineligible.'}{' '}
          No allocation or proposal is available.
        </p>
      )}
      {trace.mrp_date_locked && (
        <p>
          MRP Date Lock · pc/MRP may restrict earlier orders.{' '}
          {trace.state === 'ready'
            ? 'Companion counts the open quantity.'
            : 'Companion excludes this blocked line from coverage.'}
        </p>
      )}
      {trace.total > trace.needs.length && (
        <p role="alert">
          Only {trace.needs.length} of {trace.total} affected needs are shown. Review the complete
          plan before acting.
        </p>
      )}
      {trace.needs.length === 0 && trace.state !== 'blocked' && (
        <p>No order or shelf allocation from this line.</p>
      )}
      {!!trace.needs.length && (
        <ul className="planning-builds" aria-label="Affected builds and stock targets">
          {trace.needs.map((need) => {
            const later = need.proposed;
            const lost = later && coverageWorsens(need.current, later);
            return (
              <li key={need.demand_id}>
                <div>
                  <strong>
                    {need.kind === 'minimum_stock'
                      ? 'Shelf minimum'
                      : need.kind === 'inventory_deficit'
                        ? 'Inventory deficit'
                        : need.sales_order
                          ? 'SO ' + need.sales_order + ' · ' + need.root_part_number
                          : need.planning_demand_id}
                  </strong>
                  <small>
                    {!need.kind && (need.need_by_date || 'Need date unknown') + ' · '}
                    {quantity(need.quantity, unit)}
                    {need.inventory_deficit > 0 &&
                      ' + ' + quantity(need.inventory_deficit, unit) + ' deficit'}
                  </small>
                  <small>{need.demand_id}</small>
                  {lost && <strong className="planning-warning">Coverage worsens</strong>}
                </div>
                <div>
                  {after && <small>Current</small>}
                  <Allocation value={need.current} unit={unit} />
                </div>
                {later && (
                  <div>
                    <small>Proposed</small>
                    <Allocation value={later} unit={unit} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function PreviewDialog({
  view,
  target,
  label,
  onAccessLost,
  close,
}: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(target.quantity);
  const [move, setMove] = useState('');
  const [date, setDate] = useState('');
  const [query, setQuery] = useState<{ proposal?: SupplyProposal }>({});
  const [original, setOriginal] = useState<SupplyPreview>();
  const [result, setResult] = useState<SupplyPreview>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    const ctl = new AbortController();
    void readSupplyPreview(
      { context: view.context, onAccessLost },
      view,
      target,
      query.proposal,
      ctl.signal,
    )
      .then((trace) => {
        if (ctl.signal.aborted) return;
        if (!compatibleTrace(trace, target, query.proposal))
          throw new Error(
            'Allocation unverified. Check the line, stock unit and current snapshot before acting.',
          );
        if (!query.proposal) setOriginal(trace);
        setResult(trace);
        setError('');
      })
      .catch((e) => {
        if (!ctl.signal.aborted)
          setError(e instanceof Error ? e.message : 'Trace unavailable. Try again.');
      })
      .finally(() => {
        if (!ctl.signal.aborted) setBusy(false);
      });
    return () => ctl.abort();
  }, [target, view, onAccessLost, query]);
  function run(proposal?: SupplyProposal) {
    setBusy(true);
    setError('');
    setResult(undefined);
    setQuery({ proposal });
  }
  const trace = result ?? original;
  const proposal = original && proposedChange(original, open, move, date);
  const early = original?.needs.find(
    (need) =>
      !need.kind &&
      need.need_by_date &&
      need.need_by_date >= original.as_of_date &&
      need.current.applied > 0 &&
      need.current.line_warnings.length,
  );
  return (
    <dialog
      ref={dialog}
      aria-labelledby="supply-preview-heading"
      className="planning-dialog"
      onClose={(event) => {
        // React also delivers portal events to the surrounding quantity dialog.
        event.stopPropagation();
        close();
      }}
      onCancel={(event) => event.stopPropagation()}
    >
      <header>
        <div>
          <h2 id="supply-preview-heading">Build coverage · {label}</h2>
          <p>
            {target.part} · Expected {target.date || 'date unknown'} · Plan {target.day}
          </p>
        </div>
        <button
          type="button"
          autoFocus
          onClick={() => dialog.current?.close()}
          aria-label="Close build coverage"
        >
          <X size={19} />
        </button>
      </header>
      <div className="planning-body">
        {target.id.includes(':arrival:') && (
          <p>
            Only this accepted arrival is selected. A preview leaves other portions and original
            receipts unchanged.
          </p>
        )}
        {(view.freshness.offline || view.freshness.is_stale) && (
          <p className="planning-warning">Snapshot may be out of date. Refresh before acting.</p>
        )}
        {busy && <p role="status">Checking allocations…</p>}
        {error && (
          <p role="alert">
            {error}{' '}
            <button type="button" onClick={() => run()}>
              Recheck current plan
            </button>
          </p>
        )}
        {original?.state === 'ready' && !!target.unit && (
          <form
            onChange={() => {
              setResult(undefined);
              setError('');
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (proposal && !busy) run(proposal);
            }}
          >
            <fieldset disabled={busy}>
              <legend>Try a change in {target.unit}</legend>
              <div className="planning-fields">
                <label>
                  New open quantity
                  <input
                    required
                    inputMode="decimal"
                    value={open}
                    onChange={(e) => setOpen(e.target.value)}
                  />
                </label>
                <label>
                  Move quantity
                  <input
                    inputMode="decimal"
                    value={move}
                    onChange={(e) => setMove(e.target.value)}
                  />
                </label>
                <label>
                  To date
                  <input
                    type="date"
                    min={original.as_of_date}
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </label>
                <button type="submit" disabled={!proposal}>
                  Preview change
                </button>
              </div>
              {early && (
                <button
                  type="button"
                  className="planning-link"
                  onClick={() => {
                    setOpen(target.quantity);
                    setMove(String(early.current.applied));
                    setDate(early.need_by_date!);
                    setResult(undefined);
                    setError('');
                  }}
                >
                  Use {quantity(early.current.applied, target.unit)} by {early.need_by_date}
                </button>
              )}
              <small>
                {!proposal
                  ? 'Check the open amount. Enter a move quantity within that amount and a date on or after the plan day, or leave both blank.'
                  : 'Any remainder keeps its original date. This preview leaves orders, reservations and supplier commitments unchanged.'}
              </small>
            </fieldset>
          </form>
        )}
        {!target.unit && (
          <p>Stock unit unverified. Quantities are in stock units. Changes unavailable.</p>
        )}
        {trace && <BuildRows trace={trace} />}
      </div>
    </dialog>
  );
}

export function SupplyTraceButton(props: Props) {
  // Keep the selected capture stable while a paged report loads more lines.
  const [selected, setSelected] = useState<Props>();
  return (
    <>
      <button
        type="button"
        className={props.arrival ? 'planning-link planning-arrival' : 'planning-link'}
        aria-haspopup="dialog"
        aria-label={'Builds and proposed changes for ' + props.label}
        onClick={() => setSelected(props)}
      >
        Builds{props.arrival}
      </button>
      {selected &&
        createPortal(
          <PreviewDialog {...selected} close={() => setSelected(undefined)} />,
          document.body,
        )}
    </>
  );
}
