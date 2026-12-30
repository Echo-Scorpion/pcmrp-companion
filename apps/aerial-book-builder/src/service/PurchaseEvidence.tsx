import { useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { History, Printer } from 'lucide-react';
import { RecommendationLink } from './RecommendationLink';
import { LookupDialog } from './LookupDialog';
import { InventoryPartNavigation } from './partNavigation';
import { purchaseDetail } from './purchaseClient';
import { PromiseSummary } from './PurchasePromise';
import { PurchaseReturns } from './PurchaseReturns';
import { ReceiptReviewLog } from './ReceiptReviewActions';
import { PurchaseTrace } from './PurchaseTrace';
import { PromisedDate } from './SplitPromiseSummary';
import { proposalChanges } from './purchaseChanges';
import { specText } from './quoteReview';
import { historicalCopy } from './purchaseReprint';
import { problemText, type OrderPanelProps } from './purchaseBoard';
import {
  currentReply,
  displayDate,
  historyEventLabel,
  money,
  orderLabel,
  statusLabel,
  unitPrice,
} from './purchaseProjection';
import type { PurchaseOrder, PurchaseDocument, CatalogReference } from './generated/types.gen';
import { CatalogPrice } from './CatalogPrice';

export function SupplierItem({ catalog }: { catalog?: CatalogReference | null }) {
  if (!catalog?.vendor_part_number) return null;
  const facts = [
    catalog.payment_terms,
    catalog.currency,
    catalog.lead_time_days && catalog.lead_time_days + ' days',
    catalog.purchase_unit &&
      catalog.stock_per_purchase_unit &&
      catalog.stock_per_purchase_unit + ' per ' + catalog.purchase_unit,
  ].filter(Boolean);
  return (
    <small
      title={
        facts.length
          ? 'Catalog when selected · ' + facts.join(' · ')
          : 'pc/MRP supplier part number'
      }
    >
      Supplier item <strong>{catalog.vendor_part_number}</strong>
    </small>
  );
}

export function OrderCharges({ doc }: { doc: PurchaseDocument }) {
  if (
    doc.freight == null &&
    doc.tax == null &&
    doc.lot_charge == null &&
    doc.delivered_total == null
  )
    return (
      <p>
        <small>Only merchandise is priced. Shipping charges, setup and tax are unconfirmed.</small>
      </p>
    );
  const display = (value?: string | null) =>
    value == null ? 'Not confirmed' : money(value, doc.currency);
  return (
    <dl className="po-facts">
      <div>
        <dt>Freight{doc.freight_override != null ? ' · confirmed' : ''}</dt>
        <dd>{display(doc.freight)}</dd>
      </div>
      <div>
        <dt>Setup charge</dt>
        <dd>{display(doc.lot_charge)}</dd>
      </div>
      <div>
        <dt>Tax</dt>
        <dd>{display(doc.tax)}</dd>
      </div>
      <div>
        <dt>Delivered total</dt>
        <dd>{display(doc.delivered_total)}</dd>
      </div>
    </dl>
  );
}

function OrderFacts({
  order,
  interactive = false,
}: {
  order: PurchaseOrder;
  interactive?: boolean;
}) {
  const doc = order.document;
  const inventory = useContext(InventoryPartNavigation);
  return (
    <>
      <dl className="po-facts">
        <div>
          <dt>Payment terms</dt>
          <dd>{doc.terms || '—'}</dd>
        </div>
        <div>
          <dt>Ship to</dt>
          <dd>{doc.ship_to || '—'}</dd>
        </div>
        <div>
          <dt>{doc.blanket ? 'Release through' : 'Requested delivery'}</dt>
          <dd>{displayDate(doc.delivery_date)}</dd>
        </div>
        {doc.reference && (
          <div>
            <dt>Reference</dt>
            <dd>{doc.reference}</dd>
          </div>
        )}
        {doc.related_document && (
          <div>
            <dt>Related SO or contract</dt>
            <dd>{doc.related_document}</dd>
          </div>
        )}
        {doc.notes && (
          <div>
            <dt>Supplier instructions</dt>
            <dd>{doc.notes}</dd>
          </div>
        )}
      </dl>
      <div className="po-wrap">
        <table className="po-grid" aria-label="Purchase order lines">
          <thead>
            <tr>
              <th>Part</th>
              <th>{doc.blanket ? 'Limit' : 'Ordered'}</th>
              <th>Stock</th>
              <th>Price</th>
              <th>{doc.blanket ? 'Release through' : 'Requested'}</th>
              <th>Amount</th>
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((item) => (
              <tr key={item.line_id}>
                <th scope="row">
                  {inventory && interactive ? (
                    <button
                      className="po-link"
                      type="button"
                      onClick={() => inventory(item.part_number)}
                    >
                      {item.part_number}
                    </button>
                  ) : (
                    item.part_number
                  )}
                  <small>{item.description}</small>
                  <SupplierItem catalog={item.catalog} />
                  <small>
                    RFQ {item.request_id} · Reply {item.offer.revision}
                    {item.offer.reference ? ' · ' + item.offer.reference : ''}
                  </small>
                  {item.offer.specification && (
                    <small>Specification {specText(item.offer.specification)}</small>
                  )}
                  {interactive && (
                    <RecommendationLink part={item.part_number} snapshot={item.recommendation} />
                  )}
                </th>
                <td>
                  {item.purchase_quantity} {item.purchase_unit}
                  {item.offer.price_basis === 'pack' && (
                    <small>
                      × {item.units_per_purchase} {item.stock_unit}
                    </small>
                  )}
                </td>
                <td>
                  <strong>
                    {item.stock_quantity} {item.stock_unit}
                  </strong>
                  <small>
                    {doc.release_of || doc.blanket ? 'RFQ' : 'Requested'} {item.requested_quantity}
                  </small>
                  {interactive && item.split_award && (
                    <small>
                      Split award · {item.split_award.stock_share} {item.stock_unit} allocated
                    </small>
                  )}
                </td>
                <td>
                  {money(item.offer.price, doc.currency)}
                  <small>
                    {unitPrice(item.offer)} / {item.stock_unit}
                  </small>
                  <CatalogPrice
                    catalog={item.catalog}
                    stockUnit={item.stock_unit}
                    agreement={!!doc.release_of}
                  />
                  {Number(item.offer.discount_percent) > 0 && (
                    <small>{item.offer.discount_percent}% off</small>
                  )}
                  {Number(item.offer.tax_percent) > 0 && (
                    <small>{item.offer.tax_percent}% tax</small>
                  )}
                  {item.offer.freight != null && Number(item.offer.freight) > 0 && (
                    <small>RFQ freight {money(item.offer.freight, doc.currency)}</small>
                  )}
                  {item.offer.minimum_units && (
                    <small>
                      Minimum {item.offer.minimum_units} {item.purchase_unit}
                    </small>
                  )}
                  {item.offer.payment_terms && item.offer.payment_terms !== doc.terms && (
                    <small>Quoted terms {item.offer.payment_terms}</small>
                  )}
                  {item.offer.valid_until && (
                    <small>Price valid through {displayDate(item.offer.valid_until)}</small>
                  )}
                  {!doc.release_of && !currentReply(item.offer) && !order.po_number && (
                    <small className="po-caution">Expired</small>
                  )}
                </td>
                <td>
                  {displayDate(item.expected_date ?? doc.delivery_date)}
                  {!order.issued_document && order.confirmation && (
                    <PromisedDate order={order} line={item} />
                  )}
                  {item.offer.lead_days != null && (
                    <small>{item.offer.lead_days} days quoted</small>
                  )}
                  {item.offer.arrival_date && (
                    <small>Quoted arrival {displayDate(item.offer.arrival_date)}</small>
                  )}
                </td>
                <td className="po-numeric">{money(item.amount, doc.currency)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={5}>
                Merchandise total
              </th>
              <td className="po-numeric">{money(doc.total, doc.currency)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <OrderCharges doc={doc} />
    </>
  );
}

function PreviousRevision({
  view,
  revision,
  showRevision,
}: {
  view: OrderPanelProps;
  revision: string;
  showRevision?: (revision: string) => void;
}) {
  const [value, setValue] = useState<PurchaseOrder>();
  const [error, setError] = useState('');
  const {
    active,
    buyer,
    record: {
      order: { order_id: id },
    },
  } = view;
  useEffect(() => {
    if (!active) return;
    const task = new AbortController();
    void purchaseDetail(buyer, id, task.signal, revision)
      .then((result) => {
        if (!task.signal.aborted) setValue(result.order);
      })
      .catch((reason) => {
        if (!task.signal.aborted) setError(problemText(reason));
      });
    return () => task.abort();
  }, [active, id, revision, buyer]);
  if (error) return <p role="alert">{error}</p>;
  if (!value) return <p role="status">Opening revision…</p>;
  const latest = value.history[0];
  const copy = showRevision && historicalCopy(view.record.order, value);
  return (
    <div className="po-modal po-wide">
      {copy && (
        <div className="po-row po-callout">
          <strong>{copy}</strong>
          <OrderPrint
            active={active && !view.pending && !view.checkPosting}
            order={value}
            historyLabel={copy}
          />
        </div>
      )}
      {showRevision && !copy && (
        <p>No verified issue or amendment is available to print for this revision.</p>
      )}
      <strong>
        {orderLabel(value)} · {value.document.supplier_name}
      </strong>
      {latest && (
        <p>
          {historyEventLabel(latest)} by {latest.actor} · {displayDate(latest.recorded_at)} ·{' '}
          {statusLabel[value.status]} at this revision
        </p>
      )}
      {latest?.reason && <p>{latest.reason}</p>}
      {showRevision && (
        <PurchaseTrace view={view} selected={revision} showRevision={showRevision} />
      )}
      <PromiseSummary order={value} />
      <PurchaseReturns history={value} />
      <ReceiptReviewLog order={value} />
      <OrderFacts order={value} />
    </div>
  );
}

export function PurchaseHistory(
  view: OrderPanelProps & {
    revision?: string;
    showRevision: (revision?: string) => void;
  },
) {
  const {
    active,
    revision,
    showRevision,
    record: { order },
  } = view;
  const retained = order.issued_revision;
  return (
    <>
      <PurchaseTrace view={view} showRevision={showRevision} />
      <details className="po-details">
        <summary>
          <History size={16} /> History · {order.history.length}{' '}
          {order.history.length === 1 ? 'event' : 'events'}
        </summary>
        {retained && <p>Open an issued PO or posted amendment to print a historical copy.</p>}
        {retained && !order.history.some((item) => item.revision === retained) && (
          <div className="po-row">
            <strong>Last issued PO</strong>
            <button type="button" className="po-link" onClick={() => showRevision(retained)}>
              Revision {retained}
            </button>
          </div>
        )}
        {order.history.map((item) => (
          <div key={item.revision} className="po-row">
            <div>
              <strong>{historyEventLabel(item)}</strong>
              {item.assignment && (
                <p>
                  {item.assignment.substitute} for {item.assignment.requested_by} · Through{' '}
                  {displayDate(item.assignment.through)} · Revision {item.assignment.revision}
                </p>
              )}
              {item.invoice && (
                <p>
                  {item.invoice.reference} · {money(item.invoice.amount, order.document.currency)}{' '}
                  billed · {money(item.invoice.assigned, order.document.currency)} assigned to{' '}
                  {item.invoice.receivers.join(', ')}
                  {item.invoice.supersedes &&
                    ' · Corrects comparison from revision ' + item.invoice.supersedes}
                </p>
              )}
              {item.reason && <p>{item.reason}</p>}
              {item.confirmation && (
                <p>
                  {item.confirmation.reference}
                  {item.confirmation.split_promises?.length
                    ? ' · Split deliveries'
                    : item.confirmation.promised_date
                      ? ' · Promised ' + displayDate(item.confirmation.promised_date)
                      : ''}
                  {item.confirmation.tracking ? ' · Tracking ' + item.confirmation.tracking : ''}
                </p>
              )}
              <small>
                {item.actor} · {new Date(item.recorded_at).toLocaleString()}
              </small>
            </div>
            <button type="button" className="po-link" onClick={() => showRevision(item.revision)}>
              Revision {item.revision}
            </button>
          </div>
        ))}
      </details>
      {revision && active && (
        <LookupDialog
          key={revision}
          title={'Order revision ' + revision}
          closeLabel="Close revision"
          onClose={() => showRevision(undefined)}
        >
          <div className="po-history-view">
            <PreviousRevision view={view} revision={revision} showRevision={showRevision} />
          </div>
        </LookupDialog>
      )}
    </>
  );
}

export function PurchaseReview(view: OrderPanelProps) {
  const order = view.record.order;
  const proposal =
    !!order.issued_document ||
    (!!order.po_number && ['submitted', 'approved', 'draft'].includes(order.status));
  const changes =
    order.issued_document && order.document.change !== 'cancel_po'
      ? proposalChanges(order.issued_document, order.document)
      : [];
  const [previous, setPrevious] = useState(false);
  return (
    <>
      {proposal && order.issued_revision && (
        <div className="po-callout">
          <div className="po-row">
            <strong>
              {order.document.change === 'cancel_po'
                ? 'Requested cancellation'
                : 'Proposed amendment'}
            </strong>
            <button
              className="po-link"
              type="button"
              aria-expanded={previous}
              onClick={() => setPrevious(!previous)}
            >
              {previous ? 'Hide' : 'Compare with'} issued revision {order.issued_revision}
            </button>
          </div>
          {order.document.change_reason && <p>{order.document.change_reason}</p>}
          {changes.length > 0 && (
            <div className="po-wrap po-change-scroll">
              <table className="po-grid" aria-label="Changes in saved proposal">
                <thead>
                  <tr>
                    <th>Changed field</th>
                    <th>Issued</th>
                    <th>Proposed</th>
                  </tr>
                </thead>
                <tbody>
                  {changes.map((change) => (
                    <tr key={change.field}>
                      <th scope="row">{change.field}</th>
                      <td>{change.previous}</td>
                      <td>
                        <strong>{change.proposed}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {previous && <PreviousRevision view={view} revision={order.issued_revision} />}
        </div>
      )}
      {order.confirmation && order.status === 'received' && <PromiseSummary order={order} />}
      {(order.status !== 'draft' || !view.prepare) && <OrderFacts order={order} interactive />}
    </>
  );
}

export function OrderPrint({
  active,
  order,
  historyLabel,
}: {
  active: boolean;
  order: PurchaseOrder;
  historyLabel?: string;
}) {
  const retained =
    order.issued_document && ['submitted', 'draft', 'approved'].includes(order.status);
  if (
    !order.po_number ||
    (!retained && !['open', 'partial', 'received'].includes(order.status)) ||
    !active
  )
    return null;
  const doc = historyLabel ? order.document : (order.issued_document ?? order.document);
  const issued = order.history.find((event) => event.revision === order.issued_revision);
  return (
    <>
      <button type="button" className="settings-button" onClick={() => window.print()}>
        <Printer size={15} />{' '}
        {historyLabel ? 'Print historical PO' : retained ? 'Print issued PO' : 'Print PO'}
      </button>
      {createPortal(
        <article className="po-print-sheet" aria-hidden="true">
          <header>
            <strong>UTEM · Purchasing</strong>
            <b>Practice copy · Do not send</b>
          </header>
          <h1>Purchase order {order.po_number}</h1>
          <p>
            Revision {order.issued_revision}
            {issued ? ' · Issued ' + displayDate(issued.recorded_at) : ''}
          </p>
          <dl>
            <div>
              <dt>Supplier</dt>
              <dd>
                {doc.supplier_name} · {doc.supplier_id}
              </dd>
            </div>
            <div>
              <dt>Ship to</dt>
              <dd>{doc.ship_to}</dd>
            </div>
            <div>
              <dt>Terms</dt>
              <dd>{doc.terms}</dd>
            </div>
            {doc.reference && (
              <div>
                <dt>Reference</dt>
                <dd>{doc.reference}</dd>
              </div>
            )}
          </dl>
          <table>
            <thead>
              {historyLabel && (
                <tr>
                  <th className="po-history-banner" colSpan={5}>
                    {historyLabel} · PO {order.po_number} · Revision {order.issued_revision} · Do
                    not send
                  </th>
                </tr>
              )}
              <tr>
                <th>Part</th>
                <th>Quantity</th>
                <th>Unit price</th>
                <th>Required by</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((item) => (
                <tr key={item.line_id}>
                  <th scope="row">
                    {item.part_number}
                    <br />
                    {item.description}
                    {item.catalog?.vendor_part_number && (
                      <small>
                        Supplier item <strong>{item.catalog.vendor_part_number}</strong>
                      </small>
                    )}
                    {item.offer.reference && <p>Quote {item.offer.reference}</p>}
                  </th>
                  <td>
                    {item.purchase_quantity} {item.purchase_unit}
                    {item.offer.price_basis === 'pack' && (
                      <p>
                        {item.units_per_purchase} {item.stock_unit} each
                      </p>
                    )}
                  </td>
                  <td>
                    {money(item.offer.price, doc.currency)}
                    {Number(item.offer.discount_percent) > 0 && (
                      <small>{item.offer.discount_percent}% off</small>
                    )}
                    {item.offer.tax_percent != null && <small>{item.offer.tax_percent}% tax</small>}
                  </td>
                  <td>{displayDate(item.expected_date)}</td>
                  <td>{money(item.amount, doc.currency)}</td>
                </tr>
              ))}
              <tr>
                <td colSpan={5} className="po-print-total">
                  <h2>Merchandise total · {money(doc.total, doc.currency)}</h2>
                  <OrderCharges doc={doc} />
                  {doc.related_document && <p>Related SO or contract · {doc.related_document}</p>}
                  {doc.notes && <p>{doc.notes}</p>}
                </td>
              </tr>
            </tbody>
          </table>
        </article>,
        document.body,
      )}
    </>
  );
}
