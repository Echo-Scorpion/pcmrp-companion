import { useCallback, useState } from 'react';
import { readOperatorTrace } from './client';
import type { OperatorTraceResponse, ServiceContext } from './generated/types.gen';
import { validIndividualPart } from './individualIdentity';
import type { InventorySession } from './inventorySession';
import { partTrace, traceTarget, type TraceTarget } from './partTrace';
import { reviewHeaders, useReviewEvidence } from './reviewEvidence';

type Navigation = { onOpen: (target: TraceTarget) => void; canOpenInventory: boolean };
type Props = Navigation & { session: InventorySession; context: ServiceContext; buying: boolean };
const titles = {
  publication: 'Source publication',
  purchase: 'Order',
  part_ecn: 'Part ECN',
  classification: 'Part Type',
};

export function TraceResults({
  result,
  onOpen,
  canOpenInventory,
}: Navigation & { result: OperatorTraceResponse }) {
  const part = result.part_number;
  return (
    <section aria-label="History results">
      <div className="operator-head">
        <strong>{part}</strong>
        {canOpenInventory && (
          <button
            type="button"
            className="settings-button"
            onClick={() => onOpen({ workflow: 'inventory', part })}
          >
            Current inventory
          </button>
        )}
      </div>
      <p role="status">
        {result.events.length} {result.events.length === 1 ? 'record' : 'records'}, newest first.{' '}
        {result.has_more ? 'Some older records are omitted. ' : ''}Up to 16 per area. Only applied
        Part Type assignments, part ECNs, order revisions containing this part and recent
        company-wide publications are checked.
      </p>
      {!result.purchasing && <p>Purchasing access is required for order history.</p>}
      {!result.events.some((event) => event.kind !== 'publication') && (
        <p>No part-specific decisions were found in these records.</p>
      )}
      <p>
        Publication time tells you when a capture became available. It does not establish why stock
        changed. Current inventory can differ.
      </p>
      <ol className="operator-items">
        {result.events.map((event, index) => {
          const target = traceTarget(event, part);
          const label =
            titles[event.kind] +
            (event.order_id ? ' ' + event.order_id : '') +
            (event.kind === 'publication' ? ' · Cursor ' : ' · Revision ') +
            event.revision;
          const action = event.kind === 'purchase' ? 'Open revision' : 'Open ECN';
          return (
            <li key={index}>
              <div>
                <strong>{label}</strong>
                <time dateTime={event.occurred_at}>
                  {event.occurred_at.slice(0, 19).replace('T', ' ')} UTC
                </time>
                <div>{event.summary}</div>
                {event.kind !== 'publication' && (
                  <p>{event.reason ? 'Reason · ' + event.reason : 'No reason recorded here.'}</p>
                )}
              </div>
              {target && (
                <button
                  type="button"
                  className="settings-button"
                  aria-label={action + ' · ' + label}
                  onClick={() => onOpen(target)}
                >
                  {action}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function TraceQuery({ session, context, buying, part, ...navigation }: Props & { part: string }) {
  const request = useCallback(
    (expected_context: ServiceContext, signal: AbortSignal) =>
      readOperatorTrace({
        headers: reviewHeaders,
        body: { expected_context, part_number: part },
        signal,
      }),
    [part],
  );
  const validate = useCallback(
    (value: unknown, expected: ServiceContext) => partTrace(value, expected, part, buying),
    [part, buying],
  );
  const { data, failed } = useReviewEvidence(session, context, request, validate);
  if (failed)
    return (
      <p role="alert">
        History could not be verified. Check your access and connection, then search again.
      </p>
    );
  if (!data) return <p role="status">Reading part history…</p>;
  return <TraceResults {...navigation} result={data} />;
}

export default function PartTrace(props: Props) {
  const [input, setInput] = useState('');
  const [attempt, setAttempt] = useState(0);
  const part = input.trim().toUpperCase();
  const valid = validIndividualPart(part);
  return (
    <>
      <h3>Part history</h3>
      <p>
        Follow an exact part number across records you can read. Some reasons are withheld. Open the
        linked evidence to check the full record.
      </p>
      <form
        className="operator-head"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) setAttempt((n) => n + 1);
        }}
      >
        <label>
          Part number
          <input
            type="text"
            required
            autoComplete="off"
            value={input}
            onChange={(event) => {
              setAttempt(0);
              setInput(event.target.value);
            }}
          />
        </label>
        <button className="workspace-primary" type="submit" disabled={!valid}>
          {attempt ? 'Refresh history' : 'Find history'}
        </button>
      </form>
      {input && !valid && <p role="alert">Enter a part number of up to 256 characters.</p>}
      {valid && attempt > 0 && <TraceQuery key={attempt} {...props} part={part} />}
    </>
  );
}
