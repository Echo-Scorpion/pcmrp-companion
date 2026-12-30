import { useState } from 'react';
import { BomPartPicker } from './BomPartPicker';
import type { BomSearchOwner, PickedPart } from './bomPartSearch';
import type { Authority } from './bomWorkflowShared';
import type { OccurrenceSubstitute } from './generated/types.gen';
import type { DecisionProps } from './BomOccurrencePanel';

type Props = DecisionProps & {
  canReview: boolean;
  authority: Authority;
  owner: BomSearchOwner;
  date: string;
};

export function SubstituteEvidence({ item }: { item: OccurrenceSubstitute }) {
  return (
    <>
      <strong>
        {item.substitute} · {item.quantity} {item.unit} per parent
      </strong>
      <p>{item.description}</p>
      <p>
        Effective {item.effective_from} – {item.effective_to || 'ongoing'}
      </p>
      <p>
        Proposed by {item.proposed_by} · {new Date(item.proposed_at).toLocaleString()}
      </p>
      <p>{item.reason}</p>
      {item.reviewed_at && (
        <p>
          {item.reviewed_by} · {new Date(item.reviewed_at).toLocaleString()} · {item.review_reason}
        </p>
      )}
      {item.unavailable && <p>{item.unavailable}</p>}
    </>
  );
}

function ReviewDecision({
  item,
  scope,
  review,
  busy,
  send,
}: { item: OccurrenceSubstitute } & DecisionProps) {
  const [reason, setReason] = useState('');
  const snapshot = {
    scope,
    expected_scope: review.scope_hash,
    proposal_id: item.proposal_id,
    reason,
  };
  return (
    <fieldset disabled={busy}>
      <legend>Review {item.substitute}</legend>
      <label>
        Decision reason
        <textarea
          rows={2}
          value={reason}
          maxLength={2000}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <div className="bor-actions">
        {item.status === 'proposed' ? (
          <>
            <button
              type="button"
              className="settings-button"
              disabled={!reason.trim()}
              onClick={() => send({ ...snapshot, action: 'approve_substitute' })}
            >
              Approve for this occurrence
            </button>
            <button
              type="button"
              className="settings-button"
              disabled={!reason.trim()}
              onClick={() => send({ ...snapshot, action: 'decline_substitute' })}
            >
              Decline
            </button>
          </>
        ) : (
          <button
            type="button"
            className="settings-button"
            disabled={!reason.trim()}
            onClick={() => send({ ...snapshot, action: 'withdraw_substitute' })}
          >
            Withdraw approval
          </button>
        )}
      </div>
    </fieldset>
  );
}

function NewSubstitute({ owner, authority, busy, scope, review, date, send }: Props) {
  const [selected, setSelected] = useState<PickedPart>();
  const [qty, setQty] = useState('');
  const [unit, setUnit] = useState('');
  const [start, setStart] = useState(
    review.effective_from && review.effective_from > date ? review.effective_from : date,
  );
  const [end, setEnd] = useState(review.effective_to ?? '');
  const [reason, setReason] = useState('');
  const validQuantity =
    Number.isFinite(Number(qty)) &&
    Number(qty) !== 0 &&
    Math.sign(Number(qty)) === Math.sign(review.line.quantity);
  const validDate =
    !!start &&
    (!end || start <= end) &&
    (!review.effective_from || start >= review.effective_from) &&
    (!review.effective_to || (!!end && end <= review.effective_to));
  return (
    <details>
      <summary>Propose a substitute</summary>
      <fieldset disabled={busy}>
        <legend>Alternative stock and usage</legend>
        <BomPartPicker
          label="Substitute part"
          owner={owner}
          onAccessLost={authority.onAccessLost}
          disabled={busy}
          onPick={(candidate) => {
            setSelected(candidate);
            setUnit(candidate.purchase_sizing?.stock_unit ?? '');
            setQty('');
          }}
        />
        {selected && (
          <>
            <p>
              <strong>{selected.partno}</strong> · {selected.descript}
            </p>
            {review.path.includes(selected.partno) && (
              <p role="alert">Choose another part outside this assembly path.</p>
            )}
            <label>
              Substitute stock unit
              <input maxLength={128} value={unit} onChange={(e) => setUnit(e.target.value)} />
            </label>
            <label>
              Reviewed quantity per parent
              <input
                type="number"
                step="any"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
              />
            </label>
            {qty && !validQuantity && (
              <p role="alert">Enter nonzero usage with the same sign as this line.</p>
            )}
            <label>
              Valid from
              <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label>
              Valid through (inclusive)
              <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
            {!validDate && (
              <p role="alert">
                Choose dates within this path’s effective range ({review.effective_from || 'open'} –{' '}
                {review.effective_to || 'open'}).
              </p>
            )}
            <label>
              Proposal reason
              <textarea
                rows={2}
                value={reason}
                maxLength={2000}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <button
              className="settings-button"
              type="button"
              disabled={
                !validDate ||
                !validQuantity ||
                !unit.trim() ||
                !reason.trim() ||
                review.path.includes(selected.partno)
              }
              onClick={() =>
                send({
                  action: 'propose_substitute',
                  scope,
                  expected_scope: review.scope_hash,
                  substitute: selected.partno,
                  unit,
                  quantity: Number(qty),
                  effective_from: start,
                  effective_to: end || null,
                  reason,
                })
              }
            >
              Submit substitute for review
            </button>
          </>
        )}
      </fieldset>
    </details>
  );
}

export function SubstituteDecisions(props: Props) {
  const { review, canEdit, canReview } = props;
  return (
    <section aria-label="Substitutes for this occurrence">
      <h4>Substitutes</h4>
      <p>
        Approval applies only to this path, revision and date range. Parts and stock totals stay
        unchanged.
      </p>
      {!review.substitutes.some((item) => item.applies) && (
        <p>No approved substitute applies on this date.</p>
      )}
      {(['approved', 'proposed', 'declined', 'withdrawn'] as const).map((status) => {
        const rows = review.substitutes.filter((item) => item.status === status);
        return (
          rows.length > 0 && (
            <div key={status}>
              <h5>
                {
                  {
                    approved: 'Approved',
                    proposed: 'Awaiting review',
                    declined: 'Declined',
                    withdrawn: 'Withdrawn',
                  }[status]
                }
              </h5>
              {rows.map((item) => (
                <div key={item.proposal_id} className="bor-record">
                  <SubstituteEvidence item={item} />
                  {item.applies && <p>Applies on {props.date}</p>}
                  {canReview && (status === 'approved' || status === 'proposed') && (
                    <ReviewDecision {...props} item={item} />
                  )}
                </div>
              ))}
            </div>
          )
        );
      })}
      {canEdit && <NewSubstitute {...props} />}
    </section>
  );
}
