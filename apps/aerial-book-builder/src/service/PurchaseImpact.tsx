import { useContext, useEffect, useState } from 'react';
import type { PurchaseOrder, PurchasePlanningReview } from './generated/types.gen';
import { LookupDialog } from './LookupDialog';
import { problemText, type OrderPanelProps } from './purchaseBoard';
import { approvalMessage, purchasePlanning } from './purchaseClient';
import { reopenedLines } from './purchaseImpactRules';
import { approvalProblem, displayDate } from './purchaseProjection';
import { promiseTiming } from './purchasePromises';
import { UserAccessContext } from './userAccess';
import './purchaseImpact.css';

type ImpactKind = PurchasePlanningReview['kind'];
export type ImpactAction = {
  action: 'approve' | 'approve_issue' | 'issue' | 'request_cancel';
  label: string;
};

function Capacity({ line, day }: { line: PurchasePlanningReview['lines'][number]; day: string }) {
  const forecast = line.forecast!;
  const unit = line.stock_unit;
  const expired = forecast.expires < day;
  return (
    <section>
      <strong>
        {line.part_number} · {line.open_before} {unit} {expired ? 'unused at expiry' : 'free'}
      </strong>
      <p>
        {forecast.issued} issued · {forecast.reserved} reserved · Through{' '}
        {displayDate(forecast.expires)}
      </p>
      <div className="po-impact-demand">
        <span>
          Needed by expiry · {forecast.by_expiry} {unit}
        </span>
        {forecast.uncovered !== '0' && (
          <strong className="po-caution">
            {forecast.uncovered} {unit} over available quantity
          </strong>
        )}
        {forecast.exhausted_on ? (
          <strong>Runs out {displayDate(forecast.exhausted_on)}</strong>
        ) : (
          !expired &&
          line.open_after !== '0' && (
            <strong>
              {line.open_after} {unit} could expire unused
            </strong>
          )
        )}
      </div>
      {forecast.first_beyond && (
        <p className="po-caution">
          After expiry · {forecast.beyond} {unit} needed from {displayDate(forecast.first_beyond)}
        </p>
      )}
      {forecast.undated !== '0' && (
        <p>
          Without a need date · {forecast.undated} {unit} excluded from the estimate
        </p>
      )}
      {forecast.at_risk !== '0' && (
        <p>
          Already allocated with timing risk · {forecast.at_risk} {unit}
        </p>
      )}
    </section>
  );
}

function Dates({ order, accepted = false }: { order: PurchaseOrder; accepted?: boolean }) {
  const decision = accepted ? order.accepted_schedule : null;
  const effective = decision
    ? { ...order, confirmation: decision.confirmation, split_review_lines: decision.review_lines }
    : order;
  return (order.issued_document ?? order.document).lines.map((line) => {
    const timing = promiseTiming(effective, line.line_id);
    if (timing.closed) return null;
    const dates = timing.portions.length
      ? timing.portions
          .map(
            (row) =>
              displayDate(row.promised_date) + ' · ' + row.stock_quantity + ' ' + line.stock_unit,
          )
          .join(' / ')
      : timing.promised && displayDate(timing.promised);
    return (
      <div key={line.line_id}>
        {line.part_number} ·{' '}
        {decision?.review_lines?.includes(line.line_id) || timing.review
          ? 'Balance changed. Review remaining dates.'
          : dates || 'Use imported date'}
      </div>
    );
  });
}

export function ScheduleDecision({ order }: { order: PurchaseOrder }) {
  const decision = order.accepted_schedule;
  if (!decision) return null;
  const changed = decision.proposal_revision !== order.proposal_revision;
  return (
    <div className="po-impact-decision">
      <strong>
        Accepted for Planning · {decision.actor} · {displayDate(decision.recorded_at)}
      </strong>
      {changed && (
        <span>
          New proposal awaiting review. Previously accepted · {decision.confirmation.reference}
        </span>
      )}
      {(changed || !!decision.review_lines?.length) && <Dates order={order} accepted />}
    </div>
  );
}

function Comparison({ review, order }: { review: PurchasePlanningReview; order: PurchaseOrder }) {
  const reopened = review.kind === 'change' && review.matched === false ? reopenedLines(order) : [];
  return (
    <section aria-label="Effect on demand" className="po-impact-lines">
      <strong>
        Shared plan · {displayDate(review.business_date)} · revision {review.policy_revision}
      </strong>
      {review.source_current !== true && (
        <p role="alert">Source check required. The latest figures may be out of date.</p>
      )}
      {review.matched === false && (
        <p role="alert">
          {reopened.length
            ? 'Proposed reopening of fully received stock · ' +
              reopened.join(', ') +
              '. No open item is available to compare. Check demand for the entire amendment separately.'
            : 'No reliable comparison. The imported PO, supplier, dates, units or open quantities do not match. Check affected builds separately.'}
        </p>
      )}
      {review.lines.map((line) =>
        line.forecast ? (
          <Capacity key={line.part_number} line={line} day={review.business_date} />
        ) : (
          <section key={line.part_number}>
            <strong>
              {line.part_number} · {line.open_before}
              {review.kind !== 'delivery' && ' → ' + line.open_after} {line.stock_unit} open
            </strong>
            {line.risks.length === 0 && <p>No change in shortages or delivery risk.</p>}
            {line.risks.map((risk) => (
              <div key={risk.demand_id} className="po-impact-demand">
                <span>
                  {risk.sales_order || 'Demand'} · {risk.root_part} ·{' '}
                  {risk.need_by ? 'Due ' + displayDate(risk.need_by) : 'No need date'}
                </span>
                <span className={risk.short_before !== risk.short_after ? 'po-caution' : undefined}>
                  Short {risk.short_before} → {risk.short_after} {line.stock_unit}
                </span>
                <span className={risk.late_before !== risk.late_after ? 'po-caution' : undefined}>
                  At risk {risk.late_before} → {risk.late_after} {line.stock_unit}
                </span>
              </div>
            ))}
            {line.risk_count > line.risks.length && (
              <small>
                Showing {line.risks.length} of {line.risk_count} affected demands, earliest first.
              </small>
            )}
          </section>
        ),
      )}
      {review.kind !== 'agreement' && review.matched !== false && (
        <small>
          Current → proposed. At risk means stock is allocated but timing is uncertain or late.
          Short means no supply covers it.
        </small>
      )}
    </section>
  );
}

function DeliveryDecision({
  view,
  review,
  close,
}: {
  view: OrderPanelProps;
  review?: PurchasePlanningReview;
  close: () => void;
}) {
  const {
    record: { order },
    approve,
    pending,
    edit,
    dirty,
  } = view;
  const [checked, setChecked] = useState(false);
  const [reason, setReason] = useState('');
  const limit = useContext(UserAccessContext)?.purchase_limit;
  const blocked = approvalProblem(order.document, limit, order.freight_summary?.extra);
  const decision = order.accepted_schedule;
  const unchanged =
    decision &&
    decision.proposal_revision === order.proposal_revision &&
    !decision.review_lines?.length;
  if (!approve)
    return <small>Purchase approval permission is required to change Planning dates.</small>;
  if (blocked) return <p role="alert">{approvalMessage(blocked)}</p>;
  const locked = dirty || pending || !!order.pending_operation || !!view.checkPosting;
  return (
    <>
      {review && !unchanged && (
        <>
          <label className="po-check">
            <input
              type="checkbox"
              disabled={locked || !review.source_current}
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
            I reviewed the dates and their effect on demand.
          </label>
          <div className="po-actions">
            <button
              type="button"
              className="workspace-primary"
              disabled={locked || !checked || review.source_current !== true}
              onClick={() =>
                void edit({ action: 'accept_schedule', planning_token: review.token }).then(
                  (saved) => {
                    if (saved) close();
                  },
                )
              }
            >
              Accept dates for Planning
            </button>
          </div>
        </>
      )}
      {decision && (
        <details className="po-details">
          <summary>Restore imported dates</summary>
          <p>
            This removes all accepted dates for this order. The supplier confirmation stays on file.
          </p>
          <label>
            Reason for restoring imported dates
            <input
              maxLength={256}
              value={reason}
              disabled={locked}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="po-actions">
            <button
              type="button"
              className="settings-button"
              disabled={locked || !reason.trim()}
              onClick={() =>
                void edit({ action: 'withdraw_schedule', reason: reason.trim() }).then((saved) => {
                  if (saved) close();
                })
              }
            >
              Remove accepted dates
            </button>
          </div>
        </details>
      )}
    </>
  );
}

function ConfirmImpact({
  view,
  review,
  decision,
  close,
}: {
  view: OrderPanelProps;
  review: PurchasePlanningReview;
  decision: ImpactAction;
  close: () => void;
}) {
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const { action, label } = decision;
  const request = action === 'request_cancel';
  const amendment =
    (action === 'issue' || action === 'approve_issue') &&
    view.record.order.document.change === 'amend_po';
  const blocked =
    view.pending ||
    view.dirty ||
    !!view.checkPosting ||
    (request ? !view.prepare : !view.approve) ||
    (amendment && !review.source_current);
  const ready = !blocked && checked && (!request || !!reason.trim());
  return (
    <form
      className="po-impact-lines"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready)
          void view
            .edit({
              action,
              planning_token: review.token,
              ...(request && { reason: reason.trim() }),
            })
            .then((saved) => {
              if (saved) close();
            });
      }}
    >
      {request && (
        <label>
          Reason
          <input
            required
            maxLength={256}
            disabled={view.pending}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
      )}
      <label className="po-check">
        <input
          type="checkbox"
          checked={checked}
          disabled={blocked}
          onChange={(event) => setChecked(event.target.checked)}
        />
        {review.matched === false
          ? 'I checked the open balance and demand separately.'
          : 'I reviewed the effect on open quantities and demand.'}
      </label>
      <div className="po-actions">
        <button type="submit" disabled={!ready} className="workspace-primary">
          {label}
        </button>
      </div>
    </form>
  );
}

export function ImpactDialog({
  view,
  close,
  kind,
  decision,
}: {
  view: OrderPanelProps;
  close: () => void;
  kind: ImpactKind;
  decision?: ImpactAction;
}) {
  const {
    buyer,
    active,
    record: { order },
  } = view;
  const [reply, setReply] = useState<{
    order: PurchaseOrder;
    kind: ImpactKind;
    buyer: OrderPanelProps['buyer'];
    review?: PurchasePlanningReview;
    error?: string;
  }>();
  const { review, error } =
    reply?.order === order && reply.kind === kind && reply.buyer === buyer ? reply : {};
  useEffect(() => {
    const ctl = new AbortController();
    void purchasePlanning(buyer, order, kind, ctl.signal)
      .then((result) => {
        if (!ctl.signal.aborted) setReply({ order, kind, buyer, review: result });
      })
      .catch((failure) => {
        if (!ctl.signal.aborted) setReply({ order, kind, buyer, error: problemText(failure) });
      });
    return () => ctl.abort();
  }, [buyer, order, kind]);
  const title =
    kind === 'agreement'
      ? 'Agreement forecast · ' + order.document.related_document
      : (kind === 'delivery' ? 'Delivery impact' : 'Demand impact') + ' · PO ' + order.po_number;
  return (
    <LookupDialog title={title} active={active} closeLabel="Close impact review" onClose={close}>
      <div className="po-modal po-wide po-impact">
        {kind === 'delivery' ? (
          <>
            <section>
              <strong>Supplier dates · {order.confirmation?.reference}</strong>
              <Dates order={order} />
              <ScheduleDecision order={order} />
              {!order.accepted_schedule && (
                <small>Proposed only. Planning uses the imported dates.</small>
              )}
            </section>
            <small>
              Planning can use these dates only while the imported PO and open quantities match.
              Requested dates and ordered quantities stay the same.
            </small>
          </>
        ) : kind === 'agreement' ? (
          <p>
            Estimate based on uncovered stock demand. The agreement and pending releases add no
            supply. Check pack sizes and lead times before releasing.
          </p>
        ) : (
          <p>
            {kind === 'cancel' || order.document.change === 'cancel_po'
              ? 'Cancellation removes only the open balance.'
              : 'Preview of the saved amendment.'}{' '}
            Received quantities stay on file. Planning continues to use imported supply until a
            refresh confirms the change.
          </p>
        )}
        {error ? (
          <p role="alert">{error}</p>
        ) : review ? (
          <Comparison review={review} order={order} />
        ) : (
          <p role="status">Checking the current plan…</p>
        )}
        {view.problem && <p role="alert">{view.problem}</p>}
        {kind === 'delivery' && <DeliveryDecision view={view} review={review} close={close} />}
        {decision && review && (
          <ConfirmImpact
            key={review.token}
            view={view}
            review={review}
            decision={decision}
            close={close}
          />
        )}
      </div>
    </LookupDialog>
  );
}

export function PurchaseImpact({
  view,
  kind,
}: {
  view: OrderPanelProps;
  kind: 'delivery' | 'change' | 'agreement';
}) {
  const {
    active,
    record: { order, supports_planning_review },
    buyer,
    pending,
    resetProblem,
  } = view;
  const [open, setOpen] = useState(false);
  if (
    !active ||
    supports_planning_review !== true ||
    (kind === 'delivery' && (!order.confirmation || !order.proposal_revision))
  )
    return null;
  function close() {
    if (pending) return;
    resetProblem();
    setOpen(false);
  }
  return (
    <>
      <button
        type="button"
        className="settings-button"
        disabled={pending || view.dirty || !!view.checkPosting}
        onClick={() => {
          resetProblem();
          setOpen(true);
        }}
      >
        {kind === 'delivery'
          ? 'Review delivery impact'
          : kind === 'agreement'
            ? 'Forecast demand'
            : 'Review demand impact'}
      </button>
      {open && (
        <ImpactDialog
          key={[
            buyer.context.instance_id,
            buyer.context.actor_sid,
            order.order_id,
            order.revision,
          ].join('/')}
          view={view}
          close={close}
          kind={kind}
        />
      )}
    </>
  );
}
