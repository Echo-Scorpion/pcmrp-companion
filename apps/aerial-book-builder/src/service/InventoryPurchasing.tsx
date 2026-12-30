import { useContext, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, FileText } from 'lucide-react';
import { OrderNavigation } from './purchaseNavigation';
import { PurchaseDateReview } from './PurchaseDateReview';
import { SupplierQuoteNavigation } from './supplierQuoteSeed';
import { useBuyerActivity } from './purchaseActivity';
import { useOrderList, problemText } from './purchaseBoard';
import { displayDate, orderLabel, purchasingBalance, statusLabel } from './purchaseProjection';
import { readPurchasingSuppliers, type SupplierTerms } from './purchasingSupplierLookup';
import type { InventoryResponse } from './generated/types.gen';
import './inventoryPurchasing.css';

export function InventoryPurchasing({
  view,
  part,
  onAccessLost,
  onPricing,
}: {
  view: InventoryResponse;
  part: string;
  onAccessLost: () => void;
  onPricing: () => void;
}) {
  const open = useContext(OrderNavigation);
  const quote = useContext(SupplierQuoteNavigation);
  const {
    context: { actor_sid, instance_id },
    role,
  } = view;
  const buyer = useMemo(
    () => ({ context: { instance_id, actor_sid }, onAccessLost }),
    [actor_sid, instance_id, onAccessLost],
  );
  const [epoch, setEpoch] = useState(0);
  const history = useMemo(
    () => ({ scope: 'history' as const, part_number: part, limit: 5 }),
    [part],
  );
  const linked = useMemo(() => ({ queue: 'all' as const, part_number: part, limit: 5 }), [part]);
  const ledger = useOrderList(buyer, linked, true, epoch);
  const { data, busy, problem } = useBuyerActivity(buyer, history, true, epoch);
  const [terms, setTerms] = useState<SupplierTerms | null>();
  const [failure, setFailure] = useState('');
  useEffect(() => {
    const ctl = new AbortController();
    void readPurchasingSuppliers(part, { context: buyer.context, role }, ctl.signal, onAccessLost)
      .then((value) => {
        if (!ctl.signal.aborted) {
          setTerms(value);
          setFailure('');
        }
      })
      .catch((error) => {
        if (!ctl.signal.aborted) setFailure(problemText(error));
      });
    return () => ctl.abort();
  }, [buyer, role, part, onAccessLost, epoch]);
  const page = data?.result;
  const error = failure || problem || ledger.problem;
  return (
    <div className="inv-buy">
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => setEpoch((x) => x + 1)}>
            Try again
          </button>
        </div>
      )}
      {ledger.page && ledger.page.orders.length > 0 && (
        <section>
          <h3>Companion orders</h3>
          {ledger.page.orders.map((order) => (
            <button
              className="inv-buy-link"
              key={order.order_id}
              type="button"
              onClick={() => open?.({ orderId: order.order_id })}
            >
              <span>
                {orderLabel(order)} · {order.supplier_name}
              </span>
              <small>
                {statusLabel[order.status]} <ArrowUpRight size={14} />
              </small>
            </button>
          ))}
        </section>
      )}
      <section>
        <header>
          <h3>Purchase history</h3>
          {open && (
            <button
              type="button"
              aria-label={'Open buyer report for ' + part}
              onClick={() => open({ partNumber: part })}
            >
              Buyer report <ArrowUpRight size={14} />
            </button>
          )}
        </header>
        {busy && !page && <p role="status">Loading purchase activity…</p>}
        {page?.captured ? (
          <>
            <div className="inv-buy-counts">
              <span>{page.open_count} open</span>
              <span>{page.partial_count} partial</span>
              <span className={page.late_count ? 'inv-buy-warn' : ''}>{page.late_count} late</span>
            </div>
            {page.items.length === 0 && <p>No pc/MRP purchase history for this part.</p>}
            {page.items.map((line, i) => (
              <article key={line.po_number + '-' + line.item_number + '-' + i}>
                <header>
                  <strong>
                    PO {line.po_number} · {line.item_number}
                  </strong>
                  <small>{displayDate(line.order_date)}</small>
                </header>
                <b>{line.supplier_name || line.supplier_id || 'Unidentified supplier'}</b>
                <PurchaseDateReview line={line} inventory />
                <p>
                  {purchasingBalance(line)}
                  {(line.status === 'open' || line.status === 'partial') &&
                    line.stock_open !== null && (
                      <span className={line.late ? 'inv-buy-warn' : ''}>
                        {' '}
                        · {line.late ? 'Late' : 'Due'} {displayDate(line.due_date)}
                      </span>
                    )}
                </p>
                <p>
                  {line.cost === null
                    ? 'Cost unavailable'
                    : line.cost +
                      (line.currency ? ' ' + line.currency : '') +
                      (line.unit ? ' per ' + line.unit : '')}
                  {line.terms ? ' · ' + line.terms : ''}
                </p>
                <small>
                  Ordered {line.ordered ?? '—'} · Received {line.received ?? '—'} {line.unit}
                </small>
                {line.rejected != null && Number(line.rejected) !== 0 && (
                  <small>
                    Returned {line.rejected} {line.unit}
                  </small>
                )}
                {line.related_document && <small>Related document {line.related_document}</small>}
              </article>
            ))}
            <small>
              pc/MRP · {displayDate(data?.freshness.last_load)}
              {data?.freshness.is_stale ? ' · Check freshness' : ''}
            </small>
          </>
        ) : (
          page && <p>No history in this snapshot. Refresh the shared source.</p>
        )}
      </section>
      <section>
        <header>
          <h3>Supplier terms</h3>
          <button type="button" onClick={onPricing}>
            Price breaks
          </button>
        </header>
        {terms?.stale && <p className="inv-buy-warn">Supplier catalog needs a refresh.</p>}
        {terms === undefined && !failure && <p>Loading supplier terms…</p>}
        {terms !== undefined && !terms?.options.length && (
          <p>No vendor links in the current catalog.</p>
        )}
        {terms?.options.map((item, i) => (
          <article key={item.supplier_id + '-' + i}>
            <header>
              <strong>{item.name}</strong>
              <small>{item.supplier_id}</small>
            </header>
            {item.vendor_part_number && <p>Vendor part {item.vendor_part_number}</p>}
            <p>
              {item.payment_terms || 'Terms unknown'} ·{' '}
              {item.lead_time_days ? item.lead_time_days + ' days' : 'Lead time unknown'}
            </p>
            {terms.stock_per_purchase_unit && terms.purchase_unit && terms.stock_unit && (
              <p>
                1 {terms.purchase_unit} = {terms.stock_per_purchase_unit} {terms.stock_unit}
              </p>
            )}
            {item.review_reason && <small className="inv-buy-warn">{item.review_reason}</small>}
            {quote && item.selectable && !terms.stale && (
              <button
                className="settings-button"
                type="button"
                aria-label={'Request quote from ' + item.name}
                onClick={() =>
                  quote({
                    part,
                    supplierId: item.supplier_id,
                    supplierName: item.name,
                  })
                }
              >
                <FileText size={14} /> Request quote
              </button>
            )}
          </article>
        ))}
      </section>
    </div>
  );
}
