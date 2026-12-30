import { useContext, useEffect, useState } from 'react';
import type { InventoryResponse, InventoryRow } from './generated/types.gen';
import { formatPurchasingQuantity as count } from './purchasingEvidence';
import { readPurchasingSuppliers, type SupplierTerms } from './purchasingSupplierLookup';
import { canViewPurchasing, UserAccessContext } from './userAccess';
import { leadSources } from './planStarts';

const sourcingLabels = { make: 'Make in house', buy: 'Purchase', review: 'Review' };

const reviews = new Map([
  ['purchase_supply_hold', 'Confirm the held balance before ordering.'],
  ['purchase_supply_peg', 'Some receipts are reserved for other demand.'],
  ['purchase_supply_reconciliation', 'Open PO lines differ from the on-order balance.'],
  ['unreviewed_inventory', 'Some stock is in an unreviewed inventory area.'],
  ['sourcing_unknown', 'The part needs a make or buy decision.'],
  ['order_multiple_unknown', 'No verified supplier lot size is available.'],
  ['conflicting_order_terms', 'Purchasing terms conflict. Verify the stock and purchase units.'],
  ['purchase_unit_unverified', 'Verify the purchase unit and its stock conversion.'],
  ['inexact_purchase_conversion', 'The purchase conversion is not exact.'],
]);

export function OrderNeed({ row }: { row: InventoryRow }) {
  const basis = row.replenishment_basis;
  if (!basis || !row.to_make) return null;
  const text = basis.first_order_need
    ? `Need ${basis.first_order_need}${basis.has_undated_order ? ' · also undated' : ''}`
    : basis.has_undated_order
      ? 'Need date unknown'
      : 'Stock requirement';
  return (
    <small className="mrp-order-need" title={text}>
      {text}
    </small>
  );
}

export function DeficitRequirement({
  deficit,
  required,
  unit,
}: {
  deficit: unknown;
  required: unknown;
  unit?: string | null;
}) {
  if (typeof deficit !== 'number' || !deficit) return null;
  return (
    <small>
      Inventory deficit {count(deficit, unit)} · Combined requirement{' '}
      {typeof required === 'number' ? count(required, unit) : 'unverified'}
    </small>
  );
}

type Props = {
  row: InventoryRow;
  view: InventoryResponse;
  onAccessLost: () => void;
};

export function ReplenishmentEvidence({ row, view, onAccessLost }: Props) {
  const buyer = canViewPurchasing(view, useContext(UserAccessContext));
  const [showLeads, setShowLeads] = useState(false);
  const basis = row.replenishment_basis;
  const sizing = row.purchase_sizing!;
  return (
    <div className="mrp-replenishment-evidence">
      <dl className="mrp-quantity-balances" aria-label="Planning inputs">
        {basis && row.to_make > 0 && (
          <div>
            <dt>First uncovered order need</dt>
            <dd>
              {basis.first_order_need ?? (basis.has_undated_order ? 'Unknown' : 'Stock only')}
              {basis.first_order_need && basis.has_undated_order && ' · also undated'}
            </dd>
          </div>
        )}
        <div>
          <dt>Planning lead</dt>
          <dd>
            {count(row.lead_days)} {row.lead_days === 1 ? 'day' : 'days'} ·{' '}
            {leadSources[row.lead_source]}
          </dd>
        </div>
        <div>
          <dt>Part type</dt>
          <dd>{row.parttype || 'Unspecified'}</dd>
        </div>
        {basis && (
          <div>
            <dt>pc/MRP flag · Sourcing</dt>
            <dd>
              {basis.part_assy === 'P' ? 'Part' : basis.part_assy === 'A' ? 'Assembly' : 'Unknown'}
              {' · '}
              {sourcingLabels[basis.sourcing]}
            </dd>
          </div>
        )}
      </dl>
      {basis?.part_assy === 'P' && (
        <p>Planning stops at this Part even if it has a reference BOM.</p>
      )}
      {basis?.part_assy === 'A' && basis.sourcing === 'make' && (
        <p>Only the uncovered assembly quantity creates demand for its effective BOM components.</p>
      )}
      {sizing.status === 'sized' && sizing.rounded_stock_quantity != null && (
        <p>
          The purchase supplies {count(sizing.rounded_stock_quantity, sizing.stock_unit)} for a
          shortage of {count(row.to_make, sizing.stock_unit)}.
        </p>
      )}
      {sizing.above_maximum_stock != null && (
        <p className="mrp-check">
          {sizing.status === 'unknown_pack' && 'At least '}
          {count(sizing.above_maximum_stock, sizing.stock_unit)} above the shelf maximum after
          ordering.
        </p>
      )}
      {sizing.review_reasons.map((reason) => (
        <p key={reason} className="mrp-check">
          {reviews.get(reason) ?? reason.replaceAll('_', ' ')}
        </p>
      ))}
      {buyer && basis?.sourcing !== 'make' && sizing.status !== 'make_in_house' && (
        <details onToggle={(event) => setShowLeads(event.currentTarget.open)}>
          <summary>Supplier lead times</summary>
          {showLeads && <SupplierLeads row={row} view={view} onAccessLost={onAccessLost} />}
        </details>
      )}
    </div>
  );
}

function SupplierLeads({ row, view, onAccessLost }: Props) {
  const [terms, setTerms] = useState<SupplierTerms | null>();
  const [failed, setFailed] = useState(false);
  const { context, role } = view;
  useEffect(() => {
    const request = new AbortController();
    void readPurchasingSuppliers(row.partno, { context, role }, request.signal, onAccessLost).then(
      (data) => {
        if (!request.signal.aborted) setTerms(data);
      },
      () => {
        if (!request.signal.aborted) setFailed(true);
      },
    );
    return () => request.abort();
  }, [row.partno, context, role, onAccessLost]);
  if (failed) return <p role="alert">Supplier leads unavailable. Reopen this section to retry.</p>;
  if (terms === undefined) return <p role="status">Loading supplier leads…</p>;
  if (!terms?.options.length) return <p>No supplier lead time is recorded for this part.</p>;
  return (
    <>
      <p>
        {terms.stale && <strong className="mrp-check">Outdated catalog. </strong>}
        Supplier estimates as of {new Date(terms.captured_at).toLocaleString()}. PO dates come from
        individual lines.
      </p>
      <table aria-label="Supplier lead times">
        <thead>
          <tr>
            <th>Supplier</th>
            <th>Lead time</th>
          </tr>
        </thead>
        <tbody>
          {terms.options.map((option) => (
            <tr key={option.supplier_id}>
              <th scope="row">
                {option.name} · {option.supplier_id}
                {!option.selectable && <small>Review required</small>}
              </th>
              <td>
                {option.lead_time_days == null
                  ? 'Unknown'
                  : `${option.lead_time_days} ${option.lead_time_days === '1' ? 'day' : 'days'}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
