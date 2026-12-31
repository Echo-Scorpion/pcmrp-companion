import { RecoveryHelp } from './guides/PageHelp';
import { useContext, useId, useState } from 'react';
import { UserAccessContext } from './userAccess';
import { PurchaseScope } from './ActionScopeNote';
import Big from 'big.js';
import { ClipboardCheck, PackageOpen } from 'lucide-react';
import type { PurchaseOrderLine, HeldReceipt } from './generated/types.gen';
import type { OrderPanelProps } from './purchaseBoard';
import { displayDate, money, postedEventLabel, today } from './purchaseProjection';
import { evaluateCharge } from './purchaseFreight';
import { ShipmentFreight } from './ShipmentFreight';
import { FreightInvoices } from './FreightInvoices';
import { quoteDecimal } from './supplierQuoteSeed';
import { nativeOrderProblem, packingSlipProblem, reasonProblem } from './purchasePosting';
import { correctionReason, initialReceiptQuantity, receiptProblem } from './purchaseValidation';
import { LookupDialog } from './LookupDialog';
import ReceiverDocuments from './ReceiverDocuments';
import { ReceiptReviewAction, ReceiptReviewLog } from './ReceiptReviewActions';
import { lotAvailable } from './receiptReviews';
import { inspectionTransfer, slipComparison } from './receiverEvidence';
import { PurchaseReturns } from './PurchaseReturns';
import {
  approvedLots,
  canReceiveMore,
  inspectionAllowed,
  inspectionSupported,
  postingTarget,
  receiptActions,
  receiptAvailability,
  supports,
} from './purchaseReceiptReview';

type Inspect = 'accept_receipt' | 'reject_receipt' | 'correct_receipt';
type ReceiptAction = 'receive_po' | Inspect;
const verbs: Record<ReceiptAction, string> = {
  receive_po: 'Receive',
  accept_receipt: 'Release',
  reject_receipt: 'Return to vendor',
  correct_receipt: 'Correct',
};
const instructions: Record<Inspect, string> = {
  accept_receipt: 'Release only accepted pieces to Stores. This adds no second receipt.',
  reject_receipt:
    'Post only when the pieces leave. Verify pickup separately with Shipping. A debit keeps the original quantity received. No credit or payment is recorded.',
  correct_receipt:
    'Subtract only pieces that never arrived. This reopens the count on the original PO without a return or debit. pc/MRP checks the latest unposted receipt and later stock or cost changes.',
};
type Movement = {
  line: PurchaseOrderLine;
  action: ReceiptAction;
  maximum: string;
  from?: HeldReceipt;
};

function ReceiveDialog({
  view,
  movement,
  close,
}: {
  view: OrderPanelProps;
  movement: Movement;
  close: () => void;
}) {
  const { active, record, pending, edit, problem, checkPosting } = view;
  const locked = pending || !!checkPosting;
  const { line, from, action } = movement;
  const quantityHint = useId();
  const lots = approvedLots(from, action);
  const [inspection, setInspection] = useState(lots.length === 1 ? lots[0].revision : '');
  const lot = lots.find((item) => item.revision === inspection);
  const needsDecision = !!from?.inspection_required && action !== 'correct_receipt';
  const maximum = needsDecision ? (lot?.maximum ?? '0') : movement.maximum;
  const [slip, setSlip] = useState(from?.packing_slip ?? '');
  const [stated, setStated] = useState('');
  const slipQuantity = quoteDecimal(stated);
  const acceptsSlipCount = !from && record.supports_receipt_reviews === true;
  const invalidSlipCount = !!stated.trim() && (!acceptsSlipCount || !slipQuantity);
  const correcting = action === 'correct_receipt';
  const [quantity, setQuantity] = useState(() =>
    needsDecision && !lot ? '' : initialReceiptQuantity(action, maximum),
  );
  const [date, setDate] = useState(today);
  const [hold, setHold] = useState(false);
  const [reason, setReason] = useState('');
  const [reviewedRevision, setReviewedRevision] = useState('');
  const [fee, setFee] = useState<string | null>(null);
  const [approvedFee, setApprovedFee] = useState('');
  const limit = useContext(UserAccessContext)?.purchase_limit;
  const { order } = record;
  const charge = action === 'receive_po' ? evaluateCharge(order, slip, fee, limit) : {};
  const input = quoteDecimal(quantity, true);
  const slipProblem = packingSlipProblem(slip);
  const postingProblem = nativeOrderProblem(record.order.document, action);
  const reasonIssue = reasonProblem(reason);
  const quantityProblem = receiptProblem(action, quantity, maximum, line);
  const valid =
    !quantityProblem &&
    (!correcting || !from?.correction_block) &&
    (!needsDecision || (!!lot && record.supports_receipt_reviews === true));
  const balance = order.balances.find((item) => item.line_id === line.line_id);
  const needsReason = fee != null || action === 'reject_receipt' || action === 'correct_receipt';
  const optionalHold = inspectionSupported(record.delivery);
  // A declined receipt keeps its original destination while capabilities can change.
  const unavailableHold = action === 'receive_po' && hold && !optionalHold;
  const ok =
    !locked &&
    view.receive &&
    supports(record.delivery, action) &&
    !unavailableHold &&
    (!view.receiptReview || reviewedRevision === record.order.revision) &&
    !!slip.trim() &&
    !slipProblem &&
    !invalidSlipCount &&
    !charge.problem &&
    (fee == null ||
      (view.approve && charge.extra && charge.total && approvedFee === order.revision)) &&
    !postingProblem &&
    !reasonIssue &&
    date &&
    date <= today() &&
    (!from || date >= from.received_date) &&
    valid &&
    (!needsReason || reason.trim());
  const area =
    action === 'receive_po'
      ? hold
        ? 'Hold'
        : 'Stores'
      : action === 'accept_receipt'
        ? 'Stores'
        : action === 'reject_receipt'
          ? 'Return'
          : 'Hold';
  const submit = async () => {
    if (!ok || !input) return;
    if (
      await edit({
        action,
        reason: reason.trim(),
        ...(acceptsSlipCount && slipQuantity && { slip_quantity: slipQuantity }),
        ...(lot && { inspection_revision: lot.revision }),
        ...(charge.extra &&
          charge.total && {
            extra_freight: { amount: charge.extra, reviewed_shipment_total: charge.total },
          }),
        receipt: {
          line_id: line.line_id,
          stock_quantity: input,
          packing_slip: slip.trim(),
          area,
          received_date: date,
          receiver_number: from?.receiver_number,
        },
      })
    )
      close();
  };
  return (
    <LookupDialog
      active={active}
      title={verbs[action] + ' ' + line.part_number}
      closeLabel="Close receiving"
      onClose={close}
    >
      <form
        className="po-modal po-receive-form"
        onChangeCapture={() => {
          if (approvedFee) setApprovedFee('');
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="po-entry-fields">
          <div>
            <strong>
              PO {record.order.po_number} · {record.order.document.supplier_name}
            </strong>
            <p>{line.description}</p>
          </div>
          <PurchaseScope view={view} receipt={action} />
          {action !== 'receive_po' && <p>{instructions[action]}</p>}
          {postingProblem && (
            <p className="po-caution" role="alert">
              {postingProblem.message}
            </p>
          )}
          {from && (
            <p>
              Receiver {from.receiver_number} · Packing slip {from.packing_slip}
            </p>
          )}
          {needsDecision && (
            <label>
              Approved lot
              <select
                required
                disabled={locked}
                value={inspection}
                onChange={(e) => {
                  setInspection(e.target.value);
                  setQuantity(lots.find((item) => item.revision === e.target.value)?.maximum ?? '');
                  setReviewedRevision('');
                }}
              >
                <option value="">Choose a lot</option>
                {lots.map((item) => (
                  <option key={item.revision} value={item.revision}>
                    {item.lot} · Rev {item.revision} · {item.maximum} {line.stock_unit}
                  </option>
                ))}
              </select>
            </label>
          )}
          {from?.inspection_required && correcting && (
            <p className="po-caution">Reinspect the remaining lots after a count correction.</p>
          )}
          <div className="po-pair">
            {!from && (
              <label>
                Packing slip
                <input
                  required
                  disabled={locked}
                  value={slip}
                  aria-invalid={!!slipProblem}
                  aria-describedby={slipProblem ? 'po-slip-problem' : undefined}
                  onChange={(e) => setSlip(e.target.value)}
                />
              </label>
            )}
            <label>
              {from ? 'Inspection date' : 'Received date'}
              <input
                type="date"
                disabled={locked}
                value={date}
                required
                max={today()}
                min={from?.received_date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <label>
              {correcting
                ? 'Quantity to subtract'
                : from
                  ? 'Quantity from inspection'
                  : 'Quantity received'}
              <input
                inputMode="decimal"
                disabled={locked}
                maxLength={19}
                value={quantity}
                required
                aria-invalid={!valid && !!quantity}
                aria-describedby={
                  quantityProblem ? quantityHint + ' ' + quantityHint + '-error' : quantityHint
                }
                onChange={(e) => setQuantity(e.target.value)}
              />
            </label>
            {(acceptsSlipCount || stated) && (
              <label>
                Slip quantity ({line.stock_unit}, optional)
                <input
                  inputMode="decimal"
                  maxLength={19}
                  disabled={locked}
                  value={stated}
                  aria-invalid={invalidSlipCount}
                  onChange={(e) => setStated(e.target.value)}
                />
              </label>
            )}
            <div className="po-quantity-note" id={quantityHint}>
              <strong>
                {maximum} {line.stock_unit}
              </strong>
              <small>
                {needsDecision
                  ? 'Approved for this lot'
                  : from
                    ? 'In inspection'
                    : 'Remaining to receive'}
              </small>
              {(line.purchase_unit !== line.stock_unit || !Big(line.units_per_purchase).eq(1)) && (
                <small>
                  Count in {line.stock_unit} · {line.units_per_purchase} {line.stock_unit} per{' '}
                  {line.purchase_unit}
                </small>
              )}
            </div>
          </div>
          {slipProblem && (
            <p className="po-caution" id="po-slip-problem" role="alert">
              {slipProblem}
            </p>
          )}
          {quantityProblem && (
            <p className="po-caution" id={quantityHint + '-error'}>
              {quantityProblem}
            </p>
          )}
          {invalidSlipCount && (
            <p role="alert" className="po-caution">
              {acceptsSlipCount
                ? 'Enter the supplier count in ' +
                  line.stock_unit +
                  ' or leave it blank if unknown.'
                : 'This service cannot retain the supplier count. Clear it or cancel and refresh.'}
            </p>
          )}
          {!from && valid && input && !invalidSlipCount && !unavailableHold && !checkPosting && (
            <p
              className={
                slipQuantity && !Big(input).eq(slipQuantity) ? 'po-caution' : 'po-destination'
              }
              role="status"
            >
              <strong>Preview only</strong> · {input} {line.stock_unit} to {area} ·{' '}
              {slipQuantity && slipComparison(input, slipQuantity, line.stock_unit) + ' · '}
              {Big(maximum).minus(input).toFixed()} {line.stock_unit} left on the PO after receipt.
              {slipQuantity && ' Only the physical count changes the balance.'}
            </p>
          )}
          {from && valid && input && balance && !checkPosting && (
            <p className="po-destination" role="status">
              <strong>Preview only</strong> ·{' '}
              {Big(balance.usable_quantity)
                .plus(action === 'accept_receipt' ? input : 0)
                .toFixed()}{' '}
              {line.stock_unit} usable · {Big(balance.held_quantity).minus(input).toFixed()}{' '}
              {line.stock_unit} on Hold ·{' '}
              {Big(balance.open_quantity)
                .plus(correcting ? input : 0)
                .toFixed()}{' '}
              {line.stock_unit} due on PO {order.po_number}
            </p>
          )}
          {!from && (
            <label className="po-check">
              <input
                type="checkbox"
                checked={hold}
                disabled={locked || (!optionalHold && !hold)}
                aria-invalid={unavailableHold}
                aria-describedby={unavailableHold ? 'po-hold-unavailable' : undefined}
                onChange={(e) => {
                  setHold(e.target.checked);
                  setReviewedRevision('');
                }}
              />{' '}
              Hold for inspection
            </label>
          )}
          {unavailableHold && (
            <p id="po-hold-unavailable" role="alert">
              Hold is no longer available. Clear Hold only for accepted stock going to Stores.
              Otherwise cancel and check with Receiving.
            </p>
          )}
          {!from && !hold && !optionalHold && (
            <small>
              Inspection requires release and return here. Keep held pieces out of Stores and check
              with Receiving.
            </small>
          )}
          {action === 'receive_po' && (
            <ShipmentFreight
              order={order}
              charge={charge}
              canApprove={view.approve}
              locked={locked}
              fee={fee}
              change={(next) => {
                setFee(next);
                setApprovedFee('');
                if (next == null) setReason('');
              }}
            />
          )}
          {needsReason && (
            <label>
              Reason
              <input
                required
                maxLength={256}
                disabled={locked}
                value={reason}
                aria-invalid={!!reasonIssue}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
          {fee != null && charge.extra && charge.total && (
            <label className="po-check">
              <input
                type="checkbox"
                required
                disabled={locked || !view.approve}
                checked={approvedFee === order.revision}
                onChange={(e) => setApprovedFee(e.target.checked ? order.revision : '')}
              />
              I approve {money(charge.extra, order.document.currency)} extra freight for this
              delivery.
            </label>
          )}
          {reasonIssue && (
            <p className="po-caution" role="alert">
              {reasonIssue}
            </p>
          )}
          {problem && <p role="alert">{problem}</p>}
          {checkPosting && <RecoveryHelp topic="lost-order" />}
          {view.receiptReview && !checkPosting && (
            <label className="po-check">
              <input
                type="checkbox"
                disabled={pending}
                checked={reviewedRevision === record.order.revision}
                onChange={(e) => setReviewedRevision(e.target.checked ? record.order.revision : '')}
              />
              I reviewed the receipt details before trying again.
            </label>
          )}
        </div>
        <div className="po-actions">
          <p className="po-destination">
            {postingTarget(view)} ·{' '}
            {area === 'Stores'
              ? 'Usable stock · Stores'
              : area === 'Return'
                ? 'Return entry · Supplier debit'
                : from
                  ? 'Hold · Count correction'
                  : 'Inspection hold'}
          </p>
          <button type="button" className="settings-button" disabled={pending} onClick={close}>
            Cancel
          </button>
          {checkPosting ? (
            <button
              type="button"
              className="workspace-primary"
              disabled={pending}
              onClick={checkPosting}
            >
              Check order
            </button>
          ) : (
            <button type="submit" className="workspace-primary" disabled={!ok}>
              {from
                ? action === 'accept_receipt'
                  ? 'Release to stock'
                  : action === 'reject_receipt'
                    ? 'Return to vendor'
                    : 'Correct receipt'
                : hold
                  ? 'Receive into inspection'
                  : 'Receive into stock'}
            </button>
          )}
        </div>
      </form>
    </LookupDialog>
  );
}

function ReceivingGuide({
  actions,
  hold,
}: {
  actions: ReturnType<typeof receiptActions>;
  hold: boolean;
}) {
  return (
    <details className="po-details po-receiving-guide">
      <summary>Which receiving action should I use?</summary>
      <dl>
        <dt>Just arrived</dt>
        <dd>
          {actions.includes('receive') ? (
            <>
              Receive the physical count in stock units.{' '}
              {hold
                ? 'Choose Hold for pieces awaiting inspection.'
                : 'Keep pieces awaiting inspection out of Stores. Ask Receiving where to hold them.'}
            </>
          ) : (
            'Ask Receiving to check the PO and packing slip before adding any stock.'
          )}
        </dd>
        <dt>Passed inspection</dt>
        <dd>
          {actions.includes('release')
            ? 'Release the approved pieces to Stores. They were already received.'
            : 'Ask Receiving to check the approved lot. Do not receive these pieces twice.'}
        </dd>
        <dt>Rejected</dt>
        <dd>
          {actions.includes('return')
            ? 'Use Return to vendor at handoff. The original PO stays closed for those pieces. Check pickup with Shipping.'
            : 'Keep these pieces out of Stores. Ask Receiving to arrange the handoff with Shipping.'}
        </dd>
        <dt>Count was wrong</dt>
        <dd>
          {actions.includes('correct')
            ? 'Correct only pieces that never arrived. This reopens the quantity.'
            : 'Ask Receiving to check the slip if the recorded count includes pieces that never arrived.'}
        </dd>
        <dt>Missing reply</dt>
        <dd>
          Use Check order if available. Match the Receiver to the slip before doing anything else.
          Do not post again.
        </dd>
      </dl>
    </details>
  );
}

export function PurchaseReceiving(view: OrderPanelProps) {
  const { record, active, receive, pending, resetProblem } = view;
  const { order, delivery } = record;
  const [movement, setMovement] = useState<Movement>();
  const canReceive = receive && ['open', 'partial'].includes(order.status);
  const posted =
    !!order.po_number && ['open', 'partial', 'received', 'cancelled'].includes(order.status);
  function close() {
    if (!pending) {
      setMovement(undefined);
      resetProblem();
    }
  }
  if (!posted)
    return order.po_number ? (
      <>
        <PurchaseReturns view={view} />
        <ReceiptReviewLog order={order} />
      </>
    ) : null;
  const actions = receiptActions(view);
  return (
    <>
      <section className="po-section" aria-label="Receiving" inert={!!view.checkPosting}>
        <div className="po-row">
          <h3>
            <PackageOpen size={17} /> Receiving
          </h3>
          <small>
            {postingTarget(view)} · {receiptAvailability(view, actions)}
          </small>
        </div>
        <ReceivingGuide
          actions={canReceive && !pending ? actions : []}
          hold={inspectionSupported(delivery)}
        />
        <div className="po-wrap">
          <table className="po-grid" aria-label="Receipt balances">
            <thead>
              <tr>
                <th>Part</th>
                <th>Ordered</th>
                <th>Usable</th>
                <th>Inspection</th>
                <th>Return posted</th>
                <th>{order.status === 'cancelled' ? 'Cancelled' : 'Remaining'}</th>
                {canReceive && <th>Receive</th>}
              </tr>
            </thead>
            <tbody>
              {order.document.lines.map((line) => {
                const balance = order.balances.find((item) => item.line_id === line.line_id);
                if (!balance)
                  return (
                    <tr key={line.line_id}>
                      <th scope="row">
                        {line.part_number}
                        <small>{line.description}</small>
                      </th>
                      <td colSpan={canReceive ? 6 : 5} className="po-caution">
                        Balance missing. Refresh and check the Receiver.
                      </td>
                    </tr>
                  );
                const positive = canReceiveMore(balance);
                return (
                  <tr key={line.line_id}>
                    <th scope="row">
                      {line.part_number}
                      <small>{line.description}</small>
                      {(line.purchase_unit !== line.stock_unit ||
                        !Big(line.units_per_purchase).eq(1)) && (
                        <small>
                          {line.units_per_purchase} {line.stock_unit} per {line.purchase_unit}
                        </small>
                      )}
                    </th>
                    <td>
                      {line.stock_quantity} {line.stock_unit}
                    </td>
                    <td>
                      {balance.usable_quantity} {line.stock_unit}
                    </td>
                    <td>
                      {balance.held_quantity} {line.stock_unit}
                    </td>
                    <td>
                      {balance.rejected_quantity} {line.stock_unit}
                    </td>
                    <td>
                      <strong>
                        {balance.open_quantity} {line.stock_unit}
                      </strong>
                    </td>
                    {canReceive && (
                      <td>
                        {positive && (
                          <button
                            className="settings-button"
                            type="button"
                            aria-label={'Receive ' + line.part_number}
                            disabled={pending || !supports(delivery, 'receive_po')}
                            onClick={() => {
                              resetProblem();
                              setMovement({
                                action: 'receive_po',
                                line,
                                maximum: balance.open_quantity,
                              });
                            }}
                          >
                            Receive
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {order.balances.some((balance) => balance.holds.length > 0) && (
          <small>
            Hold is unavailable for production. Keep rejected pieces on Hold until handoff.
          </small>
        )}
        {order.balances.map((balance) => {
          const line = order.document.lines.find((item) => item.line_id === balance.line_id);
          if (!line) return null;
          return balance.holds.map((from) => {
            const arrival = order.receipts.find(
              (item) =>
                item.operation === 'receive_po' &&
                item.receiver_number === from.receiver_number &&
                item.line_id === balance.line_id,
            );
            return (
              <div
                className="po-row po-inspect"
                key={balance.line_id + from.receiver_number}
                role="group"
                aria-label={'Receiver ' + from.receiver_number + ' · Slip ' + from.packing_slip}
              >
                <div>
                  <strong>
                    <ClipboardCheck size={16} /> {line.part_number} · {from.quantity}{' '}
                    {line.stock_unit} on hold
                  </strong>
                  <small>
                    Receiver {from.receiver_number} · Slip {from.packing_slip} ·{' '}
                    {displayDate(from.received_date)}
                  </small>
                  {canReceive && from.correction_block && (
                    <small className="po-caution">{correctionReason(from.correction_block)}</small>
                  )}
                  {from.lots?.map((lot) => (
                    <small key={lot.revision}>
                      {lot.lot} · Release {lot.release_quantity} · Return {lot.return_quantity} ·{' '}
                      Undecided {lot.undecided_quantity} {line.stock_unit}
                    </small>
                  ))}
                  {from.inspection_required && Big(lotAvailable(from, '')).gt(0) && (
                    <small className="po-caution">
                      {lotAvailable(from, '')} {line.stock_unit} awaiting an inspection decision.
                    </small>
                  )}
                </div>
                {canReceive && (
                  <div className="po-actions">
                    {arrival && (
                      <ReceiptReviewAction
                        view={view}
                        kind="inspection"
                        entry={arrival}
                        unit={line.stock_unit}
                        hold={from}
                      />
                    )}
                    {(['accept_receipt', 'reject_receipt', 'correct_receipt'] as const).map(
                      (action) => (
                        <button
                          type="button"
                          className="settings-button"
                          key={action}
                          disabled={pending || !inspectionAllowed(record, from, action)}
                          aria-label={
                            verbs[action] +
                            ' ' +
                            line.part_number +
                            ' from receiver ' +
                            from.receiver_number
                          }
                          onClick={() => {
                            resetProblem();
                            setMovement({ line, action, maximum: from.quantity, from });
                          }}
                        >
                          {verbs[action]}
                        </button>
                      ),
                    )}
                  </div>
                )}
              </div>
            );
          });
        })}
        <PurchaseReturns view={view} />
        <ReceiptReviewLog order={order} />
        {order.freight_summary && !!order.receipts.length && <FreightInvoices {...view} />}
        {!!order.receipts.length && (
          <details className="po-details">
            <summary>Receipt history · {order.receipts.length}</summary>
            {[...order.receipts].reverse().map((entry, index) => {
              const line = order.document.lines.find((item) => item.line_id === entry.line_id);
              const transfer = inspectionTransfer(entry);
              return (
                <div className="po-row" key={index}>
                  <div>
                    <strong>
                      {postedEventLabel(entry.operation)} · {line?.part_number} ·{' '}
                      {entry.stock_quantity} {line?.stock_unit}
                    </strong>
                    <small>
                      Receiver {entry.receiver_number} · Slip {entry.packing_slip} · {entry.area}
                      {entry.slip_quantity != null &&
                        ' · ' +
                          slipComparison(
                            entry.stock_quantity,
                            entry.slip_quantity,
                            line?.stock_unit ?? '',
                          )}
                      {transfer && ' · ' + transfer.label}
                      {entry.freight_charged != null &&
                        ' · Freight ' + money(entry.freight_charged, order.document.currency)}
                      {entry.reason ? ' · ' + entry.reason : ''}
                    </small>
                  </div>
                  <small>
                    {entry.actor} · {displayDate(entry.received_date)}
                  </small>
                </div>
              );
            })}
          </details>
        )}
        {!!order.receipts.length && (
          <ReceiverDocuments
            key={order.order_id}
            active={active}
            order={order}
            pending={pending || !!view.checkPosting}
            buyer={view.buyer}
            view={view}
          />
        )}
      </section>
      {canReceive && movement && <ReceiveDialog movement={movement} view={view} close={close} />}
    </>
  );
}
