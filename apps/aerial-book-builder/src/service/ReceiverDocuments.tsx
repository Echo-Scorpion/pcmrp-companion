import { useMemo, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Printer, Tags } from 'lucide-react';
import type { PurchaseOrder } from './generated/types.gen';
import type { BuyerIdentity } from './purchaseClient';
import { displayDate, eventLabel, statusLabel } from './purchaseProjection';
import { problemText, type OrderPanelProps } from './purchaseBoard';
import { OtherOrderMovements, ReceiptReviewAction } from './ReceiptReviewActions';
import { reviewsOf, reviewSummary } from './receiptReviews';
import { ReceiverLabelPreview } from './ReceiverLabelPreview';
import { ReceiverLabelCheck } from './ReceiverLabelCheck';
import { labelSet, recountNeeded } from './receiverLabelLookup';
import {
  labelAvailability,
  receiverLabelSource,
  type LabelSource,
  type ReceiverBox,
} from './receiverLabels';
import {
  debitStatus,
  inspectionTransfer,
  receiverPacket,
  receiverWorkbook,
  slipComparison,
  type ReceiverPacket,
} from './receiverEvidence';
import ExcelExport from './ExcelExport';
import './purchaseDocuments.css';

type Props = {
  active: boolean;
  order: PurchaseOrder;
  pending?: boolean;
  buyer: BuyerIdentity;
  view?: OrderPanelProps;
};

export default function ReceiverDocuments({ active, order, pending, buyer, view }: Props) {
  const [selected, setSelected] = useState<string>();
  const [printing, setPrinting] = useState<ReceiverPacket>();
  const [labels, setLabels] = useState<{
    source: LabelSource;
    tracked: boolean;
    saved?: ReceiverBox[];
  }>();
  const [opened, setOpened] = useState<string[]>([]);
  const [error, setError] = useState('');
  const options = useMemo(() => {
    const slips = new Map<string, string>();
    for (const e of order.receipts)
      if (e.operation === 'receive_po') slips.set(e.receiver_number, e.packing_slip);
    return Array.from(slips.entries()).reverse();
  }, [order.receipts]);
  const latest = order.receipt_reviews?.at(-1);
  const recentlySaved =
    latest?.revision === order.revision && latest.review.kind === 'labels'
      ? latest.review.receiver_number
      : undefined;
  const id = selected ?? recentlySaved ?? options[0]?.[0] ?? '';
  const arrival = order.receipts.find(
    (entry) => entry.operation === 'receive_po' && entry.receiver_number === id,
  );
  const disabled = !active || pending || !options.length;
  const title = id ? 'Print receiver' : 'Print all receivers';
  const unavailable = labelAvailability(order, id);
  const tracked = view?.record.supports_receipt_reviews === true;
  const current = tracked && id ? labelSet(order, id) : undefined;
  const changes = tracked && recountNeeded(order, id);
  const maySave = tracked && !!view?.receive && !!arrival?.posted_revision;
  if (
    labels &&
    (!active ||
      unavailable ||
      labels.tracked !== tracked ||
      (tracked && !labels.saved && !maySave) ||
      labels.source.receiver !== id ||
      labels.source.orderId !== order.order_id ||
      labels.source.revision !== order.revision)
  )
    setLabels(undefined);

  function previewLabels(saved?: ReceiverBox[]) {
    if (disabled || unavailable || (tracked && !saved && !maySave)) return;
    view?.resetProblem();
    setError('');
    try {
      setLabels({ source: receiverLabelSource(order, id), tracked, saved });
    } catch (reason) {
      setError(problemText(reason));
    }
  }

  async function saveSet(boxes: ReceiverBox[], recounted: boolean) {
    if (!view || disabled || !maySave || !arrival?.posted_revision) return false;
    return view.edit({
      action: 'review_receipt',
      receipt_review: {
        kind: 'labels',
        receiver_number: arrival.receiver_number,
        posted_revision: arrival.posted_revision,
        recounted,
        boxes: boxes.map(({ area, quantity }) => ({ area, quantity })),
      },
    });
  }

  function print() {
    setError('');
    try {
      const packet = receiverPacket(order, id);
      if (packet.movements.length > 3000)
        throw new Error(
          'Choose a single receiver or use Excel to retain more than 3,000 movements.',
        );
      flushSync(() => setPrinting(packet));
      window.print();
    } catch (reason) {
      setError(problemText(reason));
    } finally {
      setPrinting(undefined);
    }
  }

  return (
    <section aria-label="Receiver documents" className="po-receiver-documents">
      <div className="po-row">
        <label>
          Receiver
          <select
            value={id}
            disabled={disabled}
            aria-label="Receiver for print or export"
            onChange={(event) => {
              setSelected(event.target.value);
              setError('');
            }}
          >
            {options.map(([number, slip]) => (
              <option key={number} value={number}>
                {number} · Slip {slip}
              </option>
            ))}
            {options.length > 1 && <option value="">All receivers ({options.length})</option>}
          </select>
        </label>
        <div className="po-actions">
          {arrival?.terms && view && (
            <ReceiptReviewAction
              key={id}
              view={view}
              kind="count_review"
              entry={arrival}
              unit={arrival.terms.stock_unit}
            />
          )}
          <button type="button" className="settings-button" disabled={disabled} onClick={print}>
            <Printer aria-hidden size={15} />
            {title}
          </button>
          <button
            type="button"
            className="settings-button"
            disabled={disabled || !!unavailable || (tracked && !maySave)}
            title={unavailable ?? 'Preview receiving labels for this packing slip'}
            onClick={() => previewLabels()}
          >
            <Tags aria-hidden size={15} />
            Box labels
          </button>
          {current && (
            <button
              type="button"
              className="settings-button"
              disabled={disabled || !!unavailable}
              onClick={() => previewLabels(current.boxes)}
            >
              <Printer aria-hidden size={15} /> Print saved labels
            </button>
          )}
          <ExcelExport
            key={JSON.stringify([order.revision, id, active])}
            source={order}
            scope={id ? 'Receiver ' + id : 'All receivers'}
            alternatives={
              id && options.length > 1
                ? [
                    {
                      label: 'All receivers for this PO',
                      load: () => receiverWorkbook(receiverPacket(order)),
                    },
                  ]
                : []
            }
            disabled={disabled}
            title="Export the selected receipts, linked movements and PO balances"
            workbook={() => receiverWorkbook(receiverPacket(order, id))}
          />
        </div>
      </div>
      {!options.length && (
        <p role="alert">No verified receipt is attached. Refresh this order before printing.</p>
      )}
      {!!options.length && unavailable && <small>{unavailable}</small>}
      {tracked && id && !maySave && <small>Receiving can save a new label set.</small>}
      {tracked && id && changes && !current && (
        <small className="po-caution">Recount this Receiver before preparing new labels.</small>
      )}
      {current && (
        <small>
          Saved set · Rev {current.revision} · {current.boxes.length} labels ·{' '}
          {current.boxes[0].reference}{' '}
          {current.boxes.length > 1 && 'through ' + current.boxes.at(-1)?.reference}
        </small>
      )}
      {tracked && !disabled && <ReceiverLabelCheck buyer={buyer} orderId={order.order_id} />}
      {labels && (
        <ReceiverLabelPreview
          buyer={buyer}
          source={labels.source}
          saved={labels.saved}
          previous={(!tracked || !!labels.saved) && opened.includes(id)}
          recount={!labels.saved && changes}
          pending={pending}
          problem={view?.problem}
          onSave={tracked && !labels.saved ? saveSet : undefined}
          onClose={() => {
            if (!pending) setLabels(undefined);
          }}
          onOpened={() => {
            setOpened((previous) => (previous.includes(id) ? previous : [...previous, id]));
            setLabels(undefined);
          }}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {active && printing && createPortal(<ReceiverPages packet={printing} />, document.body)}
    </section>
  );
}

function ReceiverPages({ packet }: { packet: ReceiverPacket }) {
  const { order, receivers, lines } = packet;
  const cancelled = order.status === 'cancelled';
  return (
    <article className="po-print-sheet po-receiver-sheet" aria-hidden="true">
      {receivers.map(({ entry, part, unit, description, history, held }, index) => {
        const terms = entry.terms;
        const { balance, line } = lines.find((r) => r.line.line_id === entry.line_id)!;
        return (
          <section key={index} className="po-receipt-page">
            <header>
              <strong>UTEM · Receiving</strong>
              <b>pc/MRP practice copy · Internal record</b>
            </header>
            <h1>Receiver {entry.receiver_number}</h1>
            <p>
              PO {order.po_number} · Packing slip {entry.packing_slip} ·{' '}
              {displayDate(entry.received_date)}
            </p>
            <dl>
              <div>
                <dt>Supplier</dt>
                <dd>
                  {terms?.supplier_name ?? order.document.supplier_name} ·{' '}
                  {terms?.supplier_id ?? order.document.supplier_id}
                </dd>
              </div>
              <div>
                <dt>Received by</dt>
                <dd>
                  {entry.actor} · {entry.area === 'Hold' ? 'Inspection hold' : 'Stores'}
                </dd>
              </div>
              <div>
                <dt>Part</dt>
                <dd>
                  {part} · {description}
                </dd>
              </div>
              <div>
                <dt>Received</dt>
                <dd>
                  {entry.stock_quantity} {unit}
                  {entry.slip_quantity != null && (
                    <small>{slipComparison(entry.stock_quantity, entry.slip_quantity, unit)}</small>
                  )}
                  {entry.area === 'Hold' && (
                    <small>
                      Still in inspection · {held} {unit}
                    </small>
                  )}
                </dd>
              </div>
              <div>
                <dt>Original PO price</dt>
                <dd>
                  {terms ? (
                    <>
                      {terms.price} {terms.currency} per {terms.purchase_unit}
                      {terms.price_basis === 'pack' && (
                        <>
                          {' '}
                          · {terms.units_per_purchase} {unit} per pack
                        </>
                      )}
                      {terms.reference && <small>Quote {terms.reference}</small>}
                      {terms.discount_percent != null && (
                        <small>Discount {terms.discount_percent}%</small>
                      )}
                      {terms.tax_percent != null && <small>Tax {terms.tax_percent}%</small>}
                    </>
                  ) : (
                    'Original terms unavailable'
                  )}
                </dd>
              </div>
              <div>
                <dt>Source</dt>
                <dd>
                  {terms && <>Issued revision {terms.issued_revision} · </>}
                  {entry.posted_revision
                    ? 'Receipt revision ' + entry.posted_revision
                    : 'Receipt posted'}
                  <small>{new Date(entry.recorded_at).toLocaleString()}</small>
                </dd>
              </div>
            </dl>
            {entry.freight_charged != null && (
              <p className="po-print-caption">
                <strong>Receiver freight</strong> · {entry.freight_charged}{' '}
                {terms?.currency ?? order.document.currency}
                {entry.extra_freight && <> · Includes approved extra {entry.extra_freight}</>}
              </p>
            )}
            {terms?.order_at_receipt && (
              <p className="po-print-caption">
                <strong>Whole PO at receipt</strong> · Merchandise {terms.order_at_receipt.total}{' '}
                {terms.currency}
                {terms.order_at_receipt.freight != null && (
                  <> · Freight {terms.order_at_receipt.freight}</>
                )}
                {terms.order_at_receipt.lot_charge != null && (
                  <> · Lot {terms.order_at_receipt.lot_charge}</>
                )}
                {terms.order_at_receipt.tax != null && <> · Tax {terms.order_at_receipt.tax}</>}
                {terms.order_at_receipt.delivered_total != null && (
                  <>
                    {' '}
                    · Delivered {terms.order_at_receipt.delivered_total} {terms.currency}
                  </>
                )}
                {terms.order_at_receipt.related_document && (
                  <> · SO / contract {terms.order_at_receipt.related_document}</>
                )}
              </p>
            )}
            <h2>Receiving and inspection history</h2>
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Event</th>
                  <th>Quantity</th>
                  <th>Recorded by</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {history.map(({ entry: e }, i) => (
                  <tr key={i}>
                    <td>{displayDate(e.received_date)}</td>
                    <th scope="row">
                      {eventLabel[e.operation] ?? e.operation}
                      <small>{e.area}</small>
                    </th>
                    <td>
                      {e.stock_quantity} {unit}
                    </td>
                    <td>
                      {e.actor}
                      <small>{new Date(e.recorded_at).toLocaleString()}</small>
                    </td>
                    <td>
                      {e.operation === 'accept_receipt' ? (
                        <>
                          {inspectionTransfer(e)?.label}
                          {e.reason && <small>{e.reason}</small>}
                        </>
                      ) : (
                        e.reason || '—'
                      )}
                      {e.debit_number && (
                        <small>
                          Debit {e.debit_number} · {debitStatus(e)}
                        </small>
                      )}
                      {e.credit && <small>Reference {e.credit.reference}</small>}
                      {e.responses?.map((response) => (
                        <small key={response.revision}>
                          {response.resolution === 'replacement_agreement'
                            ? 'Replacement'
                            : 'Credit'}{' '}
                          · {response.reference} · {response.stock_quantity} {unit} ·{' '}
                          {response.actor}
                        </small>
                      ))}
                      {e.replacement_open_quantity != null && (
                        <small>
                          {e.replacement_open_quantity} {unit} still due
                        </small>
                      )}
                      {e.replacement_deliveries?.map((link) => (
                        <small
                          key={
                            link.allocation_revision ??
                            link.order_id +
                              '-' +
                              link.posted_revision +
                              '-' +
                              link.agreement_reference
                          }
                        >
                          {link.agreement_reference && link.agreement_reference + ' · '}
                          PO {link.po_number} · Receiver {link.receiver_number} · Slip{' '}
                          {link.packing_slip}
                          {' · '}
                          {link.stock_quantity} {unit} · {displayDate(link.received_date)}
                          {link.allocation_revision &&
                            ' · Allocation rev ' + link.allocation_revision}
                        </small>
                      ))}
                      {e.prior_replacement_order_ids?.map((id) => (
                        <small key={id}>Cancelled draft #{id}</small>
                      ))}
                      {e.replacement_order_id && (
                        <small>
                          {e.replacement_draft_cancelled
                            ? 'Cancelled draft #'
                            : 'Replacement order '}
                          {e.replacement_order_id}
                        </small>
                      )}
                      {e.posted_revision && <small>Revision {e.posted_revision}</small>}
                      {e.inspection_revision && (
                        <small>Inspection rev {e.inspection_revision}</small>
                      )}
                      {reviewsOf(order, e).map((record) => (
                        <small key={record.revision}>
                          Rev {record.revision} · {reviewSummary(record, unit)}
                          {record.related_revisions?.length
                            ? ' · Movement revisions ' + record.related_revisions.join(', ')
                            : ''}
                          {' · '}
                          {record.actor} · {displayDate(record.recorded_at)}
                        </small>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {reviewsOf(order, entry).map((record) =>
              record.review.kind === 'count_review' && record.other_orders?.movements.length ? (
                <section key={record.revision}>
                  <h2>Other PO movements · Count review rev {record.revision}</h2>
                  <OtherOrderMovements record={record} />
                </section>
              ) : null,
            )}
            <section className="po-receipt-balance">
              <h2>PO balance · all receivers for {part}</h2>
              <p>
                Order revision {order.revision} · {statusLabel[order.status]} · Quantities in {unit}
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Ordered</th>
                    <th>Usable</th>
                    <th>In inspection</th>
                    <th>Returned</th>
                    <th>{cancelled ? 'Cancelled' : 'Open'}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{line.stock_quantity}</td>
                    <td>{balance.usable_quantity}</td>
                    <td>{balance.held_quantity}</td>
                    <td>{balance.rejected_quantity}</td>
                    <td>{balance.open_quantity}</td>
                  </tr>
                </tbody>
              </table>
            </section>
          </section>
        );
      })}
    </article>
  );
}
