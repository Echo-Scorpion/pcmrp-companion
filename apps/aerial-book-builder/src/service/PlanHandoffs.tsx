import { useState } from 'react';
import { formatPurchasingQuantity as count, supplySource } from './purchasingEvidence';
import {
  handoffReasons,
  localMinute,
  nextCheck,
  ownership,
  type Handoff,
  type NeedLink,
  type PartReview,
  type Pending,
  type PlanStamp,
  type ReviewCommand,
} from './planReview';

const reason = {
  shortage: 'Short',
  after_need: 'After need',
  unknown_date: 'Date unknown',
  overdue: 'Overdue',
};

function linkText(link: NeedLink, unit: string | null) {
  const source =
    link.supply_id && supplySource({ kind: 'purchase_line', supply_id: link.supply_id });
  const target =
    link.kind === 'minimum_stock'
      ? 'Shelf minimum'
      : link.kind === 'inventory_deficit'
        ? 'Stock deficit'
        : link.demand_id;
  return [
    target,
    reason[link.reason] + ' ' + count(link.quantity, unit),
    !link.kind && (link.need_by_date || 'Need date unknown'),
    source && source + ' · ' + (link.available_date || 'PO date unknown'),
    source && link.mrp_date_locked && 'PO has MRP Date Lock',
    link.ambiguous_order_line && 'Duplicate sales line · this snapshot only',
  ]
    .filter(Boolean)
    .join(' · ');
}

type Props = {
  focus: PartReview;
  stamp: PlanStamp;
  busy: boolean;
  submit: (command: ReviewCommand) => void;
};
const states = {
  open: 'Open',
  changed: 'Plan changed · review needed',
  expired: 'Check overdue · renew or resolve',
  stale: 'Reference or policy changed · assignment inactive',
};

function AssignFollowUp({
  focus,
  stamp,
  busy,
  submit,
  link,
  pending,
}: Props & { link: NeedLink; pending?: Pending }) {
  const saved = pending?.details;
  const [role, setRole] = useState<Handoff['role']>(saved?.role ?? 'Purchasing');
  const [reason, setReason] = useState<Handoff['reason']>(saved?.reason ?? 'revised_date');
  const [next, setNext] = useState(saved ? localMinute(saved.next_check) : '');
  const [note, setNote] = useState(saved?.note ?? '');
  const [problem, setProblem] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const when = nextCheck(next);
        if (!when) {
          setProblem('Choose a future local date and time.');
          return;
        }
        setProblem('');
        submit({
          action: 'assign',
          stamp,
          part_number: focus.part_number,
          link_key: link.key,
          expected_revision: pending?.revision ?? null,
          handoff: { role, reason, next_check: when, note: note.trim() },
        });
      }}
    >
      <fieldset disabled={busy}>
        <legend>{pending ? 'Update follow-up' : 'Assign follow-up'}</legend>
        <div className="planning-fields">
          <label>
            Responsible role
            <select
              value={role}
              onChange={(event) => setRole(event.target.value as Handoff['role'])}
            >
              {ownership.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            Next step
            <select
              value={reason}
              onChange={(event) => setReason(event.target.value as Handoff['reason'])}
            >
              {Object.entries(handoffReasons).map(([key, value]) => (
                <option key={key} value={key}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label>
            Next check (local)
            <input
              type="datetime-local"
              required
              value={next}
              onChange={(event) => {
                setNext(event.target.value);
                setProblem('');
              }}
            />
          </label>
        </div>
        <div className="planning-fields">
          <label>
            Shift note (optional)
            <input maxLength={400} value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          <button type="submit">Save follow-up</button>
        </div>
        {problem && <p role="alert">{problem}</p>}
        <small>
          Shared with both planning boards. This note does not change a supplier commitment.
        </small>
      </fieldset>
    </form>
  );
}

export function PlanHandoffs(props: Props) {
  const { focus, stamp, busy, submit } = props;
  const [choice, setChoice] = useState('');
  const current = focus.links.find((link) => link.key === choice) ?? focus.links[0];
  const unit = focus.current?.stock_unit ?? null;
  const selected = focus.pending.find((item) => item.details.link.key === current?.key);
  return (
    <section className="plan-handoffs" aria-label="Shift follow-ups">
      <h3>Shift follow-ups</h3>
      {focus.pending.map(({ revision, state, details }) => (
        <div key={revision} className="planning-summary">
          <strong>
            {details.role} · {handoffReasons[details.reason]}
          </strong>
          <small>{linkText(details.link, details.stock_unit)}</small>
          <p>
            Check {new Date(details.next_check).toLocaleString()} · <strong>{states[state]}</strong>
          </p>
          <p>
            Short at assignment {count(details.gap, details.stock_unit)} · Now{' '}
            {focus.current ? count(focus.current.gap, unit) : 'unavailable'}
          </p>
          {details.note && <p>{details.note}</p>}
          <div className="planning-fields">
            {state !== 'stale' && details.link.key !== current?.key && (
              <button type="button" disabled={busy} onClick={() => setChoice(details.link.key)}>
                Select to update
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                submit({
                  action: 'resolve',
                  stamp,
                  part_number: focus.part_number,
                  link_key: details.link.key,
                  expected_revision: revision,
                })
              }
            >
              Resolve follow-up
            </button>
          </div>
        </div>
      ))}
      {focus.link_count > focus.links.length && (
        <p role="alert">
          Showing {focus.links.length} of {focus.link_count} needs, including all matched
          follow-ups.
        </p>
      )}
      {current ? (
        <>
          <label className="plan-link-selector">
            Demand and supply
            <select disabled={busy} value={current.key} onChange={(e) => setChoice(e.target.value)}>
              {focus.links.map((link) => (
                <option key={link.key} value={link.key}>
                  {linkText(link, unit)}
                </option>
              ))}
            </select>
          </label>
          <small>{linkText(current, unit)}</small>
          {current.ambiguous_order_line && (
            <p className="planning-warning">
              Multiple open sales lines share this order and part. No stable line number is
              available. A follow-up here expires when the plan changes.
            </p>
          )}
          {selected?.state === 'stale' ? (
            <p>Resolve the inactive assignment before assigning this need again.</p>
          ) : (
            <AssignFollowUp
              key={current.key + selected?.revision}
              {...props}
              link={current}
              pending={selected}
            />
          )}
        </>
      ) : (
        <p>No current shortage or delivery risk to assign.</p>
      )}
    </section>
  );
}
