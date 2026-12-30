import { RecoveryHelp } from './guides/PageHelp';
import { useContext, useState } from 'react';
import { UserAccessContext } from './userAccess';
import { PurchaseScope } from './ActionScopeNote';
import { approvalMessage, sourceReview } from './purchaseClient';
import { sellerProblem } from './purchaseValidation';
import {
  approvalEffect,
  nativeOrderProblem,
  postingCheck,
  unconfirmedMessage,
} from './purchasePosting';
import { Check, CircleAlert, Copy, RefreshCw, Send } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import ExcelExport from './ExcelExport';
import { orderWorkbook } from './purchaseWorkbook';
import { PurchaseAgreement } from './PurchaseAgreement';
import { PurchaseDraft } from './PurchaseDraft';
import { PurchaseReceiving } from './PurchaseReceiving';
import { postingTarget } from './purchaseReceiptReview';
import { PurchasePromise } from './PurchasePromise';
import { PurchaseRouting } from './PurchaseRouting';
import { ImpactDialog, PurchaseImpact, type ImpactAction } from './PurchaseImpact';
import { PurchaseHistory, PurchaseReview, OrderPrint } from './PurchaseEvidence';
import type { OrderPanelProps } from './purchaseBoard';
import {
  approvalProblem,
  money,
  orderLabel,
  repeatPurchase,
  statusLabel,
} from './purchaseProjection';

const actions = {
  return: 'Return for changes',
  cancel: 'Discard proposal',
  revise: 'Start revision',
  request_cancel: 'Request cancellation',
  close_blanket: 'Close agreement',
  reopen_blanket: 'Reopen agreement',
};
type ReasonAction = keyof typeof actions;

// Receiving is far below the order header. Reveal a new recovery notice once,
// without stealing focus or pulling the buyer back while they read the history.
function revealPostingNotice(notice: HTMLElement | null) {
  notice?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function PendingPost(view: OrderPanelProps) {
  const { order, delivery } = view.record;
  if (!order.pending_operation) return null;
  const check = postingCheck(order.pending_operation, delivery, view);
  return (
    <section
      ref={revealPostingNotice}
      className="po-row po-post-check"
      aria-label="Check original posting"
    >
      <div role="status">
        <strong>{check.title} · Waiting for confirmation</strong>
        <p>{check.warning}</p>
        <small>
          {postingTarget(view)} · {check.instruction}
        </small>
        <RecoveryHelp topic="pending-order" />
      </div>
      {check.allowed && (
        <button
          type="button"
          className="settings-button"
          disabled={!check.available || view.pending}
          onClick={() => void view.edit({ action: 'verify' })}
        >
          <RefreshCw size={15} /> Check pc/MRP
        </button>
      )}
    </section>
  );
}

function OrderControls(view: OrderPanelProps) {
  const {
    active,
    record: { order, delivery },
    prepare,
    approve,
    edit,
    pending,
    dirty,
    problem,
    resetProblem,
  } = view;
  const [ask, setAsk] = useState<ReasonAction>();
  const [impact, setImpact] = useState<ImpactAction>();
  const [acting, setActing] = useState(false);
  const [reason, setReason] = useState('');
  const { document: doc, status } = order;
  const limit = useContext(UserAccessContext)?.purchase_limit;
  const review = approve && ['submitted', 'approved', 'closed_blanket'].includes(status);
  const limitProblem = review ? approvalProblem(doc, limit, order.freight_summary?.extra) : null;
  const seller =
    review && doc.change !== 'cancel_po' ? sellerProblem(doc.supplier_id, doc.lines) : null;
  const issue = doc.change ?? 'issue_po';
  const capable = !doc.blanket && delivery.available && delivery.operations.includes(issue);
  const postingProblem = review && capable ? nativeOrderProblem(doc, issue) : null;
  const awaitingSubstitute =
    !!order.approval_route?.assigned_to_me && (!acting || order.approval_route.expired);
  const blocked = limitProblem || seller || postingProblem || awaitingSubstitute;
  const cancelling = issue === 'cancel_po';
  const compare = view.record.supports_planning_review === true;
  const approveLabel =
    issue === 'issue_po'
      ? 'Approve and issue to pc/MRP'
      : cancelling
        ? 'Approve cancellation in pc/MRP'
        : 'Approve and amend in pc/MRP';
  const issueLabel = cancelling
    ? 'Cancel in pc/MRP'
    : issue === 'amend_po'
      ? 'Amend in pc/MRP'
      : 'Issue to pc/MRP';
  function decide(action: ImpactAction['action'], label: string) {
    if (compare && (action === 'request_cancel' || order.issued_document)) {
      resetProblem();
      setImpact({ action, label });
    } else if (action === 'request_cancel') confirm(action);
    else void edit({ action });
  }
  function confirm(action: ReasonAction) {
    setReason('');
    setAsk(action);
    resetProblem();
  }
  function dismiss() {
    if (!pending) {
      setAsk(undefined);
      setImpact(undefined);
      resetProblem();
    }
  }
  return (
    <>
      {order.issued_document && ['draft', 'submitted', 'approved'].includes(status) && compare && (
        <div className="po-actions">
          {dirty && <small>Save edits to compare the amended balance.</small>}
          <PurchaseImpact view={view} kind="change" />
        </div>
      )}
      {active &&
        impact &&
        compare &&
        (impact.action === 'request_cancel' ? prepare : approve && !blocked) && (
          <ImpactDialog
            view={view}
            kind={impact.action === 'request_cancel' ? 'cancel' : 'change'}
            decision={impact}
            close={dismiss}
          />
        )}
      {seller && (
        <p className="po-callout" role="status">
          {seller}
        </p>
      )}
      {postingProblem && (
        <p className="po-callout" role="alert">
          {postingProblem.message} Return the order for changes or revise it before issue.
          {postingProblem.field === 'purchase_quantity' && <RecoveryHelp topic="po-quantity" />}
          {postingProblem.field === 'price' && <RecoveryHelp topic="po-price" />}
        </p>
      )}
      {limitProblem && limit && (
        <p className="po-callout" role="status">
          <CircleAlert size={16} />
          <span>
            <strong>Your limit is {money(limit.amount, limit.currency)}.</strong>{' '}
            {approvalMessage(limitProblem)}
          </span>
        </p>
      )}
      <PurchaseRouting view={view} checked={acting} setChecked={setActing} />
      {(status === 'submitted' || status === 'approved') && <PurchaseScope view={view} />}
      {status === 'submitted' && (
        <div className="po-row po-control">
          <div className="po-control-note">
            <strong>
              {approve
                ? doc.blanket
                  ? 'Approve limits only · no stock on order'
                  : capable
                    ? postingTarget(view)
                    : 'Approval only · pc/MRP unavailable'
                : 'Waiting for an approver'}
            </strong>
            {!doc.blanket && !capable && <small>{approvalEffect(issue)}</small>}
          </div>
          <div className="po-actions">
            {prepare && (
              <button
                type="button"
                className="settings-button"
                disabled={pending}
                onClick={() => void edit({ action: 'revise' })}
              >
                {order.po_number && cancelling ? 'Withdraw cancellation' : 'Recall'}
              </button>
            )}
            {approve && (
              <>
                <button
                  type="button"
                  className="settings-button"
                  disabled={pending || awaitingSubstitute}
                  onClick={() => confirm('return')}
                >
                  {actions.return}
                </button>
                {capable ? (
                  <button
                    type="button"
                    className="workspace-primary"
                    disabled={pending || !!blocked}
                    onClick={() => decide('approve_issue', approveLabel)}
                  >
                    <Send size={15} />
                    {approveLabel}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="workspace-primary"
                    disabled={pending || !!blocked}
                    onClick={() => decide('approve', 'Approve')}
                  >
                    <Check size={15} />
                    {doc.blanket ? 'Approve agreement' : 'Approve'}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {status === 'approved' && (
        <div className="po-row po-control">
          <div className="po-control-note">
            <strong>Approved · release required</strong>
            <small>
              {approvalEffect(issue)}{' '}
              {capable
                ? postingTarget(view) + (approve ? '.' : ' · Ask an approver to release it.')
                : 'This connection cannot send it to pc/MRP.'}
            </small>
          </div>
          <div className="po-actions">
            {prepare && (
              <button
                type="button"
                className="settings-button"
                disabled={pending}
                onClick={() => void edit({ action: 'revise' })}
              >
                {cancelling ? 'Withdraw cancellation' : 'Revise'}
              </button>
            )}
            {approve && (
              <button
                type="button"
                className="workspace-primary"
                disabled={!capable || pending || !!blocked}
                onClick={() => decide('issue', issueLabel)}
              >
                {issueLabel}
              </button>
            )}
          </div>
        </div>
      )}
      {approve && ['blanket', 'closed_blanket'].includes(status) && (
        <div className="po-actions">
          <button
            type="button"
            className="po-link"
            disabled={pending || !!blocked}
            onClick={() => confirm(status === 'blanket' ? 'close_blanket' : 'reopen_blanket')}
          >
            {status === 'blanket' ? actions.close_blanket : actions.reopen_blanket}
          </button>
        </div>
      )}
      {prepare && status === 'draft' && (
        <div className="po-actions">
          <button
            type="button"
            className="po-link"
            disabled={pending || dirty}
            onClick={() => confirm('cancel')}
          >
            {order.po_number ? 'Withdraw amendment' : 'Cancel draft'}
          </button>
        </div>
      )}
      {prepare &&
        order.po_number &&
        ['open', 'partial', 'received', 'cancelled'].includes(status) && (
          <div className="po-actions">
            {['open', 'partial'].includes(status) &&
              !order.balances.some((b) => b.holds.length > 0) && (
                <>
                  <button
                    type="button"
                    className="settings-button"
                    disabled={pending}
                    onClick={() => confirm('revise')}
                  >
                    Revise order
                  </button>
                  <button
                    type="button"
                    className="settings-button"
                    disabled={pending}
                    onClick={() => decide('request_cancel', actions.request_cancel)}
                  >
                    {actions.request_cancel}
                  </button>
                </>
              )}
            {!doc.release_of && (
              <button
                type="button"
                className="settings-button"
                disabled={pending}
                onClick={() => void edit({ draft: repeatPurchase(order) })}
              >
                <Copy size={15} /> Repeat as draft
              </button>
            )}
          </div>
        )}
      {ask && (['return', 'close_blanket', 'reopen_blanket'].includes(ask) ? approve : prepare) && (
        <LookupDialog
          title={actions[ask]}
          active={active}
          closeLabel="Close action"
          onClose={dismiss}
        >
          <form
            className="po-modal"
            onSubmit={(e) => {
              e.preventDefault();
              if (reason.trim())
                void edit({ action: ask, reason: reason.trim() }).then((done) => {
                  if (done) dismiss();
                });
            }}
          >
            <p>
              {orderLabel(order)} · {doc.supplier_name}
            </p>
            {ask === 'request_cancel' && <p>Cancellation of the open balance needs approval.</p>}
            <label>
              Reason
              <input
                required
                value={reason}
                maxLength={256}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {problem && <p role="alert">{problem}</p>}
            <div className="po-actions">
              <button
                className="workspace-primary"
                disabled={!reason.trim() || pending || (ask === 'reopen_blanket' && !!blocked)}
                type="submit"
              >
                {actions[ask]}
              </button>
            </div>
          </form>
        </LookupDialog>
      )}
    </>
  );
}

export function PurchasePanel(view: OrderPanelProps) {
  const [historyRevision, showRevision] = useState(view.initialHistoryRevision);
  const { order } = view.record;
  const { document: doc, history } = order;
  const latest = history[0];
  const issue = latest?.action;
  const returned = doc.replacement_for;
  const receipt = view.postToCheck?.receipt;
  const notice = approvalMessage(issue)
    ? 'No change reached pc/MRP. The approver’s limit did not cover this commitment.'
    : issue === 'approval_route_changed' || issue === 'approval_route_expired'
      ? 'The substitute period or approval authority changed before issue. Nothing was sent. This proposal still needs approval.'
      : issue === 'planning_changed'
        ? 'Planning changed before posting. Nothing was sent. Review the current demand impact.'
        : issue === 'source_unverified'
          ? 'Your approval was saved. ' + sourceReview
          : issue === 'supplier_unavailable'
            ? 'The current pc/MRP snapshot did not confirm this supplier and stock unit on every line. Nothing was sent. Check the vendor links and refresh.'
            : issue === 'conflict'
              ? 'pc/MRP declined the change. ' +
                (latest.reason || 'Check the current record before trying again.')
              : issue === 'unavailable'
                ? 'pc/MRP was unavailable. No update was made.'
                : issue === 'return'
                  ? 'Returned for changes · ' + latest.reason
                  : null;
  return (
    <article className="po-panel" aria-busy={view.pending}>
      <div className="po-row">
        <div>
          <div className="po-inline">
            <h2>
              {doc.blanket && doc.related_document
                ? 'Agreement ' + doc.related_document
                : orderLabel(order)}
            </h2>
            <small className={'po-stage po-stage-' + order.status}>
              {statusLabel[order.status]}
            </small>
          </div>
          <p>
            <strong>{doc.supplier_name}</strong> · {doc.supplier_id}
          </p>
        </div>
        <div className="po-actions">
          {doc.copy_of && (
            <button type="button" className="po-link" onClick={() => view.open(doc.copy_of!)}>
              {doc.release_of
                ? 'Agreement ' + doc.related_document
                : returned
                  ? 'Source PO ' + returned.po_number
                  : 'Source order #' + doc.copy_of}
            </button>
          )}
          <ExcelExport
            source={order}
            workbook={() => orderWorkbook(order)}
            title="Export saved order and history to Excel"
            disabled={!view.active || view.dirty || view.pending}
          />
          {!view.checkPosting && (
            <OrderPrint active={view.active && !historyRevision} order={order} />
          )}
        </div>
      </div>
      {(view.checkPosting || order.pending_operation || order.status === 'draft') && (
        <PurchaseScope view={view} />
      )}
      {!view.checkPosting && <PendingPost {...view} />}
      {returned && (
        <div className="po-callout">
          Replacement for {returned.stock_quantity} {returned.stock_unit} of {returned.part_number}
          {' · '}Receiver {returned.receiver_number} · Debit {returned.debit_number}
          <small>
            Separate from PO {returned.po_number} and its credit.{' '}
            {order.po_number
              ? 'Use this order’s own receipts.'
              : 'Buyer checks the pack quantity. A draft adds no incoming stock.'}
          </small>
        </div>
      )}
      {notice && !view.checkPosting && (
        <p className="po-callout" role="status">
          <CircleAlert size={16} />
          {notice}
        </p>
      )}
      {view.problem && !view.checkPosting && (
        <p className="po-alert" role="alert">
          {view.problem}
        </p>
      )}
      {view.checkPosting && (
        <div ref={revealPostingNotice} className="po-row po-control">
          <div>
            <p role="alert">
              {view.problem || unconfirmedMessage(order, view.postToCheck?.action ?? '')}
            </p>
            <RecoveryHelp topic="lost-order" />
            {receipt && (
              <small>
                {doc.lines.find((line) => line.line_id === receipt.line_id)?.part_number} · Packing
                slip {receipt.packing_slip} · Qty {receipt.stock_quantity} ·{' '}
                {receipt.area ?? 'Stores'} · {receipt.received_date}
                {receipt.receiver_number && ' · Receiver ' + receipt.receiver_number}
                {view.postToCheck?.extra_freight && (
                  <>
                    {' '}
                    · Reviewed freight{' '}
                    {money(view.postToCheck.extra_freight.reviewed_shipment_total, doc.currency)}
                  </>
                )}
                {view.postToCheck?.reason && ' · ' + view.postToCheck.reason}
              </small>
            )}
          </div>
          <button
            type="button"
            className="settings-button"
            disabled={view.pending}
            onClick={view.checkPosting}
          >
            Check order
          </button>
        </div>
      )}
      {!view.checkPosting && order.status === 'approved' && <OrderControls {...view} />}
      {!view.checkPosting && <PurchaseAgreement {...view} />}
      {!view.checkPosting && <PurchasePromise {...view} />}
      <PurchaseReview {...view} />
      {view.prepare && order.status === 'draft' && <PurchaseDraft {...view} />}
      {!view.checkPosting && order.status !== 'approved' && <OrderControls {...view} />}
      <PurchaseReceiving {...view} />
      <PurchaseHistory {...view} revision={historyRevision} showRevision={showRevision} />
    </article>
  );
}
