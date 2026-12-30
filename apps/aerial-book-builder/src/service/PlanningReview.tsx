import { useState } from 'react';
import { HistoryActor } from './HistoryActor';
import type { ScheduleRecord, ScheduleRun, UserAccessResponse } from './generated/types.gen';
import {
  describeReason,
  nextDecision,
  planStatus,
  verified,
  updateRule,
  type PlanningEditor,
} from './planningDraft';
import type { PlanningChange } from './scheduleClient';
import { PlanningInputStatus, PlanningPager } from './PlanningSources';

export function PlanningChanges({ run, draft, update }: PlanningEditor) {
  const changes = run.projection.impacts ?? [];
  const [filter, setFilter] = useState(''),
    [limit, setLimit] = useState(50);
  const shown = changes.filter((row) =>
    (row.part_number + ' ' + row.demand_id).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <div className="pp-stack">
      <h3>Staged changes</h3>
      {draft.start_on && <p>Start no earlier than {draft.start_on}</p>}
      {draft.required_on && <p>Test required date for the first selection · {draft.required_on}</p>}
      {draft.rules?.map((rule) => (
        <div className="pp-row" key={rule.part_number}>
          <strong>{rule.part_number}</strong>
          {rule.center && <span>Center {rule.center}</span>}
          {rule.days != null && <span>{rule.days} days</span>}
          {rule.use_approved && <span>Approved lead {rule.supplier_id ?? ''}</span>}
          {rule.minimum != null && <span>Minimum {rule.minimum}</span>}
          <button
            type="button"
            className="pp-link"
            onClick={() => update(updateRule(draft, { part_number: rule.part_number }))}
          >
            Reset part
          </button>
        </div>
      ))}
      {draft.deliveries?.map((move) => (
        <div className="pp-row" key={move.supply_id}>
          <strong>{move.supply_id}</strong>
          {move.quantity} for {move.available_on} ·{' '}
          {move.keep_balance ? 'Keep balance' : 'Reduce balance'}
          <button
            type="button"
            className="pp-link"
            onClick={() =>
              update({ ...draft, deliveries: draft.deliveries?.filter((m) => m !== move) })
            }
          >
            Remove proposal
          </button>
        </div>
      ))}
      <small>
        {draft.calendars?.length ?? 0} calendars · {draft.dependencies?.length ?? 0} additional
        dependencies
      </small>
      <section className="pp-section">
        <h3>Material impact across builds</h3>
        <p>
          Captured allocation → last comparison, including competing builds. Quantities use stock
          units. Receipts show the last date needed to cover the allocated quantity.
        </p>
        {changes.length === 0 ? (
          <p>No allocation changes in this comparison.</p>
        ) : (
          <>
            <label>
              Find affected order or part
              <input
                type="search"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setLimit(50);
                }}
              />
            </label>
            <small>
              {shown.length} of {changes.length} changes
            </small>
            <div className="pp-table" role="region" aria-label="Affected builds" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    <th>Part and demand</th>
                    <th>Gross</th>
                    <th>Stock</th>
                    <th>PO allocation</th>
                    <th>Receipt</th>
                    <th>Short</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, limit).map((row, index) => (
                    <tr key={index}>
                      <th scope="row">
                        {row.part_number}
                        <small>{row.demand_id}</small>
                      </th>
                      <td>
                        {row.prior_gross} → {row.next_gross}
                      </td>
                      <td>
                        {row.prior_stock} → {row.next_stock}
                      </td>
                      <td>
                        {row.prior_supply} → {row.next_supply}
                      </td>
                      <td>
                        {row.prior_receipt ?? '—'} → {row.next_receipt ?? '—'}
                      </td>
                      <td>
                        <strong>
                          {row.before} → {row.after}
                        </strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {shown.length > limit && (
              <button className="settings-button" onClick={() => setLimit(limit + 50)}>
                Show more changes
              </button>
            )}
          </>
        )}
      </section>
    </div>
  );
}

type ReviewProps = {
  run: ScheduleRun;
  record?: ScheduleRecord;
  access: UserAccessResponse;
  canSave: boolean;
  canDecide: boolean;
  historyOffset: number;
  open: (id: string, revision?: string, offset?: number) => void;
  submit: (command: PlanningChange) => void;
  name: string;
  reason: string;
  rename: (name: string) => void;
  explain: (reason: string) => void;
};

const decisionLabels = {
  review: 'Mark reviewed',
  firm: 'Firm pilot schedule',
  withdraw: 'Withdraw pilot schedule',
};
export function PlanningReview({
  run,
  access,
  record,
  canSave,
  canDecide,
  historyOffset,
  open,
  submit,
  name,
  reason,
  rename,
  explain,
}: ReviewProps) {
  const entry = record?.entry;
  const isCurrent = entry?.revision === record?.latest_revision;
  const canUpdate = !!entry && isCurrent && entry.action !== 'firm';
  const decision = canDecide && record ? nextDecision(record, access) : undefined;
  const [confirm, setConfirm] = useState(false);
  const check = record?.run === run ? record.current_check : run.check;
  function save(copy: boolean) {
    submit({
      action: 'save',
      scenario_id: copy ? null : (entry?.scenario_id ?? null),
      expected_revision: copy ? '0' : (entry?.revision ?? '0'),
      name: name.trim(),
      reason: reason.trim(),
      draft: run.draft,
      preview_id: run.preview_id,
    });
  }
  const complete = !!(reason.trim() && name.trim() && canSave);
  return (
    <div className="pp-stack">
      <div className="pp-row pp-spread">
        <h3>{entry ? entry.name : 'Save a scenario'}</h3>
        {entry && (
          <strong>
            {planStatus[entry.action]} · Revision {entry.revision}
          </strong>
        )}
      </div>
      {entry && !isCurrent && (
        <p>
          Viewing an earlier revision.{' '}
          <button type="button" className="pp-link" onClick={() => open(entry.scenario_id)}>
            Open latest revision
          </button>
        </p>
      )}
      <p>
        Saving records the comparison and its inputs. A changed draft needs a new review.
        Supervisors can reserve work center days for one linked pilot release.
      </p>
      <div className="pp-fields">
        <label>
          Scenario name
          <input value={name} maxLength={120} onChange={(e) => rename(e.target.value)} />
        </label>
        <label>
          Reason for this action
          <input value={reason} maxLength={512} onChange={(e) => explain(e.target.value)} />
        </label>
      </div>
      <div className="pp-row">
        {(!entry || canUpdate) && (
          <button className="workspace-primary" disabled={!complete} onClick={() => save(false)}>
            {entry ? 'Save new revision' : 'Save draft'}
          </button>
        )}
        {entry && (
          <button className="settings-button" disabled={!complete} onClick={() => save(true)}>
            Save a copy
          </button>
        )}
        {decision && entry && (
          <button
            className="settings-button"
            disabled={!reason.trim() || name.trim() !== entry.name}
            onClick={() => {
              if (decision !== 'review' && !confirm) return setConfirm(true);
              submit({
                action: decision,
                scenario_id: entry.scenario_id,
                expected_revision: entry.revision,
                reason: reason.trim(),
              });
            }}
          >
            {confirm ? 'Confirm · ' : ''}
            {decisionLabels[decision]}
          </button>
        )}
        {decision && confirm && (
          <button className="pp-link" onClick={() => setConfirm(false)}>
            Cancel decision
          </button>
        )}
      </div>
      {confirm && decision && (
        <p role="status" className="pp-caution">
          {decision === 'firm'
            ? 'Confirm to reserve the listed work center days for this pilot release.'
            : 'Confirm to return these work center days to the pilot calendar.'}
        </p>
      )}
      {entry && name.trim() !== entry.name && (
        <small>Save the renamed scenario before making a decision.</small>
      )}
      {entry?.action === 'firm' && (
        <small>
          Planning reference {entry.scenario_id}. A firm revision stays booked until a Planning
          supervisor withdraws it.
        </small>
      )}
      <section className="pp-section">
        <h3>Review checks</h3>
        {!verified(check) && (
          <p className="pp-caution">A recent successful source check is required before review.</p>
        )}
        {!!run.projection.blockers?.length && (
          <p className="pp-caution">{run.projection.blockers.map(describeReason).join(' · ')}</p>
        )}
        {!!run.firm_restrictions.length && (
          <p>Before firming · {run.firm_restrictions.map(describeReason).join(' · ')}</p>
        )}
        <small>
          Review needs Planning supervision. Firming also requires supervision for Sales or
          Dispatch, and purchase approval when a buy is proposed. No PO, job or customer date
          changes here.
        </small>
        <PlanningInputStatus inputs={run.inputs} check={check} />
        <details>
          <summary>Comparison evidence</summary>
          <small>
            Capture {run.projection.snapshot_id} ·{' '}
            {run.projection.source_time ?? 'source time unknown'}
          </small>
          <small>
            Generation {run.generation_id} · Policy {run.policy_revision}
          </small>
          <small>
            Compared on {run.projection.business_date} · {run.preview_id}
          </small>
        </details>
      </section>
      {entry && record && (
        <section className="pp-section">
          <h3>Decision history</h3>
          {record.history.map((row) => (
            <div className="pp-receipt" key={row.revision}>
              <button
                type="button"
                className="pp-link"
                aria-current={row.revision === entry.revision}
                onClick={() => open(row.scenario_id, row.revision, historyOffset)}
              >
                Revision {row.revision} · {planStatus[row.action]} · {row.name}
              </button>
              <p>{row.reason}</p>
              <small>
                {new Date(row.recorded_at).toLocaleString()} ·{' '}
                <HistoryActor id={row.actor_sid} name={row.actor_name} />
              </small>
              {row.source_check && (
                <small>
                  Source check {row.source_check.outcome} ·{' '}
                  {row.source_check.checked_at ?? 'unknown'}
                </small>
              )}
            </div>
          ))}
          <PlanningPager
            offset={historyOffset}
            more={record.more}
            go={(next) => open(entry.scenario_id, entry.revision, next)}
          />
        </section>
      )}
    </div>
  );
}
