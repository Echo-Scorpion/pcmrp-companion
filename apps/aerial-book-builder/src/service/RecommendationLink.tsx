import { useContext, useState } from 'react';
import { ArrowUpRight, ClipboardList } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import { OrderNavigation } from './purchaseNavigation';
import type { QuoteRecommendation } from './generated/types.gen';
import './quoteOrigin.css';

type Props = {
  part: string;
  snapshot?: QuoteRecommendation | null;
  locked?: boolean;
  active?: boolean;
};

const amount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
function quantity(value: number | null, unit: string | null) {
  return value == null ? 'Unavailable' : amount.format(value) + (unit ? ' ' + unit : '');
}

export function RecommendationLink({ part, snapshot, locked = false, active = true }: Props) {
  const open = useContext(OrderNavigation);
  const [shown, setShown] = useState(false);
  if (!snapshot) return null;
  const original = (value: number | null) => quantity(value, snapshot.stock_unit);
  return (
    <>
      <button
        type="button"
        className="quote-origin-link"
        aria-label={'MRP at request for ' + part}
        onClick={() => setShown(true)}
      >
        <ClipboardList size={14} /> MRP at request
      </button>
      {shown && (
        <LookupDialog
          active={active}
          title={'MRP at request · ' + part}
          closeLabel="Close original recommendation"
          onClose={() => setShown(false)}
        >
          <div className="quote-origin">
            <p>
              Shared planning values when the RFQ was saved. Requested and ordered quantities can
              differ.
            </p>
            <dl>
              <div>
                <dt>Order demand</dt>
                <dd>{original(snapshot.order_demand)}</dd>
              </div>
              <div>
                <dt>Shelf replenishment</dt>
                <dd>{original(snapshot.shelf_demand)}</dd>
              </div>
              <div>
                <dt>Eligible stock</dt>
                <dd>{original(snapshot.on_hand)}</dd>
              </div>
              <div>
                <dt>Open purchase supply</dt>
                <dd>{original(snapshot.open_purchase_supply)}</dd>
              </div>
              <div>
                <dt>Shortage</dt>
                <dd>{original(snapshot.shortage)}</dd>
              </div>
              <div>
                <dt>Suggested purchase</dt>
                <dd>
                  {snapshot.purchase_quantity == null
                    ? 'Check purchase units'
                    : quantity(snapshot.purchase_quantity, snapshot.purchase_unit)}
                </dd>
              </div>
            </dl>
            <div>
              <small>
                Source {snapshot.generation_id.slice(0, 10)} · Policy {snapshot.policy_revision}
              </small>
              {!!open && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    setShown(false);
                    open({ mrpPart: part });
                  }}
                >
                  Open current MRP <ArrowUpRight size={14} />
                </button>
              )}
            </div>
          </div>
        </LookupDialog>
      )}
    </>
  );
}
