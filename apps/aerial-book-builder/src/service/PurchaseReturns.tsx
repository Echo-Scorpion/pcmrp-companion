import { useEffect, useState } from 'react';
import Big from 'big.js';
import { RotateCcw } from 'lucide-react';
import type {
  PurchaseOrder,
  ReceiptEntry,
  ReplacementDelivery,
  ReplacementMatches,
} from './generated/types.gen';
import { LookupDialog } from './LookupDialog';
import type { OrderPanelProps } from './purchaseBoard';
import { replacementMatches } from './purchaseClient';
import { receiptReviewLines, replacementDue } from './purchaseReceiptReview';
import { ReceiptReviewAction } from './ReceiptReviewActions';
import { pickupEvidence, reviewsOf, stockCount } from './receiptReviews';
import { slipComparison } from './receiverEvidence';
import { allocationBalance, allocationKey, responseBreakdown } from './supplierResponses';
import { displayDate } from './purchaseProjection';
import { quoteDecimal } from './supplierQuoteSeed';

function CreditDialog({
  view,
  entry,
  close,
}: {
  view: OrderPanelProps;
  entry: ReceiptEntry;
  close: () => void;
}) {
  const [reference, setReference] = useState('');
  const [agreement, setAgreement] = useState(false);
  const { order, supports_receipt_reviews: partial } = view.record;
  const unit = (order.issued_document ?? order.document).lines.find(
    (line) => line.line_id === entry.line_id,
  )?.stock_unit;
  const remaining = responseBreakdown(entry)?.unanswered;
  const [quantity, setQuantity] = useState(remaining ?? '');
  const amount = stockCount(quantity, true);
  const valid = !!reference.trim() && !!amount && !!remaining && Big(amount).lte(remaining);
  return (
    <LookupDialog
      active={view.active}
      title={'Resolve debit ' + entry.debit_number}
      closeLabel="Close supplier response"
      onClose={close}
    >
      <form
        className="po-modal"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid || view.pending) return;
          void view
            .edit({
              action: 'resolve_credit',
              debit_number: entry.debit_number,
              ...(partial &&
                amount &&
                (entry.responses?.length || !Big(amount).eq(entry.stock_quantity)) && {
                  response_quantity: amount,
                }),
              credit: {
                resolution: agreement ? 'replacement_agreement' : 'credit_received',
                reference: reference.trim(),
              },
            })
            .then((done) => {
              if (done) close();
            });
        }}
      >
        <p>
          Record the supplier’s reply. Any unanswered quantity stays in Credit expected. Accounting
          stays unchanged.
        </p>
        {partial && (
          <label>
            Quantity covered ({unit})
            <input
              inputMode="decimal"
              maxLength={19}
              required
              value={quantity}
              disabled={view.pending}
              onChange={(e) => setQuantity(e.target.value)}
            />
            <small role="status">
              {amount && remaining && Big(amount).lte(remaining)
                ? Big(remaining).minus(amount).toFixed() +
                  ' ' +
                  unit +
                  ' still awaiting reply after this response'
                : 'Enter up to ' + remaining + ' ' + unit}
            </small>
          </label>
        )}
        <label>
          Supplier response
          <select
            value={agreement ? 'replacement' : 'credit'}
            onChange={(e) => setAgreement(e.target.value === 'replacement')}
          >
            <option value="credit">Credit received</option>
            <option value="replacement">No-charge replacement agreed</option>
          </select>
        </label>
        {agreement && (
          <p className="po-destination">
            Follow this quantity under Replacements. The agreement leaves the original PO and stock
            unchanged. Keep the same reference on the separate zero-price PO or supplier quote.
          </p>
        )}
        {agreement && entry.replacement_order_id && !entry.replacement_draft_cancelled && (
          <p className="po-caution">
            Check replacement #{entry.replacement_order_id}. An active order or an earlier paid
            receipt blocks this agreement.
          </p>
        )}
        <label>
          {agreement ? 'Agreement reference' : 'Supplier credit reference'}
          <input
            required
            maxLength={256}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
        </label>
        {view.problem && <p role="alert">{view.problem}</p>}
        <div className="po-actions">
          <button className="workspace-primary" type="submit" disabled={!valid || view.pending}>
            Record supplier response
          </button>
        </div>
      </form>
    </LookupDialog>
  );
}

function LinkDeliveryDialog({
  view,
  entry,
  close,
}: {
  view: OrderPanelProps;
  entry: ReceiptEntry;
  close: () => void;
}) {
  const [po, setPo] = useState('');
  const [receiver, setReceiver] = useState('');
  const [slip, setSlip] = useState('');
  const [manual, setManual] = useState<ReplacementDelivery>();
  const [quantity, setQuantity] = useState('');
  const supportsSplit = view.record.supports_receipt_reviews === true;
  const agreements =
    responseBreakdown(entry)?.agreements.filter((item) => Big(item.due).gt(0)) ?? [];
  const [reference, setReference] = useState(
    agreements.length === 1 ? agreements[0].reference : '',
  );
  const due = agreements.find((item) => item.reference === reference)?.due;
  const [matches, setMatches] = useState<
    ReplacementMatches | 'loading' | 'unavailable' | 'stale' | undefined
  >('loading');
  const order = view.record.order;
  const { buyer } = view;
  const debit = entry.debit_number;
  const { order_id, revision } = order;
  useEffect(() => {
    if (!debit || (supportsSplit && !reference)) return;
    const ctl = new AbortController();
    void replacementMatches(
      buyer,
      { order_id, revision },
      debit,
      ctl.signal,
      supportsSplit ? { reference, delivery: manual } : undefined,
    )
      .then((result) => {
        if (!ctl.signal.aborted) setMatches(result);
      })
      .catch(() => {
        if (!ctl.signal.aborted) setMatches('unavailable');
      });
    return () => ctl.abort();
  }, [buyer, order_id, revision, debit, supportsSplit, reference, manual]);
  const issued = order.issued_document ?? order.document;
  const line = issued.lines.find((item) => item.line_id === entry.line_id);
  const choices = typeof matches === 'object' && !view.problem ? matches.deliveries : [];
  const chosen = choices.find(
    (item) =>
      item.po_number === po &&
      item.receiver_number === receiver &&
      item.packing_slip === slip.trim(),
  );
  const available = chosen && allocationBalance(chosen);
  const amount = stockCount(quantity, true);
  const assignable =
    !!amount &&
    !!available &&
    !!chosen &&
    !!due &&
    Big(available).eq(chosen.stock_quantity) &&
    Big(amount).lte(available) &&
    Big(amount).lte(due);
  const complete =
    matches !== 'stale' &&
    /^\d{6}$/.test(po) &&
    po !== order.po_number &&
    /^\d{6}$/.test(receiver) &&
    !!slip.trim();
  const valid = complete && (!supportsSplit || assignable);
  return (
    <LookupDialog
      active={view.active}
      title="Link replacement delivery"
      closeLabel="Close delivery link"
      onClose={close}
    >
      <form
        className="po-modal po-receive-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || view.pending) return;
          void view
            .edit({
              action: 'link_replacement',
              debit_number: entry.debit_number,
              ...(supportsSplit &&
                amount &&
                available && {
                  allocation: { reference, stock_quantity: amount, expected_unassigned: available },
                }),
              replacement_delivery: {
                po_number: po,
                receiver_number: receiver,
                packing_slip: slip.trim(),
              },
            })
            .then((done) => {
              if (done) close();
            });
        }}
      >
        <div className="po-entry-fields">
          <div>
            <strong>
              {issued.supplier_name} · {line?.part_number} ·{' '}
              {due ?? entry.replacement_open_quantity} {line?.stock_unit} still due
            </strong>
            <p>
              PO {order.po_number} · Debit {entry.debit_number} · {reference}
            </p>
          </div>
          {agreements.length > 1 && (
            <label>
              Agreement
              <select
                required
                value={reference}
                disabled={view.pending}
                onChange={(e) => {
                  setReference(e.target.value);
                  setManual(undefined);
                  setQuantity('');
                  setMatches('loading');
                  setPo('');
                  setReceiver('');
                  setSlip('');
                  view.resetProblem();
                }}
              >
                <option value="">Choose an agreement</option>
                {agreements.map((item) => (
                  <option key={item.reference} value={item.reference}>
                    {item.reference} · {item.due} {line?.stock_unit} due
                  </option>
                ))}
              </select>
            </label>
          )}
          <p>
            Use a verified Receiver on a separate zero-price line. The PO or supplier quote must
            carry the agreement reference. Finish inspection first.
          </p>
          {reference && matches === 'loading' && (
            <small role="status">Checking for matching deliveries…</small>
          )}
          {matches === 'unavailable' && (
            <small role="status">Suggestions unavailable. Enter the delivery details below.</small>
          )}
          {matches === 'stale' && (
            <p role="alert">This order changed. Refresh and review the latest revision.</p>
          )}
          {choices.length > 0 && (
            <label>
              Matching deliveries
              <select
                disabled={view.pending}
                value={chosen ? po + '-' + receiver : ''}
                onChange={(event) => {
                  const item = choices.find(
                    (row) => row.po_number + '-' + row.receiver_number === event.target.value,
                  );
                  setPo(item?.po_number ?? '');
                  setReceiver(item?.receiver_number ?? '');
                  setSlip(item?.packing_slip ?? '');
                  setQuantity('');
                }}
              >
                <option value="">Choose a Receiver or enter details below</option>
                {choices.map((item) => {
                  const key = item.po_number + '-' + item.receiver_number;
                  return (
                    <option key={key} value={key}>
                      {item.stock_quantity} {line?.stock_unit} · {displayDate(item.received_date)} ·
                      PO {item.po_number} · Receiver {item.receiver_number} · {item.packing_slip}
                    </option>
                  );
                })}
              </select>
            </label>
          )}
          {typeof matches === 'object' && !view.problem && (matches.limited || !choices.length) && (
            <small role="status">
              {matches.limited
                ? 'Recent deliveries only. Enter other delivery details below.'
                : 'No verified match found. Check the PO, Receiver and packing slip.'}
            </small>
          )}
          <div className="po-pair">
            <label>
              Replacement PO
              <input
                required
                inputMode="numeric"
                maxLength={6}
                pattern="[0-9]{6}"
                value={po}
                onChange={(e) => setPo(e.target.value)}
              />
            </label>
            <label>
              Receiver number
              <input
                required
                inputMode="numeric"
                maxLength={6}
                pattern="[0-9]{6}"
                value={receiver}
                onChange={(e) => setReceiver(e.target.value)}
              />
            </label>
          </div>
          {po === order.po_number && (
            <p className="po-caution">Use a different PO from the original return.</p>
          )}
          <label>
            Packing slip
            <input
              required
              maxLength={256}
              value={slip}
              onChange={(e) => setSlip(e.target.value)}
            />
          </label>
          {supportsSplit ? (
            <>
              <button
                className="settings-button"
                type="button"
                disabled={!reference || !complete || matches === 'loading' || view.pending}
                onClick={() => {
                  view.resetProblem();
                  setMatches('loading');
                  setQuantity('');
                  setManual({
                    po_number: po,
                    receiver_number: receiver,
                    packing_slip: slip.trim(),
                  });
                }}
              >
                Check delivery
              </button>
              {chosen && available && (
                <>
                  <p>
                    {chosen.accepted_quantity} {line?.stock_unit} accepted · {available}{' '}
                    {line?.stock_unit} unassigned
                  </p>
                  {chosen.allocations?.map((part) => (
                    <small key={allocationKey(part)}>
                      PO {part.po_number} · Debit {part.debit_number} · {part.reference} ·{' '}
                      {part.stock_quantity} {line?.stock_unit}
                      {part.allocation_revision && ' · Rev ' + part.allocation_revision}
                    </small>
                  ))}
                  <label>
                    Assign to this debit ({line?.stock_unit})
                    <input
                      required
                      inputMode="decimal"
                      value={quantity}
                      maxLength={19}
                      disabled={view.pending}
                      onChange={(e) => setQuantity(e.target.value)}
                    />
                  </label>
                  <small role="status">
                    {assignable && due && amount
                      ? Big(available).minus(amount).toFixed() +
                        ' ' +
                        line?.stock_unit +
                        ' unassigned after this link · ' +
                        Big(due).minus(amount).toFixed() +
                        ' ' +
                        line?.stock_unit +
                        ' still due on this agreement'
                      : 'Enter a positive amount within both balances.'}
                  </small>
                </>
              )}
              <p className="po-destination">
                Check this Receiver again to assign any remainder. Linking adds no stock or payment.
              </p>
            </>
          ) : (
            <p className="po-destination">
              This links the entire accepted quantity on that Receiver. Stock and accounting stay
              unchanged.
            </p>
          )}
          {view.problem && <p role="alert">{view.problem}</p>}
        </div>
        <div className="po-actions">
          <button type="button" className="settings-button" disabled={view.pending} onClick={close}>
            Cancel
          </button>
          <button className="workspace-primary" type="submit" disabled={!valid || view.pending}>
            Link verified delivery
          </button>
        </div>
      </form>
    </LookupDialog>
  );
}

function DebitActions({ view, debit }: { view: OrderPanelProps; debit: ReceiptEntry }) {
  const { active, approve, receive, prepare, pending, resetProblem, edit } = view;
  const { order } = view.record;
  const [dialog, setDialog] = useState<'credit' | 'delivery'>();
  const blocked = pending || awaitingConfirmation(order) || !!view.checkPosting || view.dirty;
  const breakdown = responseBreakdown(debit);
  const agreed = !!breakdown?.agreements.length || debit.replacement_open_quantity != null;
  const unanswered = !!breakdown && Big(breakdown.unanswered).gt(0);
  const unit = (order.issued_document ?? order.document).lines.find(
    (line) => line.line_id === debit.line_id,
  )?.stock_unit;
  const redraft = debit.replacement_draft_cancelled;
  const outstanding = quoteDecimal(debit.replacement_open_quantity ?? '', true);
  function show(next?: 'credit' | 'delivery') {
    if (pending) return;
    resetProblem();
    setDialog(next);
  }
  return (
    <>
      <div className="po-actions">
        {prepare && !!breakdown && !agreed && (!debit.replacement_order_id || redraft) && (
          <button
            className="settings-button"
            type="button"
            disabled={blocked}
            onClick={() =>
              void edit({
                action: redraft ? 'redraft_replacement' : 'replace',
                debit_number: debit.debit_number,
              })
            }
          >
            {redraft ? 'Create new replacement draft' : 'Create replacement draft'}
          </button>
        )}
        {unanswered && unit && (
          <ReceiptReviewAction view={view} entry={debit} kind="assignment" unit={unit} />
        )}
        {unanswered &&
          approve &&
          (!debit.responses?.length || view.record.supports_receipt_reviews) && (
            <button
              className="settings-button"
              type="button"
              disabled={blocked}
              onClick={() => show('credit')}
            >
              Record supplier response
            </button>
          )}
        {receive && outstanding && replacementDue(order, debit) != null && (
          <button
            className="settings-button"
            type="button"
            disabled={blocked}
            onClick={() => show('delivery')}
          >
            Link delivery
          </button>
        )}
      </div>
      {active && approve && dialog === 'credit' && (
        <CreditDialog entry={debit} view={view} close={() => show()} />
      )}
      {active && receive && dialog === 'delivery' && (
        <LinkDeliveryDialog
          key={JSON.stringify([
            view.buyer.context,
            order.order_id,
            order.revision,
            debit.debit_number,
          ])}
          entry={debit}
          view={view}
          close={() => show()}
        />
      )}
    </>
  );
}

function SupplierOutcome({
  order,
  debit,
  unit,
  verified,
  view,
}: {
  order: PurchaseOrder;
  debit: ReceiptEntry;
  unit?: string;
  verified: boolean;
  view?: OrderPanelProps;
}) {
  const breakdown = responseBreakdown(debit);
  const agreed = !!breakdown?.agreements.length || debit.replacement_open_quantity != null;
  const owner = reviewsOf(order, debit)
    .filter((record) => record.review.kind === 'assignment')
    .at(-1)?.review;
  const due = agreed && verified ? replacementDue(order, debit) : null;
  const replacement = debit.replacement_order_id;
  const cancelled = debit.replacement_draft_cancelled;
  const label = cancelled ? 'Cancelled draft #' : view ? 'Open replacement #' : 'Replacement #';
  function related(id: string, label: string) {
    if (!view) return <span>{label}</span>;
    return (
      <button
        type="button"
        className="po-link"
        disabled={view.pending}
        onClick={() => view.open(id)}
      >
        {label}
      </button>
    );
  }
  return (
    <div>
      {debit.responses?.length ? (
        <>
          {debit.responses.map((item) => (
            <div key={item.revision}>
              <strong>
                {item.resolution === 'replacement_agreement'
                  ? 'No-charge replacement'
                  : 'Credit received'}
                {' · '}
                {item.stock_quantity} {unit} · {item.reference}
              </strong>
              <small>
                {item.actor} · {displayDate(item.recorded_at)}
              </small>
            </div>
          ))}
          <small>Payment unconfirmed. Supplier replies add no stock.</small>
        </>
      ) : debit.credit?.reference.trim() ? (
        <strong>
          {agreed ? 'No-charge replacement' : 'Credit received'} · {debit.credit.reference}
        </strong>
      ) : verified && !debit.credit ? (
        <strong>Credit expected · Approver checks the supplier’s response.</strong>
      ) : (
        <strong>Check the debit and supplier response.</strong>
      )}
      {!breakdown && (
        <small className="po-caution">Check the quantities against each supplier response.</small>
      )}
      {breakdown && verified && Big(breakdown.unanswered).gt(0) && (
        <small>
          {breakdown.unanswered} {unit} awaiting reply
          {owner?.kind === 'assignment'
            ? ' · ' + owner.owner + ' · Due ' + displayDate(owner.due_date)
            : view?.record.supports_receipt_reviews
              ? ' · Unassigned'
              : ''}
        </small>
      )}
      {agreed ? (
        due == null ? (
          <small className="po-caution">Check the replacement PO and Receiver.</small>
        ) : (
          <>
            <small>
              {Big(due).gt(0) ? due + ' ' + unit + ' still due' : 'Replacement complete'}
              {' · '}Agreement adds no stock.
            </small>
            {breakdown &&
              breakdown.agreements.length > 1 &&
              breakdown.agreements.map((item) => (
                <small key={item.reference}>
                  {item.reference} · {item.due} {unit} due
                </small>
              ))}
            {!debit.replacement_deliveries?.length && <small>No delivery linked.</small>}
            {Big(due).gt(0) && (
              <small>Receiver links accepted units on a separate zero-price PO.</small>
            )}
          </>
        )
      ) : (
        !debit.responses?.length && (
          <small>
            {debit.credit?.reference.trim() && 'Credit adds no stock. '}Payment unconfirmed.
            {verified &&
              (!replacement || cancelled) &&
              !debit.replacement_deliveries?.length &&
              ' No replacement linked.'}
          </small>
        )
      )}
      {debit.replacement_deliveries?.map((link, index, links) => (
        <div
          key={
            link.allocation_revision ??
            link.order_id + '-' + link.posted_revision + '-' + link.agreement_reference
          }
        >
          {related(link.order_id, 'PO ' + link.po_number + ' · Receiver ' + link.receiver_number)}
          <small>
            {link.stock_quantity} {unit}
            {due != null && ' accepted'} · Slip {link.packing_slip} ·{' '}
            {displayDate(link.received_date)} · Linked by {link.linked_by}
            {link.allocation_revision && ' · Rev ' + link.allocation_revision}
          </small>
          {link.agreement_reference &&
            due != null &&
            index ===
              links.findIndex(
                (item) =>
                  item.order_id === link.order_id && item.posted_revision === link.posted_revision,
              ) && (
              <details>
                <summary>
                  {link.accepted_quantity} {unit} total · {allocationBalance(link)} {unit}{' '}
                  unassigned
                </summary>
                {link.allocations?.map((portion) => (
                  <small key={allocationKey(portion)}>
                    PO {portion.po_number} · Debit {portion.debit_number} · {portion.reference}
                    {' · '}
                    {portion.stock_quantity} {unit}
                    {portion.allocation_revision && ' · Rev ' + portion.allocation_revision}
                  </small>
                ))}
              </details>
            )}
        </div>
      ))}
      {!!debit.replacement_deliveries?.length && (
        <small>Do not receive again. Linking adds no stock.</small>
      )}
      {replacement && !cancelled && (
        <small>Buyer checks the separate order and its receipts before reordering.</small>
      )}
      {debit.prior_replacement_order_ids?.map((id) => (
        <div key={id}>{related(id, 'Cancelled draft #' + id)}</div>
      ))}
      {replacement && related(replacement, label + replacement)}
    </div>
  );
}

type Review = { view: OrderPanelProps } | { history: PurchaseOrder };

function awaitingConfirmation(order: PurchaseOrder) {
  return !!order.pending_operation || order.status === 'sending' || order.status === 'uncertain';
}

export function PurchaseReturns(props: Review) {
  const view = 'view' in props ? props.view : undefined;
  const order = 'history' in props ? props.history : props.view.record.order;
  const uncertain = awaitingConfirmation(order) || !!view?.checkPosting;
  const showHolds = !view || uncertain || !!order.issued_document;
  const lines = receiptReviewLines(order, showHolds);
  if (!lines.length) return null;
  return (
    <>
      {!view ? (
        <strong>
          Historical · Revision {order.revision}
          {uncertain && ' · Unconfirmed result excluded'}
        </strong>
      ) : uncertain ? (
        <strong>
          {lines.some((line) => line.check) ? 'Earlier receipts' : 'Last confirmed balances'} ·
          Check the original posting first.
        </strong>
      ) : order.issued_document ? (
        <strong>Issued balances · Proposed changes excluded</strong>
      ) : null}
      {lines.map(({ id, line, balance, movements, disputes, check }) => (
        <section
          key={id}
          className="po-return"
          aria-label={'Receipt review ' + (line?.part_number ?? 'unknown part')}
        >
          {line && balance && !check && (
            <div className="po-row">
              <strong>
                {line.part_number} · PO {order.po_number} · {balance.open_quantity}{' '}
                {line.stock_unit} {order.status === 'cancelled' ? 'cancelled' : 'due on this line'}
              </strong>
              <span>
                {balance.usable_quantity} {line.stock_unit} usable · {balance.held_quantity}{' '}
                {line.stock_unit} on Hold
              </span>
            </div>
          )}
          {check && (
            <p className="po-caution">
              {line && <strong>{line.part_number} · </strong>}
              Incomplete evidence. Receiving must check the Receiver and packing slip against the
              PO.
            </p>
          )}
          {line &&
            disputes.map(({ entry, count, stated }) => (
              <small className="po-caution" key={entry.receiver_number}>
                Receiver {entry.receiver_number} · Slip {entry.packing_slip} · Count {count}{' '}
                {line.stock_unit} · {slipComparison(count, stated, line.stock_unit)}
              </small>
            ))}
          {showHolds &&
            balance?.holds.map((hold, index) => (
              <small key={hold.receiver_number + '-' + index}>
                {check && 'Check Hold · '}Receiver {hold.receiver_number} · Slip {hold.packing_slip}{' '}
                · {hold.quantity} {line?.stock_unit} on Hold
              </small>
            ))}
          {movements.map(({ entry, verified }, index) => {
            const key = entry.posted_revision ?? entry.debit_number ?? index;
            const pickup = verified ? pickupEvidence(order, entry) : null;
            const source = (
              <small>
                Receiver {entry.receiver_number} · Slip {entry.packing_slip}
                {entry.reason && ' · ' + entry.reason}
              </small>
            );
            if (entry.operation === 'correct_receipt')
              return (
                <div key={key}>
                  <strong>
                    {verified ? 'Count corrected' : 'Check correction'} · {entry.stock_quantity}{' '}
                    {line?.stock_unit}
                  </strong>
                  {verified && ' reopened on this line. No return or debit.'}
                  {source}
                </div>
              );
            return (
              <div key={key} className="po-return-entry">
                <div>
                  <strong>
                    <RotateCcw size={16} /> Debit {entry.debit_number || 'unconfirmed'} ·{' '}
                    {line?.part_number}
                  </strong>
                  {source}
                  {verified ? (
                    <p>
                      Return posted · {entry.stock_quantity} {line?.stock_unit} from Hold. These
                      units stay received on the original PO.
                    </p>
                  ) : (
                    <p>
                      Check return · {entry.stock_quantity} {line?.stock_unit}
                    </p>
                  )}
                  {pickup?.pickups.map((item) => (
                    <small key={item.reference}>
                      Pickup · {item.stock_quantity} {line?.stock_unit} · {item.carrier} ·{' '}
                      {item.reference}
                      {' · '}
                      {displayDate(item.picked_up_on)}
                    </small>
                  ))}
                  {pickup?.remaining !== '0' && (
                    <small className="po-caution">
                      {pickup?.pickups.length
                        ? pickup.remaining + ' ' + line?.stock_unit + ' awaiting pickup proof'
                        : 'Pickup unconfirmed'}{' '}
                      · Shipping checks the carrier receipt.
                    </small>
                  )}
                  {view && line && pickup?.remaining && pickup.remaining !== '0' && (
                    <ReceiptReviewAction
                      entry={entry}
                      unit={line.stock_unit}
                      view={view}
                      kind="pickup"
                    />
                  )}
                </div>
                <SupplierOutcome
                  order={order}
                  debit={entry}
                  unit={line?.stock_unit}
                  verified={verified}
                  view={view}
                />
                {view && entry.debit_number && <DebitActions view={view} debit={entry} />}
              </div>
            );
          })}
        </section>
      ))}
    </>
  );
}
