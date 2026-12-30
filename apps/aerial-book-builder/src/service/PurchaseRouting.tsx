import { useEffect, useState } from 'react';
import Big from 'big.js';
import type { ApprovalChoices } from './generated/types.gen';
import { LookupDialog } from './LookupDialog';
import { problemText, type OrderPanelProps } from './purchaseBoard';
import { approvalChoices } from './purchaseClient';
import { displayDate, money, orderLabel } from './purchaseProjection';

const unavailable = {
  segregation: 'Someone who prepared or submitted this proposal cannot assign its substitute.',
  authority: 'Your current approval authority does not cover this commitment.',
  none: 'No other eligible approver is available. The proposal stays in Awaiting approval.',
};

function RoutingDialog({
  view,
  withdraw,
  close,
}: {
  view: OrderPanelProps;
  withdraw: boolean;
  close: () => void;
}) {
  const {
    record: { order },
    buyer,
    edit,
    pending,
    problem,
  } = view;
  const doc = order.document;
  const [choices, setChoices] = useState<ApprovalChoices>();
  const [failure, setFailure] = useState('');
  const [key, setKey] = useState('');
  const [through, setThrough] = useState('');
  const [reason, setReason] = useState('');
  const label = withdraw ? 'Withdraw substitute' : 'Assign substitute';
  const fee = order.freight_summary?.extra ?? '0';
  const total =
    doc.delivered_total != null && !doc.freight_review
      ? money(Big(doc.delivered_total).plus(fee).toFixed(), doc.currency)
      : null;
  useEffect(() => {
    if (withdraw) return;
    const ctl = new AbortController();
    void approvalChoices(buyer, order, ctl.signal)
      .then((reply) => {
        if (!ctl.signal.aborted) setChoices(reply);
      })
      .catch((error) => {
        if (!ctl.signal.aborted) setFailure(problemText(error));
      });
    return () => ctl.abort();
  }, [buyer, order, withdraw]);
  const selected = choices?.people.find((person) => person.key === key);
  const valid =
    !pending &&
    !!reason.trim() &&
    (withdraw || (!!selected && !!choices && through >= choices.today));
  return (
    <LookupDialog
      title={label + ' · ' + orderLabel(order)}
      active={view.active}
      onClose={close}
      closeLabel="Close substitute review"
    >
      <form
        className="po-modal"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          const action = withdraw
            ? { action: 'withdraw_approval_route' as const }
            : { action: 'route_approval' as const, substitute: { key, through } };
          void edit({ ...action, reason: reason.trim() }).then((saved) => {
            if (saved) close();
          });
        }}
      >
        <strong>
          {doc.supplier_name} · Revision {order.revision}
        </strong>
        {withdraw ? (
          <p>
            {order.approval_route?.substitute} will no longer be assigned. The decision stays
            pending.
          </p>
        ) : (
          <>
            <p>
              {total
                ? 'Requires an independent approver with authority for ' + total + '.'
                : 'Charges need review. Only an independent approver without a purchase limit can be assigned.'}
              {total &&
                Big(fee).gt(0) &&
                ' Includes ' + money(fee, doc.currency) + ' in additional freight.'}
            </p>
            <small>
              This assignment applies to this proposal only. Each approver keeps their existing
              permissions. Both people’s authority is checked again when deciding.
            </small>
            {failure ? (
              <p role="alert">{failure}</p>
            ) : !choices ? (
              <p role="status">Checking eligible approvers…</p>
            ) : choices.unavailable ? (
              <p role="status">{unavailable[choices.unavailable]}</p>
            ) : (
              <>
                <label>
                  Qualified substitute
                  <select
                    required
                    value={key}
                    disabled={pending}
                    onChange={(event) => setKey(event.target.value)}
                  >
                    <option value="">Select an approver</option>
                    {choices.people.map((person) => (
                      <option key={person.key} value={person.key}>
                        {person.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Through end of day
                  <input
                    type="date"
                    disabled={pending}
                    min={choices.today}
                    required
                    value={through}
                    onChange={(event) => setThrough(event.target.value)}
                  />
                </label>
                <small>
                  Shop time · Today is {displayDate(choices.today)}. The assignment ends after the
                  selected day or when the proposal changes.
                </small>
              </>
            )}
          </>
        )}
        {(withdraw || !!choices?.people.length) && (
          <label>
            Reason for this assignment change
            <input
              value={reason}
              disabled={pending}
              required
              maxLength={256}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
        )}
        {problem && <p role="alert">{problem}</p>}
        <div className="po-actions">
          <button type="button" className="settings-button" disabled={pending} onClick={close}>
            Close
          </button>
          {(withdraw || !!choices?.people.length) && (
            <button type="submit" className="workspace-primary" disabled={!valid}>
              {label}
            </button>
          )}
        </div>
      </form>
    </LookupDialog>
  );
}

export function PurchaseRouting({
  view,
  checked,
  setChecked,
}: {
  view: OrderPanelProps;
  checked: boolean;
  setChecked: (v: boolean) => void;
}) {
  const {
    record: { order, supports_approval_routes },
    approve,
    pending,
    active,
    resetProblem,
  } = view;
  const [dialog, setDialog] = useState<'assign' | 'withdraw'>();
  const route = order.approval_route;
  if (supports_approval_routes !== true || order.status !== 'submitted' || (!approve && !route))
    return null;
  function show(mode?: 'assign' | 'withdraw') {
    if (pending) return;
    resetProblem();
    setDialog(mode);
  }
  return (
    <div className="po-row" role="group" aria-label="Temporary approval">
      {route && (
        <div>
          <strong>
            {route.assigned_to_me ? 'Assigned to you' : route.substitute} · For {route.requested_by}{' '}
            · {route.expired ? 'Expired' : 'Through'} {displayDate(route.through)}
          </strong>
          {order.history[0]?.reason && <p>{order.history[0].reason}</p>}
          {route.assigned_to_me &&
            approve &&
            (route.expired ? (
              <small>Ask an independent approver to review the expired assignment.</small>
            ) : (
              <label className="po-check">
                <input
                  type="checkbox"
                  disabled={pending}
                  checked={checked}
                  onChange={(event) => setChecked(event.target.checked)}
                />
                I am deciding as the named substitute.
              </label>
            ))}
        </div>
      )}
      {approve && !route?.assigned_to_me && (
        <div className="po-actions">
          <button
            type="button"
            className="po-link"
            disabled={pending}
            onClick={() => show('assign')}
          >
            {route ? 'Change substitute' : 'Assign substitute'}
          </button>
          {route && (
            <button
              type="button"
              className="po-link"
              disabled={pending}
              onClick={() => show('withdraw')}
            >
              Withdraw substitute
            </button>
          )}
          {active && dialog && (
            <RoutingDialog
              key={dialog}
              view={view}
              withdraw={dialog === 'withdraw'}
              close={() => show()}
            />
          )}
        </div>
      )}
    </div>
  );
}
