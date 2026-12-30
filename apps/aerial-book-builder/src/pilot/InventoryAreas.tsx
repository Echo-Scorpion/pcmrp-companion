import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { operationRole } from './areaEvidence';
import { AreaSession, validAreaQuantity, validAreaReason, validOperation } from './areaSession';
import type {
  AreaCommand,
  AreaOutcome,
  AreaView,
  Position,
  ServiceContext,
} from './generated/types.gen';
import './inventoryAreas.css';

const names = { STORES: 'Stores', AREA2: 'Paint' };
const metrics = {
  stores: 'Stores',
  paint: 'Paint',
  inspection: 'Inspection hold · Restricted',
  total_on_hand: 'Total On Hand',
  planning_eligible_on_hand: 'Planning Eligible On Hand',
  planning_available: 'Planning Available',
  to_make: 'To Make',
};
const results: Record<AreaOutcome['status'], string> = {
  transferred: 'Inventory Transfer posted.',
  counted: 'Count recorded for review. Stock is unchanged.',
  matched: 'Count matches the area balance. No adjustment is needed.',
  adjusted: 'Inventory Balance Adjustment posted.',
  dismissed: 'Count dismissed. Stock is unchanged.',
  stale_revision:
    'Balances or count status changed. Check the latest revision and count again if needed.',
  insufficient_stock: 'The source area has too little stock for this transfer.',
  area_limit: 'The movement would exceed the destination limit.',
  count_pending: 'The current count needs review first.',
  count_conflict: 'Stock moved after the count. Dismiss this count and count again.',
  unknown_count: 'This count is no longer awaiting review.',
  changed_command: 'The original command had different details. No new movement was posted.',
};

type Operation = AreaCommand['operation'];
type Work = { view: AreaView; session: AreaSession; paused: boolean };

function description(op: Operation) {
  if (op.action === 'transfer')
    return `${op.quantity} from ${names[op.source]} to ${names[op.destination]}`;
  if (op.action === 'count') return `${names[op.area]} count of ${op.quantity}`;
  return `${op.action === 'approve' ? 'Approve' : 'Dismiss'} count ${op.count_id}`;
}

function Balances({
  before,
  after,
  preview = false,
}: {
  before: Position;
  after?: Position;
  preview?: boolean;
}) {
  return (
    <table className="area-balances">
      <caption>
        {after ? (preview ? 'Proposed adjustment' : 'Stock at this decision') : 'Current stock'}
      </caption>
      <thead>
        <tr>
          <th scope="col">Stock units</th>
          <th scope="col">{after && !preview ? 'Before' : 'Current'}</th>
          {after && <th scope="col">{preview ? 'If approved' : 'After'}</th>}
        </tr>
      </thead>
      <tbody>
        {(Object.keys(metrics) as (keyof Position)[]).map((key) => (
          <tr key={key}>
            <th scope="row">{metrics[key]}</th>
            <td>{before[key]}</td>
            {after && (
              <td className={before[key] !== after[key] ? 'area-changed' : ''}>{after[key]}</td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReasonField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (reason: string) => void;
}) {
  const help = useId();
  const invalid = !!value && !validAreaReason(value.trim());
  return (
    <div className="area-reason">
      <label>
        {label}
        <input
          value={value}
          aria-describedby={help}
          aria-invalid={invalid}
          onChange={(event) => onChange(event.target.value)}
          required
        />
      </label>
      <small id={help} className={invalid ? 'pilot-conflict' : 'pilot-muted'}>
        {invalid
          ? 'Use 1 to 96 printable characters with ordinary spaces.'
          : 'Give a short reason for the history, up to 96 characters.'}
      </small>
    </div>
  );
}

function Stockroom({ view, session, paused }: Work) {
  const [action, setAction] = useState<'transfer' | 'count'>('count');
  const [area, setArea] = useState<keyof typeof names>('STORES');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const destination = area === 'STORES' ? 'AREA2' : 'STORES';
  const help = useId();
  const invalid = !!quantity && !validAreaQuantity(quantity, action);
  const available = area === 'STORES' ? view.position.stores : view.position.paint;
  const operation: Operation =
    action === 'count'
      ? { action, area, quantity, reason: reason.trim() }
      : { action, source: area, destination, quantity, reason: reason.trim() };
  const blocked = paused || !validOperation(operation) || (action === 'count' && !!view.count);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked) void session.submit(operation, view.revision);
      }}
    >
      <h3>Stockroom</h3>
      <fieldset disabled={paused}>
        <label>
          Action
          <select
            value={action}
            onChange={(event) => {
              setAction(event.target.value === 'count' ? 'count' : 'transfer');
              setQuantity('');
              setReason('');
            }}
          >
            <option value="count">Record a count</option>
            <option value="transfer">Inventory Transfer</option>
          </select>
        </label>
        <label>
          {action === 'count' ? 'Counted area' : 'From'}
          <select
            value={area}
            onChange={(event) => {
              setArea(event.target.value === 'STORES' ? 'STORES' : 'AREA2');
              setQuantity('');
              setReason('');
            }}
          >
            <option value="STORES">Stores</option>
            <option value="AREA2">Paint</option>
          </select>
        </label>
        <label>
          {action === 'count' ? 'Physical count' : `Quantity to ${names[destination]}`}
          <input
            inputMode="decimal"
            value={quantity}
            autoComplete="off"
            aria-invalid={invalid}
            aria-describedby={help}
            onChange={(event) => setQuantity(event.target.value)}
            required
          />
        </label>
        <small id={help} className={invalid ? 'pilot-conflict' : 'pilot-muted'} aria-live="polite">
          {names[area]} has {available} stock units.{' '}
          {action === 'count'
            ? 'Enter the full count, including zero for an empty shelf.'
            : 'Enter a positive quantity to move to ' + names[destination] + '.'}{' '}
          Use up to seven whole digits and six decimal places.
        </small>
        <ReasonField label="Reason" value={reason} onChange={setReason} />
      </fieldset>
      <p className="pilot-muted">
        {action === 'count'
          ? 'An administrator must approve a difference before stock changes.'
          : 'A transfer moves pilot stock immediately. Inspection hold stays unchanged.'}
      </p>
      {view.count && (
        <p className="pilot-conflict">
          {action === 'count'
            ? 'Finish the open review before recording another count.'
            : 'A transfer will require a new count before approval.'}
        </p>
      )}
      <button className="pilot-button pilot-primary" type="submit" disabled={blocked}>
        {action === 'count' ? 'Record count' : `Transfer to ${names[destination]}`}
      </button>
    </form>
  );
}

function Review({ view, session, paused }: Work) {
  const [reason, setReason] = useState('');
  const count = view.count;
  if (!count)
    return (
      <div>
        <h3>Count review</h3>
        <p className="pilot-muted">
          No variance is awaiting approval. Refresh after the stockroom records a count.
        </p>
      </div>
    );
  const conflict = count.revision !== view.revision;
  const review = (action: 'approve' | 'dismiss') => ({
    action,
    count_id: count.count_id,
    reason: reason.trim(),
  });
  return (
    <div>
      <h3>
        {names[count.area]} count · {count.counted} observed
      </h3>
      <p>
        Expected {count.expected} · Variance {count.variance}
      </p>
      <p className="pilot-muted">
        {count.reason} · {new Date(count.at).toLocaleString()}
      </p>
      <p className="pilot-muted">Counted by {count.actor_sid}</p>
      <code>{count.count_id}</code>
      {conflict && <p className="pilot-conflict">{results.count_conflict}</p>}
      {view.role === 'Administrator' && (
        <fieldset disabled={paused}>
          <ReasonField label="Review reason" value={reason} onChange={setReason} />
          <div className="pilot-report-actions">
            <button
              type="button"
              className="pilot-button pilot-primary"
              disabled={conflict || !validOperation(review('approve'))}
              onClick={() => void session.submit(review('approve'), view.revision)}
            >
              Approve adjustment
            </button>
            <button
              type="button"
              className="pilot-button"
              disabled={!validOperation(review('dismiss'))}
              onClick={() => void session.submit(review('dismiss'), view.revision)}
            >
              Dismiss count
            </button>
          </div>
        </fieldset>
      )}
    </div>
  );
}

function History({ view, session, paused }: Work) {
  return (
    <div className="area-history">
      <h3>Movement history</h3>
      <p className="pilot-muted">
        Journal entries reconciled by the service · {view.entries_checked}
      </p>
      {!view.history.length && <p>No recorded movements or reviews on this page.</p>}
      {view.history.map((item) => (
        <details key={item.command_id}>
          <summary>
            {description(item.operation)} · {results[item.status]}
          </summary>
          <p>{item.operation.reason}</p>
          <p className="pilot-muted">
            {item.role} · {item.actor_sid} · {new Date(item.at).toLocaleString()}
          </p>
          <p className="pilot-muted">
            Requested at revision {item.expected_revision} · Result revision {item.revision}
          </p>
          <code>Command {item.command_id}</code>
          <Balances before={item.before} after={item.after} />
        </details>
      ))}
      {view.next_before && (
        <button
          type="button"
          className="pilot-link"
          disabled={paused}
          onClick={() => void session.refresh(view.next_before ?? undefined)}
        >
          Older entries
        </button>
      )}
      {BigInt(view.entries_checked) > 2n && (
        <button
          type="button"
          className="pilot-link"
          disabled={paused}
          onClick={() => void session.refresh()}
        >
          Latest entries
        </button>
      )}
    </div>
  );
}

export function AreaWork({ view, session, paused }: Work) {
  return (
    <div className="pilot-grid">
      <div>
        <Balances
          before={view.position}
          after={view.count?.revision === view.revision ? view.count.proposed : undefined}
          preview
        />
        <p className="pilot-muted">
          Opening stock includes 8 received in Stores, 2 in Paint and 3 held for inspection.
          Planning excludes the hold when checking a six-unit order.
        </p>
      </div>
      <div>
        {(view.count || view.role === 'Administrator') && (
          <Review view={view} session={session} paused={paused} />
        )}
        {view.role === 'Operator' && <Stockroom view={view} session={session} paused={paused} />}
      </div>
    </div>
  );
}

export function InventoryAreas({
  context,
  storage,
}: {
  context: ServiceContext;
  storage: Storage;
}) {
  const [session] = useState(() => new AreaSession(context, storage));
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => {
    void session.refresh();
  }, [session]);
  const { view, pending, busy, storageError } = state;
  if (!state.visible) return null;
  const paused = busy || storageError || pending.length > 0;
  return (
    <section className="pilot-panel pilot-areas" aria-labelledby="areas-heading">
      <div className="pilot-report-header">
        <div>
          <h2 id="areas-heading">Inventory Areas</h2>
          {view && (
            <p className="pilot-muted">
              {view.part_number} · {view.role} · Revision {view.revision}
            </p>
          )}
        </div>
        <button
          className="pilot-button"
          type="button"
          disabled={busy}
          onClick={() => void session.refresh()}
        >
          Refresh balances and history
        </button>
      </div>
      {state.status && (
        <p className="pilot-message" role="status">
          {results[state.status]}
        </p>
      )}
      {state.message && (
        <p className="pilot-conflict" role="alert">
          {state.message}
        </p>
      )}
      {storageError && (
        <p className="pilot-conflict" role="alert">
          Recovery storage is unavailable. Changes are paused.
        </p>
      )}
      {view &&
        pending.map(({ id, body }) => (
          <div key={id} className="pilot-conflict">
            <strong>
              Unconfirmed · {description(body.operation)} · Revision {body.expected_revision}
            </strong>
            <p>
              {body.operation.reason} · <code>{id}</code>
            </p>
            {view.role === operationRole(body.operation.action) ? (
              <>
                <p>Retrying may apply this request if it did not already commit.</p>
                <button
                  className="pilot-link"
                  type="button"
                  disabled={busy || storageError}
                  onClick={() => void session.retry(id)}
                >
                  Retry original request
                </button>
              </>
            ) : (
              <p>Your current role cannot retry this request.</p>
            )}
          </div>
        ))}
      {view && (
        <>
          <AreaWork key={view.revision} view={view} session={session} paused={paused} />
          <History view={view} session={session} paused={busy} />
        </>
      )}
    </section>
  );
}
