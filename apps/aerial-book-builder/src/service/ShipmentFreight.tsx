import { Plus } from 'lucide-react';
import type { PurchaseOrder } from './generated/types.gen';
import type { ShipmentCharge } from './purchaseFreight';
import { money } from './purchaseProjection';
import './purchaseFreight.css';

export function FreightFacts({ order }: { order: PurchaseOrder }) {
  const summary = order.freight_summary;
  if (!summary) return null;
  const { currency } = order.document;
  const { approved, extra, assigned, remaining } = summary;
  return (
    <dl className="po-freight-facts">
      <div>
        <dt>PO freight</dt>
        <dd>{approved == null ? 'Not quoted' : money(approved, currency)}</dd>
      </div>
      {extra !== '0.00' && (
        <div>
          <dt>Approved extra</dt>
          <dd>{money(extra, currency)}</dd>
        </div>
      )}
      <div>
        <dt>Assigned</dt>
        <dd>{assigned == null ? 'Unverified' : money(assigned, currency)}</dd>
      </div>
      <div>
        <dt>Remaining</dt>
        <dd>{remaining == null ? 'Needs review' : money(remaining, currency)}</dd>
      </div>
    </dl>
  );
}

type Props = {
  order: PurchaseOrder;
  charge: ShipmentCharge;
  canApprove: boolean;
  locked: boolean;
  fee: string | null;
  change: (fee: string | null) => void;
};

export function ShipmentFreight({ order, charge, canApprove, locked, fee, change }: Props) {
  const { currency } = order.document;
  return (
    <div className="po-freight">
      <div className="po-row">
        <strong>Freight this delivery</strong>
        <strong aria-live="polite">
          {charge.total != null ? money(charge.total, currency) : 'Check freight'}
        </strong>
      </div>
      <FreightFacts order={order} />
      {canApprove && order.freight_summary?.remaining != null && (
        <div className="po-row">
          {fee !== null && (
            <label>
              Extra freight ({currency})
              <input
                inputMode="decimal"
                required
                value={fee}
                disabled={locked}
                maxLength={6}
                aria-invalid={!!fee && !!charge.problem}
                onChange={(e) => change(e.target.value)}
              />
            </label>
          )}
          <button
            type="button"
            className="settings-button"
            disabled={locked}
            onClick={() => change(fee == null ? '' : null)}
          >
            {fee == null ? (
              <>
                <Plus size={14} /> Add extra freight
              </>
            ) : (
              'Remove extra'
            )}
          </button>
        </div>
      )}
      {charge.problem && (
        <p className="po-caution" role="status">
          {charge.problem}
        </p>
      )}
    </div>
  );
}
