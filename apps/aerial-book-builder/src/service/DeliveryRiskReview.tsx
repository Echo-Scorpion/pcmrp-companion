import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, X } from 'lucide-react';
import {
  deliveryPage,
  firstSource,
  matchingDeliveryRisks,
  pageSize,
  riskFilters,
  type RiskFilter,
} from './deliveryRiskList';
import type { InventoryRow } from './generated/types.gen';
import { deliveryWarnings, formatPurchasingQuantity as count } from './purchasingEvidence';
import { DeficitRequirement, OrderNeed } from './ReplenishmentEvidence';
import './deliveryRisk.css';

type Inspect = (part: string, trigger: HTMLButtonElement) => void;

function AffectedNeed({ row }: { row: InventoryRow }) {
  const affected = row.delivery_risk?.first_demand;
  const source = firstSource(row);
  if (!affected || !source) {
    return (
      <>
        <OrderNeed row={row} />
        <small>Held supply excluded</small>
      </>
    );
  }
  const { title, route } = source;
  return (
    <>
      {affected.need_by_date ? (
        <time dateTime={affected.need_by_date}>{affected.need_by_date}</time>
      ) : (
        'Date unknown'
      )}
      <small>
        {title}
        {route && ` · ${route}`}
      </small>
      <DeficitRequirement
        deficit={affected.inventory_deficit}
        required={affected.required_quantity}
        unit={row.purchase_sizing?.stock_unit}
      />
    </>
  );
}

export function ReceiptFlag({ risk }: { risk: InventoryRow['delivery_risk'] }) {
  if (!risk) return null;
  const labels = [
    risk.held && 'Held',
    risk.overdue && 'Overdue',
    risk.after_need && 'Late',
    risk.unknown_date && 'No date',
  ].filter(Boolean);
  const dateCheck = risk.mrp_date_locked === true ? ' · Check MRP Date Lock' : '';
  return (
    <small className="mrp-delivery-check" title={labels.join(' · ') + dateCheck}>
      {labels.length > 1 ? (
        <>
          Review<span className="sr-only"> · {labels.join(' · ')}</span>
        </>
      ) : (
        labels[0]
      )}
      {dateCheck && <span className="sr-only">{dateCheck}</span>}
    </small>
  );
}

export function DeliveryRiskReview({
  rows,
  disabled,
  onInspect,
}: {
  rows: InventoryRow[] | null;
  disabled: boolean;
  onInspect: Inspect;
}) {
  const [open, setOpen] = useState(false);
  if (!rows) return <span>Delivery risks unavailable on this service.</span>;
  if (!rows.length) return null;
  return (
    <>
      <button
        type="button"
        className="mrp-delivery-button"
        disabled={disabled}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <CalendarClock size={16} aria-hidden="true" /> Delivery risks ({count(rows.length)})
      </button>
      {open && !disabled && (
        <DeliveryDialog rows={rows} onClose={() => setOpen(false)} onInspect={onInspect} />
      )}
    </>
  );
}

export function DeliveryDialog({
  rows,
  onClose,
  onInspect,
}: {
  rows: InventoryRow[];
  onClose: () => void;
  onInspect: Inspect;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const heading = useId();
  const help = useId();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<RiskFilter>('all');
  const [requested, setOffset] = useState(0);
  const matches = useMemo(() => matchingDeliveryRisks(rows, filter, query), [filter, query, rows]);
  const { offset, items } = deliveryPage(matches, requested);
  const hasNext = offset + items.length < matches.length;
  useLayoutEffect(() => {
    dialog.current?.showModal();
    search.current?.focus();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="mrp-quantity-dialog mrp-delivery-dialog"
      aria-labelledby={heading}
      aria-describedby={help}
      onClose={onClose}
    >
      <header>
        <div>
          <h2 id={heading}>Delivery risks</h2>
          <p id={help}>
            Late and undated POs still count toward supply. Held quantities are excluded. Choose{' '}
            <strong>Why?</strong> to check dates even when Net short is zero.
          </p>
        </div>
        <button
          type="button"
          aria-label="Close delivery risks"
          onClick={() => dialog.current?.close()}
        >
          <X size={19} />
        </button>
      </header>
      <div className="mrp-quantity-body">
        <div className="mrp-delivery-controls">
          <label>
            Find a delivery risk
            <input
              ref={search}
              type="search"
              aria-label="Find a delivery risk"
              placeholder="Part, type, first order or need date"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setOffset(0);
              }}
            />
          </label>
          <label>
            Filter by risk
            <select
              value={filter}
              onChange={(event) => {
                setFilter(event.currentTarget.value as RiskFilter);
                setOffset(0);
              }}
            >
              {Object.entries(riskFilters).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {(filter !== 'all' || query) && (
            <button
              type="button"
              className="mrp-row-link"
              onClick={() => {
                setQuery('');
                setFilter('all');
                setOffset(0);
                search.current?.focus();
              }}
            >
              Clear filters
            </button>
          )}
        </div>
        <div className="mrp-delivery-pages">
          <output aria-live="polite" aria-atomic="true">
            {matches.length ? (
              <>
                {count(offset + 1)}–{count(offset + items.length)} of {count(matches.length)}{' '}
                {matches.length === 1 ? 'part' : 'parts'}
              </>
            ) : (
              'No matching parts. Try a different first order or clear the filters.'
            )}
          </output>
          {matches.length > pageSize && (
            <>
              <button
                type="button"
                className="mrp-row-link"
                aria-disabled={!offset}
                onClick={() => {
                  if (offset) setOffset(offset - pageSize);
                }}
              >
                Previous
              </button>
              <button
                type="button"
                className="mrp-row-link"
                aria-disabled={!hasNext}
                onClick={() => {
                  if (hasNext) setOffset(offset + pageSize);
                }}
              >
                Next
              </button>
            </>
          )}
        </div>
        {items.length > 0 && (
          <table aria-label="Parts with delivery risks">
            <thead>
              <tr>
                <th scope="col">Part number</th>
                <th scope="col">First affected need</th>
                <th scope="col">Applied PO at risk</th>
                <th scope="col">On hold</th>
                <th scope="col">Net short</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => {
                const risk = row.delivery_risk!;
                const unit = row.purchase_sizing?.stock_unit;
                const warnings = deliveryWarnings(row);
                return (
                  <tr key={row.partno}>
                    <th scope="row">
                      <strong>{row.partno}</strong>
                      <small>{row.descript}</small>
                      {risk.mrp_date_locked === true && (
                        <small className="mrp-date-check">Check MRP Date Lock</small>
                      )}
                    </th>
                    <td>
                      <span className="mrp-risk-label" aria-hidden="true">
                        First affected need
                      </span>
                      <AffectedNeed row={row} />
                    </td>
                    <td>
                      <span className="mrp-risk-label" aria-hidden="true">
                        Applied PO at risk
                      </span>
                      {warnings.length ? warnings.map((text) => <div key={text}>{text}</div>) : '—'}
                    </td>
                    <td>
                      <span className="mrp-risk-label" aria-hidden="true">
                        On hold
                      </span>
                      {risk.held ? count(risk.held, unit) : '—'}
                    </td>
                    <td>
                      <span className="mrp-risk-label" aria-hidden="true">
                        Net short
                      </span>
                      {count(row.to_make, unit)}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="mrp-row-link"
                        aria-haspopup="dialog"
                        aria-label={`Why this quantity for ${row.partno}?`}
                        onClick={(event) => onInspect(row.partno, event.currentTarget)}
                      >
                        Why?
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </dialog>
  );
}
