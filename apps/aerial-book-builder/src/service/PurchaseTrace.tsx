import { useEffect, useState } from 'react';
import { ListTree } from 'lucide-react';
import type { PurchaseTraceEvent, ReceiptEntry, TraceQuote } from './generated/types.gen';
import { type OrderPanelProps, problemText } from './purchaseBoard';
import { type BuyerIdentity, purchaseTrace } from './purchaseClient';
import { displayDate, statusLabel } from './purchaseProjection';
import { relativeRevision, traceAction, traceObligations } from './purchaseTraceRules';
import { readQuote } from './supplierQuoteClient';
import './purchaseTrace.css';

type Props = {
  view: OrderPanelProps;
  selected?: string;
  showRevision: (revision: string) => void;
};

function SourceRequest({ buyer, source }: { buyer: BuyerIdentity; source: TraceQuote }) {
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState('');
  useEffect(() => {
    const task = new AbortController();
    void readQuote(buyer, source.request_id, task.signal)
      .then((request) => {
        if (task.signal.aborted) return;
        const line = request.lines.find(
          (row) => row.part_number === source.part_number && row.stock_unit === source.stock_unit,
        );
        const supplier = request.suppliers.find((row) => row.supplier_id === source.supplier_id);
        const reply = request.replies.find(
          (row) => row.supplier_id === source.supplier_id && row.part_number === source.part_number,
        );
        if (!line || !supplier || !reply)
          throw new Error(
            'Check the saved revision. The request no longer matches this supplier and part.',
          );
        setNote(
          'Requested ' +
            line.quantity +
            ' ' +
            line.stock_unit +
            ' · ' +
            supplier.name +
            ' · ' +
            displayDate(request.created_at) +
            (reply.revision !== source.reply_revision
              ? ' · Current reply ' +
                reply.revision +
                '. This revision keeps reply ' +
                source.reply_revision +
                '.'
              : ''),
        );
      })
      .catch((error) => {
        if (!task.signal.aborted) setFailure(problemText(error));
      });
    return () => task.abort();
  }, [buyer, source]);
  if (failure) return <p role="alert">{failure}</p>;
  return <p role="status">{note || 'Opening quote request…'}</p>;
}

function SavedQuote({ buyer, source }: { buyer: BuyerIdentity; source: TraceQuote }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" className="po-link" aria-expanded={open} onClick={() => setOpen(!open)}>
        RFQ {source.request_id} · reply {source.reply_revision}
      </button>
      {' · '}
      {source.part_number} · PO line {source.stock_quantity} {source.stock_unit}
      {source.reference && ' · Ref. ' + source.reference}
      {open && <SourceRequest buyer={buyer} source={source} />}
    </div>
  );
}

function Posting({ event, receipt }: { event: PurchaseTraceEvent; receipt?: ReceiptEntry }) {
  if (!event.verified) return null;
  return (
    <p>
      PO {event.po_number} · Issue revision {event.issued_revision}
      {receipt && (
        <>
          {' · Receiver '}
          {receipt.receiver_number} · {receipt.stock_quantity}{' '}
          {receipt.terms?.stock_unit ?? event.quotes[0]?.stock_unit} · {receipt.area}
          {receipt.packing_slip && ' · Slip ' + receipt.packing_slip}
          {receipt.transfer_number && ' · Transfer ' + receipt.transfer_number}
        </>
      )}
    </p>
  );
}

function TraceEntry({
  view,
  event,
  selected,
  showRevision,
  receipt,
}: Props & { event: PurchaseTraceEvent; receipt?: ReceiptEntry }) {
  const {
    revision,
    credit,
    replacement_delivery: delivery,
    replacement_order_id: replacement,
    assignment,
  } = event;
  const chosen = selected === revision;
  const openOrder =
    !selected &&
    !view.pending &&
    !view.dirty &&
    !view.checkPosting &&
    !view.record.order.pending_operation;
  return (
    <li
      className={chosen ? 'po-trace-selected' : undefined}
      aria-current={chosen ? 'step' : undefined}
    >
      <div className="po-row">
        <strong>{traceAction(event)}</strong>
        {!chosen && (
          <button type="button" className="po-link" onClick={() => showRevision(revision)}>
            Open revision {revision}
          </button>
        )}
      </div>
      <small>
        {selected && relativeRevision(revision, selected) + ' · '}
        {statusLabel[event.status]} · {event.actor} · {displayDate(event.recorded_at)}
      </small>
      {event.reason && <p>{event.reason}</p>}
      {assignment && (
        <p>
          {assignment.substitute} for {assignment.requested_by} · Through{' '}
          {displayDate(assignment.through)}
        </p>
      )}
      <Posting event={event} receipt={receipt} />
      {event.quotes.map((source) => (
        <SavedQuote
          key={source.request_id + ':' + source.part_number}
          source={source}
          buyer={view.buyer}
        />
      ))}
      {event.debit_number && (
        <p>
          Debit {event.debit_number}
          {credit &&
            (credit.resolution === 'credit_received'
              ? ' · Credit recorded '
              : ' · Replacement agreed ') + credit.reference}
          {delivery &&
            ' · PO ' +
              delivery.po_number +
              ' · Receiver ' +
              delivery.receiver_number +
              ' · Slip ' +
              delivery.packing_slip}
          {replacement && (
            <>
              {' '}
              ·{' '}
              {openOrder ? (
                <button type="button" className="po-link" onClick={() => view.open(replacement)}>
                  Replacement order {replacement}
                </button>
              ) : (
                'Replacement order ' + replacement
              )}
            </>
          )}
        </p>
      )}
    </li>
  );
}

function Timeline(props: Props) {
  const { view } = props;
  const {
    buyer,
    record: { order },
  } = view;
  // The parent key includes the order, revision and signed-in buyer. Refreshing
  // the same revision must not fetch or append the last page twice.
  const [anchor] = useState(order);
  const [after, setAfter] = useState<string>();
  const [page, setPage] = useState<{ events: PurchaseTraceEvent[]; next: string | null }>();
  const [failure, setFailure] = useState('');
  useEffect(() => {
    const task = new AbortController();
    void purchaseTrace(buyer, anchor, task.signal, after)
      .then((result) => {
        if (task.signal.aborted) return;
        setPage((previous) => ({
          events: after ? [...(previous?.events ?? []), ...result.events] : result.events,
          next: result.next_after,
        }));
      })
      .catch((error) => {
        if (!task.signal.aborted) setFailure(problemText(error));
      });
    return () => task.abort();
  }, [after, buyer, anchor]);
  if (failure) return <p role="alert">{failure}</p>;
  if (!page) return <p role="status">Opening saved events…</p>;
  const receipts = new Map(order.receipts.map((row) => [row.posted_revision, row]));
  const obligations = traceObligations(order);
  const latest = !page.next && [...page.events].reverse().find((event) => event.verified);
  return (
    <>
      <section aria-label="Current commitments" className="po-trace-current">
        <strong>
          Latest through revision {order.revision} · {statusLabel[order.status]}
        </strong>
        {(view.checkPosting || order.pending_operation) && (
          <p role="status">Check the original action on this order. Do not post it again.</p>
        )}
        {order.status === 'approved' && <p>Approval alone does not confirm posting.</p>}
        {latest && (
          <p>
            Last verified posting · {traceAction(latest)} · Revision {latest.revision}
          </p>
        )}
        {obligations.length > 0 ? (
          <ul>
            {obligations.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          order.po_number &&
          !order.pending_operation &&
          !view.checkPosting && (
            <p>No open quantity, hold or supplier response due on this record.</p>
          )
        )}
        {order.receipts.some((row) => !!row.debit_number) && (
          <small>Supplier responses do not confirm payment.</small>
        )}
      </section>
      <ol aria-label="Saved events">
        {page.events.map((event) => (
          <TraceEntry
            key={event.revision}
            {...props}
            event={event}
            receipt={receipts.get(event.revision)}
          />
        ))}
      </ol>
      <small role="status">
        Showing revisions 1–{page.events.at(-1)?.revision} of {order.revision}
      </small>
      {page.next && (
        <button
          className="settings-button"
          type="button"
          disabled={after === page.next}
          onClick={() => setAfter(page.next ?? undefined)}
        >
          {after === page.next ? 'Opening…' : 'More events'}
        </button>
      )}
    </>
  );
}

function TraceDisclosure(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="po-details po-trace"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ListTree size={16} />
        Trace commitment
      </summary>
      {open && <Timeline {...props} />}
    </details>
  );
}

export function PurchaseTrace(props: Props) {
  const { active, buyer, record } = props.view;
  if (!active || record.supports_trace !== true) return null;
  const { order } = record;
  const key = [
    buyer.context.instance_id,
    buyer.context.actor_sid,
    order.order_id,
    order.revision,
  ].join(':');
  return <TraceDisclosure key={key} {...props} />;
}
